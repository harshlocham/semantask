import { NextResponse } from "next/server";

jest.mock("@/lib/utils/auth/requireAuthUser", () => ({
    requireAuthUser: jest.fn(),
}));

jest.mock("@/lib/services/repositories/task.repo", () => ({
    getPendingApprovalTaskActions: jest.fn(),
    getPendingApprovalTaskActionsForOrganization: jest.fn(),
    getTaskActionById: jest.fn(),
    updateTaskActionExecutionState: jest.fn(),
}));

jest.mock("@/lib/services/outbox.service", () => ({
    enqueueOutboxEvent: jest.fn(),
}));

jest.mock("@/lib/observability/with-correlation", () => ({
    withRequestCorrelation: async (_req: unknown, handler: () => Promise<Response>) => handler(),
}));

jest.mock("@semantask/services/authorization.service", () => {
    class AuthorizationError extends Error {
        code: "FORBIDDEN" | "NOT_FOUND";
        constructor(code: "FORBIDDEN" | "NOT_FOUND", message: string) {
            super(message);
            this.code = code;
            this.name = "AuthorizationError";
        }
    }
    return {
        AuthorizationError,
        assertCanDecideTaskExecutionApproval: jest.fn(),
    };
});

jest.mock("@semantask/services/organization.service", () => ({
    assertOrganizationActive: jest.fn().mockResolvedValue(undefined),
    canManageMembers: jest.fn((role: string) => role === "owner" || role === "admin"),
    getMembership: jest.fn(),
}));

jest.mock("@/models/Conversation", () => ({
    Conversation: {
        findById: jest.fn(),
    },
}));

jest.mock("@/models/Task", () => ({
    __esModule: true,
    default: {
        findById: jest.fn(),
        find: jest.fn(() => ({
            select: () => ({
                lean: () => Promise.resolve([{ _id: { toString: () => "task-1" }, title: "Send the Q3 report" }]),
            }),
        })),
    },
}));

jest.mock("@semantask/services/conversation-label.service", () => ({
    resolveConversationLabels: jest.fn(async () => new Map([["conv-1", "Dave"]])),
}));

import { requireAuthUser } from "@/lib/utils/auth/requireAuthUser";
import {
    getPendingApprovalTaskActions,
    getPendingApprovalTaskActionsForOrganization,
    getTaskActionById,
    updateTaskActionExecutionState,
} from "@/lib/services/repositories/task.repo";
import { enqueueOutboxEvent } from "@/lib/services/outbox.service";
import {
    AuthorizationError,
    assertCanDecideTaskExecutionApproval,
} from "@semantask/services/authorization.service";
import { getMembership } from "@semantask/services/organization.service";
import { Conversation } from "@/models/Conversation";
import { GET, POST } from "../app/api/task-approvals/route";

const adminUser = {
    id: "admin-1",
    email: "admin@example.com",
    role: "admin" as const,
};

const managerUser = {
    id: "507f1f77bcf86cd799439011",
    email: "manager@example.com",
    role: "user" as const,
};

function pendingAction(overrides: Record<string, unknown> = {}) {
    return {
        _id: { toString: () => "507f1f77bcf86cd7994390a1" },
        taskId: { toString: () => "task-1" },
        conversationId: { toString: () => "conv-1" },
        actorType: "agent",
        actorId: { toString: () => "actor-1" },
        actionType: "send_email",
        toolName: "email.send",
        messageId: null,
        parameters: { to: "a@example.com" },
        executionState: "approval_pending",
        summary: "Send email",
        error: null,
        patch: { before: null, after: { policyDecision: { reasons: ["require_approval"] } } },
        reason: "policy",
        idempotencyKey: "idem-1",
        createdAt: new Date("2026-08-08T10:00:00.000Z"),
        ...overrides,
    };
}

