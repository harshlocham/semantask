/**
 * A conversation's messages reach the store from the history, the socket and
 * the composer, in any order. The list has to stay oldest first regardless.
 */
import type { UIMessage } from "@semantask/types";
import useChatStore from "@/store/chat-store";

const CONVERSATION = "conversation-1";

/** Ids grow with time, like the server's: `n` minutes past ten. */
const idAt = (n: number) => `6a00000${n.toString(16)}aaaaaaaaaaaaaaaa`;

function sent(n: number, overrides: Partial<UIMessage> = {}): UIMessage {
    return {
        _id: idAt(n),
        conversationId: CONVERSATION,
        sender: { _id: "carol", username: "Carol" },
        content: `message ${n}`,
        messageType: "text",
        isDeleted: false,
        createdAt: `2026-12-25T10:0${n}:00.000Z`,
        ...overrides,
    } as unknown as UIMessage;
}

/** What the composer adds: a UUID that sorts before any server id, marked `isTemp`. */
function unsent(tempId: string): UIMessage {
    return {
        ...sent(9),
        _id: tempId,
        content: tempId,
        sender: { _id: "bob", username: "Bob" },
        isTemp: true,
    } as unknown as UIMessage;
}

const store = () => useChatStore.getState();
const contents = () => store().messagesByConversation[CONVERSATION].map((message) => message.content);

describe("message order in a conversation", () => {
    beforeEach(() => {
        useChatStore.setState({
            currentUserId: "bob",
            selectedConversationId: null,
            conversations: [{ _id: CONVERSATION, participants: [], unreadCount: 0 }] as never,
            messagesByConversation: {},
        });
    });

    it("puts a message that arrived before the chat was opened below the older ones", () => {
        store().receiveMessage(sent(3));
        store().setMessages(CONVERSATION, [sent(1), sent(2), sent(3)]);

        expect(contents()).toEqual(["message 1", "message 2", "message 3"]);
    });

    it("keeps a message that arrived while the history was loading at the bottom", () => {
        store().receiveMessage(sent(3));
        store().setMessages(CONVERSATION, [sent(1), sent(2)]);

        expect(contents()).toEqual(["message 1", "message 2", "message 3"]);
    });

    it("fills a gap left by missed messages when the chat is opened again", () => {
        store().setMessages(CONVERSATION, [sent(1), sent(2)]);
        store().receiveMessage(sent(5));
        store().setMessages(CONVERSATION, [sent(2), sent(3), sent(4), sent(5)]);

        expect(contents()).toEqual([1, 2, 3, 4, 5].map((n) => `message ${n}`));
    });

    it("puts an older page above what is loaded", () => {
        store().setMessages(CONVERSATION, [sent(3), sent(4)]);
        store().setMessages(CONVERSATION, [sent(1), sent(2)], true);

        expect(contents()).toEqual([1, 2, 3, 4].map((n) => `message ${n}`));
    });

    it("takes the server's copy of a message when the chat is opened again", () => {
        store().receiveMessage(sent(2, { content: "before the edit" }));
        store().setMessages(CONVERSATION, [sent(1), sent(2, { content: "after the edit" })]);

        expect(contents()).toEqual(["message 1", "after the edit"]);
    });

    it("leaves a deleted message in its place, though a live delete drops its date", () => {
        store().setMessages(CONVERSATION, [sent(1), sent(2), sent(3)]);
        store().updateDeletedMessage({
            _id: idAt(2),
            conversationId: CONVERSATION,
            content: "This message was deleted",
            isDeleted: true,
        } as never);
        store().setMessages(CONVERSATION, [sent(3), sent(4)]);

        expect(contents()).toEqual(["message 1", "This message was deleted", "message 3", "message 4"]);
    });

    it("keeps unsent messages last, in the order they were written", () => {
        store().addMessage(CONVERSATION, unsent("0b-written-first"));
        store().addMessage(CONVERSATION, unsent("0a-written-second"));
        store().setMessages(CONVERSATION, [sent(1), sent(2)]);
        store().receiveMessage(sent(3));

        expect(contents()).toEqual([
            "message 1",
            "message 2",
            "message 3",
            "0b-written-first",
            "0a-written-second",
        ]);
    });

    it("moves a queued message to where the server saved it", () => {
        store().setMessages(CONVERSATION, [sent(1)]);
        store().addMessage(CONVERSATION, unsent("0a-queued"));
        store().addMessage(CONVERSATION, unsent("0b-still-queued"));
        store().receiveMessage(sent(2));
        store().replaceTempMessage(CONVERSATION, "0a-queued", sent(3));

        expect(contents()).toEqual(["message 1", "message 2", "message 3", "0b-still-queued"]);
    });

    it("previews the newest message after an older one is edited", () => {
        store().receiveMessage(sent(3));
        store().setMessages(CONVERSATION, [sent(1), sent(2), sent(3)]);
        store().updateEditedMessage(CONVERSATION, idAt(1), "edited");

        expect(store().conversations[0].lastMessage?.content).toBe("message 3");
    });
});
