/**
 * The list helpers behind the inbox, board, and approval views throw
 * ApiHttpError with the response status, so a view can tell a refused
 * conversation (403/404) from other failures.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/auth/authBootstrap", () => ({
    ensureAuthReady: async () => undefined,
    authReady: true,
    isAuthenticated: true,
}));

import {
    ApiHttpError,
    getTaskApprovals,
    listWorkBoard,
    listWorkSuggestions,
} from "@/lib/utils/api";
import { conversationFilterErrorMessage } from "@/hooks/useConversationIdFilter";

const CONVERSATION_ID = "507f1f77bcf86cd799439014";

function respondWith(status: number, body: unknown) {
    jest.spyOn(global, "fetch").mockResolvedValue(
        new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json" },
        })
    );
}

describe("api list helpers keep the HTTP status on failure", () => {
    beforeEach(() => {
        jest.restoreAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it.each([
        ["listWorkSuggestions", () => listWorkSuggestions({ conversationId: CONVERSATION_ID })],
        ["listWorkBoard", () => listWorkBoard({ conversationId: CONVERSATION_ID })],
        ["getTaskApprovals", () => getTaskApprovals({ conversationId: CONVERSATION_ID })],
    ])("%s throws ApiHttpError with status and server message", async (_name, call) => {
        respondWith(403, { error: "Forbidden" });

        const error = await call().catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ApiHttpError);
        expect(error).toBeInstanceOf(Error);
        expect((error as ApiHttpError).status).toBe(403);
        expect((error as ApiHttpError).message).toBe("Forbidden");
    });

    it.each([403, 404])(
        "a %i from a filtered list reads as no access, or not found",
        async (status) => {
            respondWith(status, { error: status === 403 ? "Forbidden" : "Conversation not found" });

            const error = await listWorkSuggestions({ conversationId: CONVERSATION_ID }).catch(
                (caught: unknown) => caught
            );

            expect(conversationFilterErrorMessage(error, CONVERSATION_ID, "Failed to load inbox")).toBe(
                "You don't have access to that conversation, or it doesn't exist."
            );
        }
    );

    it("keeps the server message for other failures", async () => {
        respondWith(500, { error: "Failed to list work suggestions" });

        const error = await listWorkSuggestions({ conversationId: CONVERSATION_ID }).catch(
            (caught: unknown) => caught
        );

        expect((error as ApiHttpError).status).toBe(500);
        expect(conversationFilterErrorMessage(error, CONVERSATION_ID, "Failed to load inbox")).toBe(
            "Failed to list work suggestions"
        );
    });
});