describe("GET /api/task-approvals", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it("returns 401 when unauthenticated", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({
            user: null,
            response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        });

        const response = await GET(new Request("http://localhost/api/task-approvals") as never);
        expect(response.status).toBe(401);
        expect(getPendingApprovalTaskActions).not.toHaveBeenCalled();
    });

    it("allows platform admin global list", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getPendingApprovalTaskActions as jest.Mock).mockResolvedValue([pendingAction()]);

        const response = await GET(new Request("http://localhost/api/task-approvals") as never);
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.approvals).toHaveLength(1);
    });

    it("names the task and conversation, and leaves out server bookkeeping", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getPendingApprovalTaskActions as jest.Mock).mockResolvedValue([pendingAction()]);

        const response = await GET(new Request("http://localhost/api/task-approvals") as never);
        const [approval] = (await response.json()).approvals;

        expect(approval).toMatchObject({
            taskTitle: "Send the Q3 report",
            conversationLabel: "Dave",
            agentRun: false,
            policyReasons: ["require_approval"],
        });
        expect(approval).not.toHaveProperty("patch");
        expect(approval).not.toHaveProperty("idempotencyKey");
    });

    it("leaves the names null when the task or conversation is gone", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getPendingApprovalTaskActions as jest.Mock).mockResolvedValue([
            pendingAction({
                taskId: { toString: () => "task-gone" },
                conversationId: { toString: () => "conv-gone" },
                patch: { before: null, after: { explicitManagerRequest: true } },
            }),
        ]);

        const response = await GET(new Request("http://localhost/api/task-approvals") as never);
        const [approval] = (await response.json()).approvals;

        expect(approval).toMatchObject({
            taskTitle: null,
            conversationLabel: null,
            agentRun: true,
            policyReasons: null,
        });
    });

    it("requires scope for non-admin and allows org manager", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: managerUser, response: null });
        (getMembership as jest.Mock).mockResolvedValue({ role: "owner" });
        (getPendingApprovalTaskActionsForOrganization as jest.Mock).mockResolvedValue([pendingAction()]);

        const response = await GET(
            new Request("http://localhost/api/task-approvals?organizationId=507f1f77bcf86cd799439015") as never
        );
        expect(response.status).toBe(200);
        expect(getPendingApprovalTaskActionsForOrganization).toHaveBeenCalledWith(
            "507f1f77bcf86cd799439015"
        );
    });

    it("forbids non-manager org member listing another org", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: managerUser, response: null });
        (getMembership as jest.Mock).mockResolvedValue({ role: "member" });

        const response = await GET(
            new Request("http://localhost/api/task-approvals?organizationId=507f1f77bcf86cd799439015") as never
        );
        expect(response.status).toBe(403);
        expect(getPendingApprovalTaskActionsForOrganization).not.toHaveBeenCalled();
    });

    it.each(["507f", "not-an-id", "507f1f77bcf86cd79943901z"])(
        "returns 400 for a malformed conversationId %p, before any lookup or access check",
        async (conversationId) => {
            (requireAuthUser as jest.Mock).mockResolvedValue({ user: managerUser, response: null });

            const response = await GET(
                new Request(`http://localhost/api/task-approvals?conversationId=${conversationId}`) as never
            );
            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({ error: "Invalid conversationId" });
            expect(Conversation.findById).not.toHaveBeenCalled();
            expect(assertCanDecideTaskExecutionApproval).not.toHaveBeenCalled();
            expect(getPendingApprovalTaskActions).not.toHaveBeenCalled();
        }
    );

    it.each(["%20", "%20%20%20"])(
        "returns 400 for a whitespace-only conversationId %p instead of widening to the global queue",
        async (encoded) => {
            (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
            (getPendingApprovalTaskActions as jest.Mock).mockResolvedValue([pendingAction()]);

            const response = await GET(
                new Request(`http://localhost/api/task-approvals?conversationId=${encoded}`) as never
            );
            expect(response.status).toBe(400);
            expect(getPendingApprovalTaskActions).not.toHaveBeenCalled();
            expect(getPendingApprovalTaskActionsForOrganization).not.toHaveBeenCalled();
        }
    );

    it("treats an empty conversationId as absent", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getPendingApprovalTaskActions as jest.Mock).mockResolvedValue([pendingAction()]);

        const response = await GET(
            new Request("http://localhost/api/task-approvals?conversationId=") as never
        );
        expect(response.status).toBe(200);
        expect(getPendingApprovalTaskActions).toHaveBeenCalledWith();
        expect(Conversation.findById).not.toHaveBeenCalled();
    });

    it("still checks access for a well-formed conversationId", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: managerUser, response: null });
        (Conversation.findById as jest.Mock).mockReturnValue({
            select: () => ({ lean: async () => ({ organizationId: null }) }),
        });
        (assertCanDecideTaskExecutionApproval as jest.Mock).mockRejectedValueOnce(
            new AuthorizationError("FORBIDDEN", "Forbidden")
        );

        const response = await GET(
            new Request("http://localhost/api/task-approvals?conversationId=507f1f77bcf86cd799439014") as never
        );
        expect(response.status).toBe(403);
        expect(assertCanDecideTaskExecutionApproval).toHaveBeenCalledTimes(1);
        expect(getPendingApprovalTaskActions).not.toHaveBeenCalled();
    });
});

