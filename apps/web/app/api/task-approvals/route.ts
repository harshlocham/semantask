import { NextRequest, NextResponse } from "next/server";
import { withRequestCorrelation } from "@/lib/observability/with-correlation";
import { z } from "zod";
import { enqueueOutboxEvent } from "@/lib/services/outbox.service";
import {
    getPendingApprovalTaskActions,
    getPendingApprovalTaskActionsForOrganization,
    getTaskActionById,
    updateTaskActionExecutionState,
} from "@/lib/services/repositories/task.repo";
import { requireAuthUser } from "@/lib/utils/auth/requireAuthUser";
import {
    AuthorizationError,
    assertCanDecideTaskExecutionApproval,
} from "@semantask/services/authorization.service";
import {
    assertOrganizationActive,
    canManageMembers,
    getMembership,
} from "@semantask/services/organization.service";
import { resolveConversationLabels } from "@semantask/services/conversation-label.service";
import { Conversation } from "@/models/Conversation";
import TaskModel from "@/models/Task";

const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

const decisionSchema = z.object({
    taskActionId: z.string().regex(OBJECT_ID_PATTERN, "taskActionId must be an ObjectId"),
    decision: z.enum(["approve", "reject"]),
    reason: z.string().max(2000).optional(),
    reviewerComment: z.string().max(2000).optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
});

type PendingTaskAction = Awaited<ReturnType<typeof getPendingApprovalTaskActions>>[number];

type ApprovalNames = {
    taskTitles: Map<string, string>;
    conversationLabels: Map<string, string>;
};

/**
 * What a reviewer's client needs to tell a request apart and decide it. The
 * task's title and the conversation's label stand in for raw ids, and the
 * policy reasons and the Allow AI tools flag are read from the stored patch,
 * which stays on the server with the idempotency key.
 */
function serializeTaskAction(action: PendingTaskAction, names: ApprovalNames) {
    const taskId = action.taskId.toString();
    const conversationId = action.conversationId.toString();
    const after = asRecord(asRecord(action.patch).after);
    const policyDecision =
        after.policyDecision && typeof after.policyDecision === "object"
            ? asRecord(after.policyDecision)
            : null;
    return {
        _id: action._id.toString(),
        taskId,
        taskTitle: names.taskTitles.get(taskId) ?? null,
        conversationId,
        conversationLabel: names.conversationLabels.get(conversationId) ?? null,
        actorType: action.actorType,
        actorId: action.actorId ? action.actorId.toString() : null,
        actionType: action.actionType,
        toolName: action.toolName ?? null,
        messageId: action.messageId ? action.messageId.toString() : null,
        parameters: action.parameters ?? {},
        executionState: action.executionState ?? null,
        summary: action.summary ?? null,
        error: action.error ?? null,
        agentRun: after.explicitManagerRequest === true,
        policyReasons: policyDecision
            ? (Array.isArray(policyDecision.reasons) ? policyDecision.reasons : []).filter(
                  (entry): entry is string => typeof entry === "string"
              )
            : null,
        reason: action.reason,
        createdAt: action.createdAt.toISOString(),
    };
}

/**
 * Serialize approvals with their task titles and conversation labels, as
 * `viewerId` sees them. The names are display only, so a failed lookup leaves
 * them null: POST calls this after the decision is saved and queued, and an
 * error there would report a decision that went through as failed.
 */
async function serializeTaskActions(actions: PendingTaskAction[], viewerId: string) {
    const taskIds = Array.from(new Set(actions.map((action) => action.taskId.toString())));
    const [labelsResult, tasksResult] = await Promise.allSettled([
        resolveConversationLabels(
            actions.map((action) => action.conversationId.toString()),
            viewerId
        ),
        taskIds.length > 0
            ? TaskModel.find({ _id: { $in: taskIds } })
                  .select("title")
                  .lean<Array<{ _id: { toString(): string }; title?: string }>>()
            : Promise.resolve([]),
    ]);
    if (labelsResult.status === "rejected") {
        console.error("task-approvals: failed to load conversation labels", labelsResult.reason);
    }
    if (tasksResult.status === "rejected") {
        console.error("task-approvals: failed to load task titles", tasksResult.reason);
    }
    const conversationLabels =
        labelsResult.status === "fulfilled" ? labelsResult.value : new Map<string, string>();
    const taskTitles = new Map<string, string>();
    for (const task of tasksResult.status === "fulfilled" ? tasksResult.value : []) {
        if (task.title) taskTitles.set(task._id.toString(), task.title);
    }
    return actions.map((action) => serializeTaskAction(action, { taskTitles, conversationLabels }));
}

