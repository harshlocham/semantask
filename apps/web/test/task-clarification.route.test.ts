import { NextResponse } from "next/server";

jest.mock("@/lib/Db/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/utils/auth/requireAuthUser", () => ({
    requireAuthUser: jest.fn(),
}));

jest.mock("@/lib/observability/with-correlation", () => ({
    withRequestCorrelation: async (_req: unknown, handler: () => Promise<Response>) => handler(),
}));

class MockAuthorizationError extends Error {
    code: "FORBIDDEN" | "NOT_FOUND";
    constructor(code: "FORBIDDEN" | "NOT_FOUND", message: string) {
        super(message);
        this.code = code;
        this.name = "AuthorizationError";
    }
}

jest.mock("@semantask/services/authorization.service", () => ({
    AuthorizationError: MockAuthorizationError,
}));

jest.mock("@semantask/services/organization-errors", () => {
    class ValidationError extends Error {
        code = "VALIDATION_ERROR" as const;
        constructor(message: string) {
            super(message);
            this.name = "ValidationError";
        }
    }
    class ConflictError extends Error {
        code = "CONFLICT" as const;
        constructor(message: string) {
            super(message);
            this.name = "ConflictError";
        }
    }
    return { ValidationError, ConflictError };
});

const answerTaskClarification = jest.fn();

jest.mock("@semantask/services/task-execution-request.service", () => ({
    answerTaskClarification: (...args: unknown[]) => answerTaskClarification(...args),
    TASK_CLARIFICATION_REPLY_MAX_LENGTH: 2000,
}));

import { requireAuthUser } from "@/lib/utils/auth/requireAuthUser";
import { ConflictError } from "@semantask/services/organization-errors";
import { POST } from "../app/api/tasks/[id]/clarification/route";

const taskId = "507f1f77bcf86cd799439012";
const user = {
    id: "507f1f77bcf86cd799439011",
    email: "manager@example.com",
    role: "user" as const,
};

function post(body: string) {
    return POST(
        new Request(`http://localhost/api/tasks/${taskId}/clarification`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
        }) as never,
        { params: Promise.resolve({ id: taskId }) }
    );
}

describe("POST /api/tasks/[id]/clarification", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (requireAuthUser as jest.Mock).mockResolvedValue({ user, response: null });
    });

    it("returns 401 when unauthenticated", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({
            user: null,
            response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        });

        const response = await post(JSON.stringify({ reply: "ops@chatapp.dev" }));
        expect(response.status).toBe(401);
        expect(answerTaskClarification).not.toHaveBeenCalled();
    });

    it("stores the trimmed reply and reports the resume was enqueued", async () => {
        answerTaskClarification.mockResolvedValue({
            enqueued: true,
            task: {
                clarification: {
                    question: "Who should receive the email?",
                    reply: "ops@chatapp.dev",
                    answeredAt: new Date("2026-12-17T10:00:00.000Z"),
                },
            },
        });

        const response = await post(JSON.stringify({ reply: "  ops@chatapp.dev  " }));

        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toEqual({
            success: true,
            data: {
                enqueued: true,
                clarification: {
                    question: "Who should receive the email?",
                    reply: "ops@chatapp.dev",
                    answeredAt: "2026-12-17T10:00:00.000Z",
                },
            },
        });
        expect(answerTaskClarification).toHaveBeenCalledWith(
            expect.objectContaining({ taskId, actorUserId: user.id, reply: "ops@chatapp.dev" })
        );
    });

    it.each([
        ["an empty reply", JSON.stringify({ reply: "   " })],
        ["a missing reply", "{}"],
        ["unknown fields", JSON.stringify({ reply: "x", resume: true })],
        ["invalid JSON", "{"],
    ])("returns 400 for %s", async (_label, body) => {
        const response = await post(body);
        expect(response.status).toBe(400);
        expect(answerTaskClarification).not.toHaveBeenCalled();
    });

    it("returns 409 when the task is not waiting for a reply", async () => {
        answerTaskClarification.mockRejectedValue(new ConflictError("Task is not waiting for a clarification reply"));

        const response = await post(JSON.stringify({ reply: "ops@chatapp.dev" }));
        expect(response.status).toBe(409);
        expect((await response.json()).error).toBe("Task is not waiting for a clarification reply");
    });

    it("returns 403 when the caller cannot decide execution for the task", async () => {
        answerTaskClarification.mockRejectedValue(new MockAuthorizationError("FORBIDDEN", "Forbidden"));

        const response = await post(JSON.stringify({ reply: "ops@chatapp.dev" }));
        expect(response.status).toBe(403);
    });
});