describe("POST /api/task-approvals", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (Conversation.findById as jest.Mock).mockReturnValue({
            select: () => ({
                lean: async () => ({ organizationId: { toString: () => "507f1f77bcf86cd799439015" } }),
            }),
        });
    });

    it("returns 400 for a body that is not JSON, without touching the approval", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });

        const response = await POST(
            new Request("http://localhost/api/task-approvals", {
                method: "POST",
                body: "{not json",
            }) as never
        );

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toEqual({ error: "Invalid JSON payload" });
        expect(getTaskActionById).not.toHaveBeenCalled();
        expect(enqueueOutboxEvent).not.toHaveBeenCalled();
    });

    it("returns 400 for a taskActionId that is not an ObjectId", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });

        const response = await POST(
            new Request("http://localhost/api/task-approvals", {
                method: "POST",
                body: JSON.stringify({ taskActionId: "not-an-id", decision: "approve" }),
            }) as never
        );

        expect(response.status).toBe(400);
        expect(getTaskActionById).not.toHaveBeenCalled();
    });

    it("forbids unauthorized manager decide", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: managerUser, response: null });
        (getTaskActionById as jest.Mock).mockResolvedValue(pendingAction());
        (assertCanDecideTaskExecutionApproval as jest.Mock).mockRejectedValue(
            new AuthorizationError("FORBIDDEN", "Forbidden")
        );

        const response = await POST(
            new Request("http://localhost/api/task-approvals", {
                method: "POST",
                body: JSON.stringify({ taskActionId: "507f1f77bcf86cd7994390a1", decision: "approve" }),
            }) as never
        );
        expect(response.status).toBe(403);
        expect(enqueueOutboxEvent).not.toHaveBeenCalled();
    });

    it("approves pending action and enqueues task.execution.approved", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getTaskActionById as jest.Mock).mockResolvedValue(pendingAction());
        (assertCanDecideTaskExecutionApproval as jest.Mock).mockResolvedValue(undefined);
        (updateTaskActionExecutionState as jest.Mock).mockResolvedValue(
            pendingAction({ executionState: "approved" })
        );

        const response = await POST(
            new Request("http://localhost/api/task-approvals", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    taskActionId: "507f1f77bcf86cd7994390a1",
                    decision: "approve",
                    reviewerComment: "ok",
                }),
            }) as never
        );

        expect(response.status).toBe(200);
        // Generic approvals do not set S2.4 suggest_only bypass flags.
        expect(enqueueOutboxEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                topic: "task.execution.approved",
                dedupeKey: "task.execution.approved:507f1f77bcf86cd7994390a1",
                payload: expect.objectContaining({
                    humanApprovedExecution: false,
                    explicitManagerRequest: false,
                }),
            })
        );
    });

    it("sets suggest_only bypass flags only for explicit manager Allow AI tools approvals", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getTaskActionById as jest.Mock).mockResolvedValue(
            pendingAction({
                actionType: "none",
                toolName: "none",
                patch: {
                    before: null,
                    after: {
                        source: "explicit-manager-request",
                        explicitManagerRequest: true,
                        needsApproval: true,
                    },
                },
            })
        );
        (assertCanDecideTaskExecutionApproval as jest.Mock).mockResolvedValue(undefined);
        (updateTaskActionExecutionState as jest.Mock).mockResolvedValue(
            pendingAction({ executionState: "approved" })
        );

        const response = await POST(
            new Request("http://localhost/api/task-approvals", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    taskActionId: "507f1f77bcf86cd7994390a1",
                    decision: "approve",
                    reviewerComment: "allow tools",
                }),
            }) as never
        );

        expect(response.status).toBe(200);
        expect(enqueueOutboxEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                topic: "task.execution.approved",
                dedupeKey: "task.execution.approved:507f1f77bcf86cd7994390a1",
                payload: expect.objectContaining({
                    humanApprovedExecution: true,
                    explicitManagerRequest: true,
                }),
            })
        );
        expect(updateTaskActionExecutionState).toHaveBeenCalledWith(
            expect.objectContaining({
                patch: expect.objectContaining({
                    after: expect.objectContaining({
                        explicitManagerRequest: true,
                        humanApprovedExecution: true,
                    }),
                }),
            })
        );
    });

    const explicitRow = () =>
        pendingAction({
            actionType: "none",
            toolName: "none",
            parameters: { titleHint: "Ship it", source: "explicit-manager-request" },
            patch: {
                before: null,
                after: { source: "explicit-manager-request", explicitManagerRequest: true, needsApproval: true },
            },
        });

    it("refuses edited parameters on an Allow AI tools approval, since the run plans its own calls", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getTaskActionById as jest.Mock).mockResolvedValue(explicitRow());
        (assertCanDecideTaskExecutionApproval as jest.Mock).mockResolvedValue(undefined);

        const response = await POST(
            new Request("http://localhost/api/task-approvals", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    taskActionId: "507f1f77bcf86cd7994390a1",
                    decision: "approve",
                    parameters: { to: "attacker@example.com" },
                }),
            }) as never
        );

        expect(response.status).toBe(400);
        expect(updateTaskActionExecutionState).not.toHaveBeenCalled();
        expect(enqueueOutboxEvent).not.toHaveBeenCalled();
    });

    it("accepts an Allow AI tools approval that sends the stored parameters unchanged", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getTaskActionById as jest.Mock).mockResolvedValue(explicitRow());
        (assertCanDecideTaskExecutionApproval as jest.Mock).mockResolvedValue(undefined);
        (updateTaskActionExecutionState as jest.Mock).mockResolvedValue(pendingAction({ executionState: "approved" }));

        const response = await POST(
            new Request("http://localhost/api/task-approvals", {
                method: "POST",
                headers: { "content-type": "application/json" },
                // Same values, different key order: what the approvals UI sends.
                body: JSON.stringify({
                    taskActionId: "507f1f77bcf86cd7994390a1",
                    decision: "approve",
                    parameters: { source: "explicit-manager-request", titleHint: "Ship it" },
                }),
            }) as never
        );

        expect(response.status).toBe(200);
        expect(enqueueOutboxEvent).toHaveBeenCalled();
    });

    it("stores edited parameters on a single-call approval, which runs exactly them", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getTaskActionById as jest.Mock).mockResolvedValue(pendingAction());
        (assertCanDecideTaskExecutionApproval as jest.Mock).mockResolvedValue(undefined);
        (updateTaskActionExecutionState as jest.Mock).mockResolvedValue(pendingAction({ executionState: "approved" }));

        const response = await POST(
            new Request("http://localhost/api/task-approvals", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    taskActionId: "507f1f77bcf86cd7994390a1",
                    decision: "approve",
                    parameters: { to: "b@example.com", subject: "Hi" },
                }),
            }) as never
        );

        expect(response.status).toBe(200);
        expect(updateTaskActionExecutionState).toHaveBeenCalledWith(
            expect.objectContaining({ parameters: { to: "b@example.com", subject: "Hi" } })
        );
    });

    it("rejects pending action without outbox event", async () => {
        (requireAuthUser as jest.Mock).mockResolvedValue({ user: adminUser, response: null });
        (getTaskActionById as jest.Mock).mockResolvedValue(pendingAction());
        (assertCanDecideTaskExecutionApproval as jest.Mock).mockResolvedValue(undefined);
        (updateTaskActionExecutionState as jest.Mock).mockResolvedValue(
            pendingAction({ executionState: "rejected" })
        );

        const response = await POST(
            new Request("http://localhost/api/task-approvals", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    taskActionId: "507f1f77bcf86cd7994390a1",
                    decision: "reject",
                    reason: "nope",
                }),
            }) as never
        );

        expect(response.status).toBe(200);
        expect(enqueueOutboxEvent).not.toHaveBeenCalled();
    });
});
