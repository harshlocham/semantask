/** @jest-environment jsdom */
import { SocketEvents } from "@semantask/types";

const mockHandlers = new Map<string, (payload: unknown) => Promise<void>>();
const mockFetch = jest.fn();

jest.mock("socket.io-client", () => ({
    io: () => ({
        on: (event: string, handler: (payload: unknown) => Promise<void>) => mockHandlers.set(event, handler),
        off: jest.fn(),
    }),
}));
jest.mock("@/lib/socket/socketConfig", () => ({ getClientSocketUrl: () => "http://localhost" }));
jest.mock("@/hooks/socketListeners", () => ({ registerTaskSocketListeners: jest.fn() }));
jest.mock("@/lib/utils/api", () => ({ authenticatedFetch: (...args: unknown[]) => mockFetch(...args) }));

import { registerGlobalSocketListeners } from "@/hooks/socketClient";
import useChatStore from "@/store/chat-store";
import { resetAccountState } from "@/store/reset-account-state";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a conversation both accounts can open", () => {
    it("is loaded again for the next account instead of reusing the dropped answer", async () => {
        const answers: Array<(response: unknown) => void> = [];
        mockFetch.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
        const reply = (groupName: string) => ({
            ok: true,
            json: async () => ({ _id: "shared", participants: [], isGroup: true, groupName }),
        });
        registerGlobalSocketListeners();
        const created = mockHandlers.get(SocketEvents.CONVERSATION_CREATED)!;

        void created({ conversationId: "shared" });
        void created({ conversationId: "shared" });
        await tick();
        expect(answers).toHaveLength(1);

        resetAccountState();
        void created({ conversationId: "shared" });
        await tick();
        expect(answers).toHaveLength(2);

        answers[0](reply("As Alice sees it"));
        await tick();
        expect(useChatStore.getState().conversations).toEqual([]);

        answers[1](reply("As Bob sees it"));
        await tick();
        expect(useChatStore.getState().conversations).toEqual([
            expect.objectContaining({ _id: "shared", groupName: "As Bob sees it" }),
        ]);
    });
});
