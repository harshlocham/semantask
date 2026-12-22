'use server';
import { CreateMessageInput } from "./validators/message.schema";
import mongoose, { Types } from "mongoose";
import { Conversation } from "@semantask/db/models/Conversation";
import Message, { IMessagePopulated } from "@semantask/db/models/Message";
import { connectToDatabase } from "@semantask/db";
import { enqueueOutboxEvent } from "./outbox.service";
import { isMongoTransactionUnsupported } from "./mongo-transaction";
//import { socket } from "@/lib/socket/socketClient";

export async function createMessage(data: CreateMessageInput, senderId: string) {
    await connectToDatabase();

    const conversationId = new Types.ObjectId(data.conversationId);
    const senderObjectId = new Types.ObjectId(senderId);

    let savedMessageId: Types.ObjectId | null = null;

    const createWithOutboxNoTxn = async () => {
        const conversation = await Conversation.findById(conversationId);
        if (!conversation) {
            throw new Error("Conversation not found");
        }

        const saved = await Message.create({
            sender: senderObjectId,
            conversationId,
            content: data.content,
            messageType: data.messageType ?? "text",
            status: "sent",
            delivered: false,
            seen: false,
            ...(data.replyTo ? { repliedTo: new Types.ObjectId(data.replyTo) } : {}),
        });

        savedMessageId = saved._id;

        conversation.lastMessage = {
            _id: saved._id,
            sender: saved.sender,
            messageType: saved.messageType,
            content: saved.content,
            _creationTime: saved.createdAt ?? new Date(),
        };
        await conversation.save();

        await enqueueOutboxEvent({
            topic: "message.created",
            dedupeKey: `message.created:${saved._id.toString()}`,
            payload: {
                messageId: saved._id.toString(),
                conversationId: conversationId.toString(),
                senderId,
                content: saved.content,
                messageType: saved.messageType,
                ...(data.sentOn ? { sentOn: data.sentOn } : {}),
            },
        });
    };

    const session = await mongoose.startSession();

    try {
        await session.withTransaction(async () => {
            const conversation = await Conversation.findById(conversationId).session(session);
            if (!conversation) {
                throw new Error("Conversation not found");
            }

            const created = await Message.create(
                [
                    {
                        sender: senderObjectId,
                        conversationId,
                        content: data.content,
                        messageType: data.messageType ?? "text",
                        status: "sent",
                        delivered: false,
                        seen: false,
                        ...(data.replyTo ? { repliedTo: new Types.ObjectId(data.replyTo) } : {}),
                    },
                ],
                { session }
            );

            const saved = created[0];
            savedMessageId = saved._id;

            conversation.lastMessage = {
                _id: saved._id,
                sender: saved.sender,
                messageType: saved.messageType,
                content: saved.content,
                _creationTime: saved.createdAt ?? new Date(),
            };
            await conversation.save({ session });

            await enqueueOutboxEvent({
                topic: "message.created",
                dedupeKey: `message.created:${saved._id.toString()}`,
                payload: {
                    messageId: saved._id.toString(),
                    conversationId: conversationId.toString(),
                    senderId,
                    content: saved.content,
                    messageType: saved.messageType,
                    ...(data.sentOn ? { sentOn: data.sentOn } : {}),
                },
                session,
            });
        });
    } catch (error) {
        if (!isMongoTransactionUnsupported(error)) {
            throw error;
        }

        await createWithOutboxNoTxn();
    } finally {
        await session.endSession();
    }

    if (!savedMessageId) {
        throw new Error("Failed to save message");
    }

    const messageId = String(savedMessageId);

    // Populate sender and repliedTo so normalizeMessage can serialize them safely.
    const populated = await Message.findById(messageId)
        .populate("sender", "username profilePicture _id")
        .populate({
            path: "repliedTo",
            select: "content sender messageType",
            populate: { path: "sender", select: "username profilePicture _id" },
        })
        .lean<IMessagePopulated>();

    if (!populated) throw new Error("Failed to retrieve saved message");

    if (typeof data.content === "string" && data.content.includes("@")) {
        void notifyMentionsFromMessage({
            content: data.content,
            conversationId: conversationId.toString(),
            senderId,
            messageId,
        }).catch((error) => console.error("mention notify failed", error));
    }

    return populated;
}

async function notifyMentionsFromMessage(input: {
    content: string;
    conversationId: string;
    senderId: string;
    messageId: string;
}): Promise<void> {
    const conversation = await Conversation.findById(input.conversationId)
        .populate("participants", "username email")
        .lean<{
            participants?: Array<{
                _id: Types.ObjectId;
                username?: string;
                email?: string;
            }>;
        } | null>();
    if (!conversation?.participants?.length) return;

    const { extractAssigneeUserIds } = await import("./message-intent.helpers");
    const { notifyUsers } = await import("./notify.service");
    const { escapeHtml } = await import("./html-escape");
    const mentioned = extractAssigneeUserIds(
        input.content,
        conversation.participants.map((participant) => ({
            userId: participant._id.toString(),
            username: participant.username,
            email: participant.email,
        }))
    ).filter((id) => id !== input.senderId);

    if (mentioned.length === 0) return;

    await notifyUsers(mentioned, {
        kind: "mention",
        subject: "You were mentioned in Semantask",
        text: `You were mentioned: ${input.content.slice(0, 140)}`,
        html: `<p>You were mentioned:</p><p>${escapeHtml(input.content.slice(0, 280))}</p>`,
        dedupeKey: `mention:${input.messageId}`,
        conversationId: input.conversationId,
        entityId: input.messageId,
    });
}

export async function updateMessageReaction({ messageId, emoji, userId }: { messageId: string; emoji: string; userId: string }) {
    const msg = await Message.findById(messageId).select("reactions");
    if (!msg) return null;

    const userObjectId = new Types.ObjectId(userId);
    let alreadyReactedWithSameEmoji = false;

    if (msg.reactions instanceof Map) {
        const users = msg.reactions.get(emoji) || [];
        alreadyReactedWithSameEmoji = users.some(
            (uid: Types.ObjectId) => uid.toString() === userObjectId.toString()
        );
    }

    const pullUpdate: Record<string, Types.ObjectId> = {};
    if (msg.reactions instanceof Map) {
        for (const key of msg.reactions.keys()) {
            pullUpdate[`reactions.${key}`] = userObjectId;
        }
    }

    if (Object.keys(pullUpdate).length > 0) {
        await Message.updateOne({ _id: messageId }, { $pull: pullUpdate });
    }

    if (!alreadyReactedWithSameEmoji) {
        await Message.updateOne(
            { _id: messageId },
            { $addToSet: { [`reactions.${emoji}`]: userObjectId } }
        );
    }

    const updated = await Message.findById(messageId)
        .populate([
            { path: "sender", select: "username avatarUrl" },
            { path: "repliedTo", populate: { path: "sender" } },
        ])
        .lean();
    return updated;
}
export async function editMessageById(messageId: string, text: string) {
    const msg = await Message.findById(messageId);
    if (!msg) return null;

    msg.content = text;
    msg.isEdited = true;
    await msg.save();

    // Populate 
    const updated = await Message.findById(messageId)
        .populate([
            { path: "sender", select: "username avatarUrl" },
            { path: "repliedTo", populate: { path: "sender" } },
        ])
        .lean();

    return updated;
}
