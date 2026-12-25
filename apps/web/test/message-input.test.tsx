/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";

const mockFetch = jest.fn();
const mockEmit = jest.fn();

jest.mock("@/lib/utils/api", () => ({ authenticatedFetch: (...args: unknown[]) => mockFetch(...args) }));
jest.mock("@/lib/socket/socketClient", () => ({
    getSocket: () => ({ connected: true, disconnected: false, emit: (...args: unknown[]) => mockEmit(...args) }),
}));
jest.mock("@/context/UserContext", () => ({ useUser: () => ({ user: { _id: "alice", username: "Alice" } }) }));
jest.mock("@/lib/hooks/useNetworkStatus", () => ({ useNetworkStatus: () => true }));
jest.mock("@/store/offline-store", () => ({ useOfflineStore: () => ({ addToQueue: jest.fn() }) }));
jest.mock("uuid", () => ({ v4: () => "temp-1" }));
jest.mock("sonner", () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));
jest.mock("@/components/home/ImageUpload", () => ({
    ImageUpload: ({ onSuccess }: { onSuccess: (result: { url: string }) => void }) => (
        <button type="button" onClick={() => onSuccess({ url: "https://example.com/a.png" })}>Pick image</button>
    ),
}));

import MessageInput from "@/components/chat/message-input";
import useChatStore from "@/store/chat-store";
import { resetAccountState } from "@/store/reset-account-state";

const saved = { _id: "m1", conversationId: "shared", content: "Hello", sender: { _id: "alice" } };

function sendText() {
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}

function sendImage() {
    fireEvent.click(screen.getByRole("button", { name: "Upload image" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick image" }));
}

describe.each([["text", sendText], ["image", sendImage]])("sending a %s message", (_kind, send) => {
    let answer: (response: unknown) => void;

    beforeEach(() => {
        jest.clearAllMocks();
        mockFetch.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
        act(() => {
            resetAccountState();
            useChatStore.getState().setSelectedConversation({
                _id: "shared", participants: [{ _id: "alice" }, { _id: "bob" }],
            } as never);
        });
        render(<MessageInput />);
        send();
    });

    it("names its author, so the server can refuse a retry under another account", () => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(JSON.parse(mockFetch.mock.calls[0][1].body).senderId).toBe("alice");
    });

    it("announces it when the account changed after it was saved, but keeps it out of the next chat", async () => {
        act(() => resetAccountState());
        await act(async () => answer({ ok: true, status: 201, json: async () => saved }));

        expect(mockEmit).toHaveBeenCalledWith("message:send", {
            data: saved, conversationMembers: ["alice", "bob"],
        });
        expect(useChatStore.getState()).toEqual(useChatStore.getInitialState());
    });
});