/** Canonical JSON (sorted keys, undefined dropped) so equal values compare equal. */
function canonicalJson(value: unknown): string {
    if (value === undefined) return "null";
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
        .join(",")}}`;
}

function asRecord(value: unknown): Record<string, unknown> {
    if (value && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }

    return {};
}

async function resolveOrganizationIdForAction(action: {
    conversationId: { toString(): string };
    taskId: { toString(): string };
}): Promise<string | null> {
    const conversationId = action.conversationId.toString();
    const conversation = await Conversation.findById(conversationId)
        .select("organizationId")
        .lean<{ organizationId?: { toString(): string } | null }>();
    if (conversation?.organizationId) {
        return conversation.organizationId.toString();
    }

    const task = await TaskModel.findById(action.taskId.toString())
        .select("organizationId")
        .lean<{ organizationId?: { toString(): string } | null }>();
    return task?.organizationId ? task.organizationId.toString() : null;
}

export async function GET(req: NextRequest) {
    const guard = await requireAuthUser();
    if (guard.response) return guard.response;

    const { searchParams } = new URL(req.url);
    // Only an omitted or empty value means "no conversation filter". Anything
    // else must be a well-formed id, so a whitespace-only value cannot widen
    // the scope to the org or global queue.
    const rawConversationId = searchParams.get("conversationId");
    const conversationId = rawConversationId === null || rawConversationId === ""
        ? undefined
        : rawConversationId;
    const organizationId = searchParams.get("organizationId") ?? undefined;
    const isPlatformAdmin = guard.user.role === "admin";

    // A malformed id made Conversation.findById throw a CastError, which
    // surfaced as a 500. Reject it before any lookup or access check.
    if (conversationId !== undefined && !OBJECT_ID_PATTERN.test(conversationId)) {
        return NextResponse.json({ error: "Invalid conversationId" }, { status: 400 });
    }

    try {
        if (isPlatformAdmin && !conversationId && !organizationId) {
            const actions = await getPendingApprovalTaskActions();
            return NextResponse.json(
                { approvals: await serializeTaskActions(actions, guard.user.id) },
                { status: 200 }
            );
        }

        if (conversationId) {
            const conversation = await Conversation.findById(conversationId)
                .select("organizationId")
                .lean<{ organizationId?: { toString(): string } | null }>();
            const orgId = conversation?.organizationId?.toString() ?? null;
            await assertCanDecideTaskExecutionApproval(
                guard.user.id,
                { conversationId, organizationId: orgId },
                { userRole: guard.user.role, allowAdminBypass: true }
            );
            const actions = await getPendingApprovalTaskActions(conversationId);
            return NextResponse.json(
                { approvals: await serializeTaskActions(actions, guard.user.id) },
                { status: 200 }
            );
        }

        if (organizationId) {
            await assertOrganizationActive(organizationId);
            if (!isPlatformAdmin) {
                const membership = await getMembership(organizationId, guard.user.id);
                if (!membership || !canManageMembers(membership.role)) {
                    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
                }
            }

            const actions = await getPendingApprovalTaskActionsForOrganization(organizationId);
            return NextResponse.json(
                { approvals: await serializeTaskActions(actions, guard.user.id) },
                { status: 200 }
            );
        }

        return NextResponse.json(
            { error: "organizationId or conversationId is required" },
            { status: 400 }
        );
    } catch (error) {
        if (error instanceof AuthorizationError) {
            return NextResponse.json(
                { error: error.code === "NOT_FOUND" ? "Not found" : "Forbidden" },
                { status: error.code === "NOT_FOUND" ? 404 : 403 }
            );
        }
        console.error("GET /api/task-approvals error", error);
        return NextResponse.json({ error: "Failed to load approvals" }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    return withRequestCorrelation(req, async () => {
        const guard = await requireAuthUser();
        if (guard.response) return guard.response;

        let rawBody: unknown;
        try {
            rawBody = await req.json();
        } catch {
            return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
        }

        const parse = decisionSchema.safeParse(rawBody);
        if (!parse.success) {
            return NextResponse.json({ error: "Invalid approval decision payload" }, { status: 400 });
        }

        const body = parse.data;
        const action = await getTaskActionById(body.taskActionId);

        if (!action) {
            return NextResponse.json({ error: "Approval request not found" }, { status: 404 });
        }

        if (action.executionState !== "approval_pending") {
            return NextResponse.json(
                { error: `Approval request is not pending (state=${action.executionState ?? "null"})` },
                { status: 409 }
            );
        }

        try {
            const organizationId = await resolveOrganizationIdForAction(action);
            await assertCanDecideTaskExecutionApproval(
                guard.user.id,
                {
                    conversationId: action.conversationId.toString(),
                    organizationId,
                },
                { userRole: guard.user.role, allowAdminBypass: true }
            );
        } catch (error) {
            if (error instanceof AuthorizationError) {
                return NextResponse.json({ error: "Forbidden" }, { status: 403 });
            }
            throw error;
        }

        if (body.decision === "reject") {
            const rejectNote = body.reason ?? body.reviewerComment ?? "Rejected by reviewer.";
            const updated = await updateTaskActionExecutionState({
                taskActionId: body.taskActionId,
                executionState: "rejected",
                summary: action.summary ?? null,
                error: rejectNote,
                reason: `${action.reason}${rejectNote ? ` | reviewer: ${rejectNote}` : ""}`,
            });

            return NextResponse.json(
                { approval: updated ? (await serializeTaskActions([updated], guard.user.id))[0] : null },
                { status: 200 }
            );
        }

        const patchAfter = asRecord(action.patch?.after);
        const explicitManagerRequest = patchAfter.explicitManagerRequest === true;
        // An "Allow AI tools" approval starts an agent run that plans its own
        // calls; its parameters are hints the run does not use. Refuse edits so
        // a reviewer is not led to think they bind the run. A single-call
        // approval runs exactly the approved parameters, so edits apply there.
        if (
            explicitManagerRequest
            && body.parameters !== undefined
            && canonicalJson(body.parameters) !== canonicalJson(action.parameters ?? {})
        ) {
            return NextResponse.json(
                {
                    error: "Parameters cannot be edited on an Allow AI tools request: the approved run plans its own tool calls.",
                },
                { status: 400 }
            );
        }

        const approvedParameters = body.parameters ?? action.parameters ?? {};
        const reviewerComment = body.reviewerComment ?? body.reason ?? "Approved by reviewer.";
        // Marks an approved explicit manager request. The worker stops it at
        // ingress under suggest_only and runs it after policy otherwise.
        const humanApprovedExecution = explicitManagerRequest;

        const updated = await updateTaskActionExecutionState({
            taskActionId: body.taskActionId,
            executionState: "approved",
            summary: action.summary ?? null,
            error: null,
            parameters: approvedParameters,
            reason: `${action.reason}${reviewerComment ? ` | reviewer: ${reviewerComment}` : ""}`,
            patch: {
                before: action.patch?.before ?? null,
                after: {
                    ...patchAfter,
                    approvedParameters,
                    reviewerComment,
                    approvedAt: new Date().toISOString(),
                    explicitManagerRequest,
                    humanApprovedExecution,
                },
            },
        });

        await enqueueOutboxEvent({
            topic: "task.execution.approved",
            dedupeKey: `task.execution.approved:${body.taskActionId}`,
            payload: {
                taskId: action.taskId.toString(),
                conversationId: action.conversationId.toString(),
                taskActionId: body.taskActionId,
                approvedByType: guard.user.role === "admin" ? "system" : "user",
                approvedById: guard.user.id,
                reason: reviewerComment,
                humanApprovedExecution,
                explicitManagerRequest,
            },
        });

        return NextResponse.json(
            { approval: updated ? (await serializeTaskActions([updated], guard.user.id))[0] : null },
            { status: 200 }
        );
    });
}
