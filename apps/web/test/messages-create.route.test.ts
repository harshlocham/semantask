jest.mock("@/lib/observability/with-correlation", () => ({
    withRequestCorrelation: async (_req: unknown, handler: () => Promise<Response>) => handler(),
}));
jest.mock("@/lib/utils/auth/requireAuthUser", () => ({
    requireAuthUser: async () => ({ user: { id: "bob" } }),
}));
const mockAccess = jest.fn();
jest.mock("@/lib/utils/auth/requireConversationAccess", () => ({
    requireConversationAccess: () => mockAccess(),
}));
const mockCreateMessage = jest.fn();
jest.mock("@/lib/services/message.service", () => ({
    createMessage: (...args: unknown[]) => mockCreateMessage(...args),
}));
jest.mock("@/lib/repositories/message.repo", () => ({ getPaginatedMessages: jest.fn() }));
jest.mock("@/server/normalizers/message.normalizer", () => ({
    normalizeMessage: (message: unknown) => message,
}));
jest.mock("@semantask/services/authorization.service", () => ({
    AuthorizationError: class AuthorizationError extends Error {},
}));

import { POST } from "../app/api/messages/route";

function post(body: Record<string, unknown>) {
    return POST(new Request("http://localhost/api/messages", {
        method: "POST",
        body: JSON.stringify({ content: "Hello", conversationId: "shared", ...body }),
    }) as never);
}

describe("POST /api/messages author check", () => {
    beforeEach(() => {
        mockAccess.mockResolvedValue({});
        mockCreateMessage.mockResolvedValue({ _id: "m1" });
    });

    it("refuses a message another account wrote, even in a shared conversation", async () => {
        const response = await post({ senderId: "alice" });
        expect(response.status).toBe(409);
        expect(mockCreateMessage).not.toHaveBeenCalled();
    });

    it.each([{ senderId: "bob" }, {}])("saves %j as the signed-in account", async (body) => {
        const response = await post(body);
        expect(response.status).toBe(201);
        expect(mockCreateMessage).toHaveBeenCalledWith(expect.anything(), "bob");
    });
});
