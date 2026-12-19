import { Types } from "mongoose";

jest.mock("@/lib/observability/with-correlation", () => ({
    withRequestCorrelation: async (_req: unknown, handler: () => Promise<Response>) => handler(),
}));

jest.mock("@/lib/Db/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/utils/auth/requireAuthUser", () => ({
    requireAuthUser: jest.fn(),
}));

jest.mock("@/lib/utils/auth/requireConversationAccess", () => ({
    requireConversationAccess: jest.fn(),
}));

const createTask = jest.fn();
const createTaskAction = jest.fn();
jest.mock("@/lib/repositories/task.repo", () => ({
    createTask: (...args: unknown[]) => createTask(...args),
    createTaskAction: (...args: unknown[]) => createTaskAction(...args),
    buildTaskActionIdempotencyKey: () => "unused",
}));

jest.mock("@/lib/services/task.service", () => ({
    deriveTaskDedupeKey: () => "dedupe-key",
}));

const enqueueOutboxEvent = jest.fn();
jest.mock("@/lib/services/outbox.service", () => ({
    enqueueOutboxEvent: (...args: unknown[]) => enqueueOutboxEvent(...args),
}));

jest.mock("@/models/Task", () => ({
    __esModule: true,
    default: {},
}));

jest.mock("@/server/normalizers/task.normalizer", () => ({
    normalizeTask: (doc: { _id: { toString(): string }; conversationId: string; title: string }) => ({
        _id: doc._id.toString(),
        conversationId: doc.conversationId,
        title: doc.title,
        description: "",
        sourceMessageIds: [],
    }),
}));

import { requireAuthUser } from "@/lib/utils/auth/requireAuthUser";
import { requireConversationAccess } from "@/lib/utils/auth/requireConversationAccess";
import { POST } from "../app/api/tasks/route";

const user = { id: "507f1f77bcf86cd799439011", role: "user" as const };
const conversationId = "507f1f77bcf86cd799439013";
const taskId = new Types.ObjectId("507f1f77bcf86cd799439012");

function createRequest(body: unknown) {
    return new Request("http://localhost/api/tasks", {
        method: "POST",
        body: JSON.stringify(body),
    }) as never;
}

describe("POST /api/tasks", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (requireAuthUser as jest.Mock).mockResolvedValue({ user, response: null });
        (requireConversationAccess as jest.Mock).mockResolvedValue({ response: null });
        createTask.mockImplementation(async (input: { conversationId: string; title: string }) => ({
            _id: taskId,
            conversationId: input.conversationId,
            title: input.title,
        }));
        enqueueOutboxEvent.mockResolvedValue(undefined);
    });

    it("creates a coordination task without queuing execution or writing a request row", async () => {
        const response = await POST(createRequest({ conversationId, title: "Send the launch notes" }));

        expect(response.status).toBe(201);
        expect(createTask).toHaveBeenCalledTimes(1);

        // No request row: nothing would ever settle it, and it read as
        // pending approval forever.
        expect(createTaskAction).not.toHaveBeenCalled();

        // Only the realtime fan-out is queued. Execution is a later manager
        // request through requestTaskExecution (ADR-005).
        const topics = enqueueOutboxEvent.mock.calls.map(([event]) => (event as { topic: string }).topic);
        expect(topics).toEqual(["task.created"]);
        expect(topics.some((topic) => topic.startsWith("task.execution."))).toBe(false);
    });

    it("refuses a caller without conversation access before creating anything", async () => {
        const forbidden = new Response(null, { status: 403 });
        (requireConversationAccess as jest.Mock).mockResolvedValue({ response: forbidden });

        const response = await POST(createRequest({ conversationId, title: "Send the launch notes" }));

        expect(response.status).toBe(403);
        expect(createTask).not.toHaveBeenCalled();
        expect(enqueueOutboxEvent).not.toHaveBeenCalled();
    });
});
