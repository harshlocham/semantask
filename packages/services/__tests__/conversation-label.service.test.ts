import { Types } from "mongoose";

const lean = jest.fn();
const find = jest.fn((_query: unknown) => ({
    select: () => ({ populate: () => ({ lean }) }),
}));

jest.mock("@semantask/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@semantask/db/models/Conversation", () => ({
    Conversation: { find: (query: unknown) => find(query) },
}));

import { resolveConversationLabels } from "../conversation-label.service";

const alice = { _id: new Types.ObjectId(), username: "Alice" };
const bob = { _id: new Types.ObjectId(), username: "Bob" };
const manager = new Types.ObjectId().toString();
const conversationId = new Types.ObjectId();

async function label(conversation: Record<string, unknown>, viewerId: string) {
    lean.mockResolvedValue([{ _id: conversationId, ...conversation }]);
    const labels = await resolveConversationLabels([conversationId.toString()], viewerId);
    return labels.get(conversationId.toString());
}

describe("resolveConversationLabels", () => {
    it.each([[[alice, bob]], [[bob, alice]]])("names the other person in a direct conversation", async (participants) => {
        const dm = { isGroup: false, participants };
        expect(await label(dm, alice._id.toString())).toBe("Bob");
        expect(await label(dm, bob._id.toString())).toBe("Alice");
    });

    it("names both people for someone who is not in the conversation", async () => {
        expect(await label({ isGroup: false, participants: [alice, bob] }, manager)).toBe("Alice, Bob");
    });

    it("never falls back to the viewer's own name", async () => {
        // The other account is gone, so populate drops it.
        expect(await label({ isGroup: false, participants: [alice] }, alice._id.toString())).toBe("Conversation");
    });

    it("gives everyone the group's name", async () => {
        const group = { isGroup: true, groupName: "Hiring", participants: [alice, bob] };
        expect(await label(group, alice._id.toString())).toBe("Hiring");
        expect(await label(group, manager)).toBe("Hiring");
    });

    it("skips the database when there is nothing to resolve", async () => {
        find.mockClear();
        expect((await resolveConversationLabels(["not-an-id"], manager)).size).toBe(0);
        expect(find).not.toHaveBeenCalled();
    });
});
