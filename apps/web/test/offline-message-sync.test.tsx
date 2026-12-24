/** @jest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";

const mockFetch = jest.fn();
let mockQueue: Array<Record<string, unknown>> = [];
const mockStore = { loadQueue: jest.fn(), removeFromQueue: jest.fn() };
const mockChat = { replaceTempMessage: jest.fn(), conversations: [], currentUserId: "user-1" as string | null };

jest.mock("@/store/offline-store", () => ({
    useOfflineStore: (select: (state: unknown) => unknown) =>
        select({ ...mockStore, offlineQueue: mockQueue }),
}));
jest.mock("@/store/chat-store", () => ({
    __esModule: true,
    default: Object.assign(
        (select: (state: unknown) => unknown) => select(mockChat),
        { getState: () => mockChat }
    ),
}));
jest.mock("@/hooks/useNetworkStatus", () => ({ useNetworkStatus: () => true }));
jest.mock("@/lib/socket/socketClient", () => ({
    socket: { connected: true, on: jest.fn(), off: jest.fn(), emit: jest.fn() },
}));
jest.mock("@/lib/utils/api", () => ({
    authenticatedFetch: (...args: unknown[]) => mockFetch(...args),
}));
jest.mock("react-hot-toast", () => ({
    __esModule: true,
    default: { success: jest.fn(), error: jest.fn() },
}));

import { useOfflineMessageSync } from "@/hooks/useOfflineMessageSync";
import { socket } from "@/lib/socket/socketClient";
import { startNewAccountGeneration } from "@/store/account-generation";

function signInAs(userId: string) {
    startNewAccountGeneration();
    mockChat.currentUserId = userId;
}

const queued = {
    tempId: "temp-1",
    conversationId: "conversation-1",
    conversationMembers: ["user-1"],
    senderId: "user-1",
    content: "Send the report today",
    messageType: "text",
    status: "queued",
};

async function resentBody(message: Record<string, unknown>) {
    mockQueue = [message];
    renderHook(() => useOfflineMessageSync());
    await waitFor(() => expect(mockStore.removeFromQueue).toHaveBeenCalledWith("temp-1"));
    return JSON.parse(mockFetch.mock.calls[0][1].body);
}

describe("resending queued messages", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, "log").mockImplementation(() => undefined);
        mockFetch.mockResolvedValue({ ok: true, json: async () => ({ _id: "message-1" }) });
    });
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        mockChat.currentUserId = "user-1";
    });

    it("keeps the day stored when the message was written", async () => {
        const body = await resentBody({
            ...queued,
            createdAt: new Date(2026, 11, 22, 12),
            sentOn: "2026-12-21",
        });
        expect(body.sentOn).toBe("2026-12-21");
    });

    it("works out the day for messages queued without one", async () => {
        const body = await resentBody({ ...queued, createdAt: new Date(2026, 11, 22, 12) });
        expect(body.sentOn).toBe("2026-12-22");
    });

    it("sends only the signed-in person's messages", async () => {
        const other = { ...queued, tempId: "temp-2", senderId: "user-2", createdAt: new Date() };
        mockQueue = [other, { ...queued, createdAt: new Date() }];
        renderHook(() => useOfflineMessageSync());
        await waitFor(() => expect(mockStore.removeFromQueue).toHaveBeenCalledWith("temp-1"));

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockStore.removeFromQueue).not.toHaveBeenCalledWith("temp-2");
    });

    it("stops retrying once someone else signs in", async () => {
        jest.useFakeTimers();
        jest.spyOn(console, "warn").mockImplementation(() => undefined);
        mockFetch.mockResolvedValue({ ok: false, status: 503 });
        mockQueue = [{ ...queued, createdAt: new Date() }];
        renderHook(() => useOfflineMessageSync());
        await jest.advanceTimersByTimeAsync(0);
        expect(mockFetch).toHaveBeenCalledTimes(1);

        signInAs("user-2");
        await act(() => jest.advanceTimersByTimeAsync(60_000));

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockStore.removeFromQueue).not.toHaveBeenCalled();
    });

    it("sends the next person's messages once the previous batch has stopped", async () => {
        jest.useFakeTimers();
        jest.spyOn(console, "warn").mockImplementation(() => undefined);
        mockFetch.mockResolvedValueOnce({ ok: false, status: 503 });
        mockQueue = [
            { ...queued, createdAt: new Date() },
            { ...queued, tempId: "temp-2", senderId: "user-2", createdAt: new Date() },
        ];
        const { rerender } = renderHook(() => useOfflineMessageSync());
        await act(() => jest.advanceTimersByTimeAsync(0));

        // Everything about the new account loads while the first batch still waits.
        signInAs("user-2");
        rerender();
        expect(mockFetch).toHaveBeenCalledTimes(1);

        await act(() => jest.advanceTimersByTimeAsync(60_000));
        expect(mockFetch).toHaveBeenCalledTimes(2);
        expect(JSON.parse(mockFetch.mock.calls[1][1].body).senderId).toBe("user-2");
        expect(mockStore.removeFromQueue.mock.calls).toEqual([["temp-2"]]);
    });

    it("announces a message that was saved late, but leaves the next person's chat alone", async () => {
        let answer: (response: unknown) => void = () => undefined;
        mockFetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
        mockQueue = [{ ...queued, createdAt: new Date() }];
        renderHook(() => useOfflineMessageSync());

        signInAs("user-2");
        await act(async () => answer({ ok: true, json: async () => ({ _id: "message-1" }) }));

        expect(mockStore.removeFromQueue).toHaveBeenCalledWith("temp-1");
        expect(socket.emit).toHaveBeenCalledWith("message:send", expect.objectContaining({ data: { _id: "message-1" } }));
        expect(mockChat.replaceTempMessage).not.toHaveBeenCalled();
    });

    it("keeps a message the server says another account wrote, without retrying", async () => {
        jest.useFakeTimers();
        mockFetch.mockResolvedValue({ ok: false, status: 409 });
        mockQueue = [{ ...queued, createdAt: new Date() }];
        renderHook(() => useOfflineMessageSync());
        await jest.advanceTimersByTimeAsync(60_000);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockStore.removeFromQueue).not.toHaveBeenCalled();
    });
});
