/** @jest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";

const mockFetch = jest.fn();
let mockQueue: Array<Record<string, unknown>> = [];
const mockStore = { loadQueue: jest.fn(), removeFromQueue: jest.fn() };
const mockChat = { replaceTempMessage: jest.fn(), conversations: [] };

jest.mock("@/store/offline-store", () => ({
    useOfflineStore: (select: (state: unknown) => unknown) =>
        select({ ...mockStore, offlineQueue: mockQueue }),
}));
jest.mock("@/store/chat-store", () => ({
    __esModule: true,
    default: (select: (state: unknown) => unknown) => select(mockChat),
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
    afterEach(() => jest.restoreAllMocks());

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
});
