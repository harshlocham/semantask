import mongoose, { Types } from "mongoose";
import type { ExecutionMode } from "@semantask/types";
import { connectToDatabase } from "@semantask/db";
import TaskModel, { type ITask } from "@semantask/db/models/Task";
import type { ITaskAction } from "@semantask/db/models/TaskAction";
import { AuthorizationError } from "./authorization-errors";
import {
    assertCanDecideTaskExecutionApproval,
    type ConversationAccessOptions,
} from "./authorization.service";
import { ConflictError, ValidationError } from "./organization-errors";
import { isMongoTransactionUnsupported } from "./mongo-transaction";
import {
    getEffectiveExecutionMode,
    getOrganizationPolicy,
} from "./organization-policy.service";
import {
    buildTaskActionIdempotencyKey,
    createTaskAction,
    EXPLICIT_REQUEST_FLOW_VERSION,
    getInFlightExplicitRequestTaskAction,
    countSettledExplicitRequestTaskActions,
} from "./repositories/task.repo";
import { enqueueTaskExecutionRequested } from "./task-execution-enqueue.service";

const toObjectId = (value: string) => new Types.ObjectId(value);

function isValidObjectId(value: string): boolean {
    return Types.ObjectId.isValid(value) && String(new Types.ObjectId(value)) === value;
}

export type RequestTaskExecutionInput = {
    taskId: string;
    actorUserId: string;
    reason?: string;
    authOptions?: ConversationAccessOptions;
};

export const SUGGEST_ONLY_REQUEST_REFUSED_MESSAGE =
    "AI tools are off in this workspace (execution mode: suggest only), so execution cannot be requested.";

/**
 * Workspace execution mode for a task, resolved the same way the worker does:
 * organization policy, then the grandfather list, then DEFAULT_EXECUTION_MODE.
 */
async function resolveTaskExecutionMode(organizationId: string | null): Promise<ExecutionMode> {
    const orgPolicy = organizationId ? await getOrganizationPolicy(organizationId) : null;
    return getEffectiveExecutionMode({
        organizationId,
        executionMode: orgPolicy?.executionMode ?? null,
    });
}

/**
 * Under suggest_only the worker stops an approved request before it runs and
 * ToolExecutor denies every tool, so a request could only end in a block
 * (ADR-005). Refuse it up front instead of creating a dead-end approval.
 */
export function canRequestExecutionInMode(executionMode: ExecutionMode): boolean {
    return executionMode !== "suggest_only";
}

export type TaskExecutionRequestAvailability = {
    executionMode: ExecutionMode;
    canRequest: boolean;
    /** Personal workspaces take DEFAULT_EXECUTION_MODE; only orgs have a policy to change. */
    workspace: "organization" | "personal";
};

export type GetTaskExecutionRequestAvailabilityInput = {
    taskId: string;
    actorUserId: string;
    authOptions?: ConversationAccessOptions;
};

/**
 * Whether `requestTaskExecution` would accept a request for this task, for the
 * UI. Same authorization as the request itself, so it reveals nothing more.
 */
export async function getTaskExecutionRequestAvailability(
    input: GetTaskExecutionRequestAvailabilityInput
): Promise<TaskExecutionRequestAvailability> {
    if (!isValidObjectId(input.taskId) || !isValidObjectId(input.actorUserId)) {
        throw new ValidationError("taskId and actorUserId must be valid ObjectIds");
    }

    await connectToDatabase();

    const task = await TaskModel.findById(toObjectId(input.taskId)).exec();
    if (!task) {
        throw new AuthorizationError("NOT_FOUND", "Task not found");
    }

    const conversationId = task.conversationId.toString();
    const organizationId = task.organizationId ? task.organizationId.toString() : null;

    await assertCanDecideTaskExecutionApproval(
        input.actorUserId,
        { conversationId, organizationId },
        input.authOptions
    );

    const executionMode = await resolveTaskExecutionMode(organizationId);
    return {
        executionMode,
        canRequest: canRequestExecutionInMode(executionMode),
        workspace: organizationId ? "organization" : "personal",
    };
}

export type RequestTaskExecutionResult = {
    taskAction: ITaskAction;
    enqueued: boolean;
    alreadyPending: boolean;
};

function serializeActionSummary(task: ITask, reason?: string): string {
    const base = "Explicit manager request to allow AI tool execution.";
    if (reason && reason.trim().length > 0) {
        return `${base} ${reason.trim()}`;
    }
    return `${base} Task: ${task.title}`;
}

/**
 * Explicit S2.4 path: request AI tool execution for an existing coordination Task.
 * Distinct from WorkSuggestion accept — never called by accept.
 */
export async function requestTaskExecution(
    input: RequestTaskExecutionInput
): Promise<RequestTaskExecutionResult> {
    if (!isValidObjectId(input.taskId) || !isValidObjectId(input.actorUserId)) {
        throw new ValidationError("taskId and actorUserId must be valid ObjectIds");
    }

    await connectToDatabase();

    const task = await TaskModel.findById(toObjectId(input.taskId)).exec();
    if (!task) {
        throw new AuthorizationError("NOT_FOUND", "Task not found");
    }

    const conversationId = task.conversationId.toString();
    const organizationId = task.organizationId ? task.organizationId.toString() : null;

    await assertCanDecideTaskExecutionApproval(
        input.actorUserId,
        { conversationId, organizationId },
        input.authOptions
    );

    const executionMode = await resolveTaskExecutionMode(organizationId);
    if (!canRequestExecutionInMode(executionMode)) {
        throw new ConflictError(SUGGEST_ONLY_REQUEST_REFUSED_MESSAGE);
    }

    const existingInFlight = await getInFlightExplicitRequestTaskAction(input.taskId);
    if (existingInFlight) {
        return {
            taskAction: existingInFlight,
            enqueued: false,
            alreadyPending: true,
        };
    }

    const parameters: Record<string, unknown> = {
        titleHint: task.title,
        descriptionHint: task.description ?? "",
        content: [task.title, task.description]
            .filter((part) => typeof part === "string" && part.trim().length > 0)
            .join("\n\n"),
        source: "explicit-manager-request",
    };

    const triggerMessageId = task.sourceMessageIds?.[0]
        ? task.sourceMessageIds[0].toString()
        : input.taskId;

    // One key per request generation: the number of settled requests. It
    // cannot change while a request is in flight, so concurrent requests get
    // the same key and collide (the loser returns the winner as
    // alreadyPending). A request made after the previous one settled gets a
    // fresh key.
    let taskAction: ITaskAction | null = null;
    for (let attempt = 0; attempt < 2 && !taskAction; attempt += 1) {
        const settledRequests = await countSettledExplicitRequestTaskActions(input.taskId);
        try {
            taskAction = await createTaskAction({
                taskId: input.taskId,
                conversationId,
                actorType: "user",
                actorId: input.actorUserId,
                actionType: "none",
                toolName: "none",
                messageId: task.sourceMessageIds?.[0] ? task.sourceMessageIds[0].toString() : null,
                parameters,
                executionState: "requested",
                summary: serializeActionSummary(task, input.reason),
                error: null,
                patch: {
                    before: null,
                    after: {
                        actionType: "none",
                        toolName: "none",
                        source: "explicit-manager-request",
                        explicitManagerRequest: true,
                        explicitRequestFlowVersion: EXPLICIT_REQUEST_FLOW_VERSION,
                        needsApproval: true,
                    },
                },
                reason: input.reason?.trim() || "Manager requested AI tool execution",
                idempotencyKey: buildTaskActionIdempotencyKey(
                    input.taskId,
                    "requested:none",
                    `explicit-gen-${settledRequests}`
                ),
            });
        } catch (error) {
            const maybeMongoError = error as { code?: number };
            if (maybeMongoError?.code !== 11000) {
                throw error;
            }
            const racedInFlight = await getInFlightExplicitRequestTaskAction(input.taskId);
            if (racedInFlight) {
                return {
                    taskAction: racedInFlight,
                    enqueued: false,
                    alreadyPending: true,
                };
            }
            // The colliding request settled before we could return it, so the
            // count has moved on: retry once with the next generation.
            if (attempt === 1) {
                throw error;
            }
        }
    }
    if (!taskAction) {
        throw new Error("Failed to create the execution request");
    }

    const enqueueResult = await enqueueTaskExecutionRequested({
        dedupeKey: `task.execution.requested:${input.taskId}:explicit:${taskAction._id.toString()}`,
        executionMode,
        explicitManagerRequest: true,
        payload: {
            taskId: input.taskId,
            conversationId,
            triggerMessageId,
            requestedByType: "user",
            requestedById: input.actorUserId,
            actionType: "none",
            parameters,
            confidence: 1,
            needsApproval: true,
            explicitManagerRequest: true,
            // The worker settles this row: promoted to approval_pending, or
            // moved to approved/blocked when policy decides without a reviewer.
            requestTaskActionId: taskAction._id.toString(),
        },
    });

    if (organizationId) {
        void (async () => {
            try {
                const { notifyApprovalRequired } = await import("./notify-approval.service");
                await notifyApprovalRequired({
                    organizationId,
                    taskId: input.taskId,
                    actionId: taskAction._id.toString(),
                    title: task.title,
                    conversationId,
                    actorUserId: input.actorUserId,
                });
            } catch (error) {
                console.error("approval notify lookup failed", error);
            }
        })();
    }

    return {
        taskAction,
        enqueued: enqueueResult.enqueued,
        alreadyPending: false,
    };
}

export const TASK_CLARIFICATION_REPLY_MAX_LENGTH = 2000;

/** `source` on the re-enqueued execution request; distinct from suggestion accept. */
export const TASK_CLARIFICATION_SOURCE = "task.clarification.answered" as const;

export type AnswerTaskClarificationInput = {
    taskId: string;
    actorUserId: string;
    reply: string;
    authOptions?: ConversationAccessOptions;
};

export type AnswerTaskClarificationResult = {
    task: ITask;
    enqueued: boolean;
};

/**
 * Answer the question a paused agent run asked, and resume the run.
 *
 * Stores the reply on `Task.clarification` and re-enqueues
 * `task.execution.requested` in one transaction. The resumed run takes the same
 * path as any manager request — enqueue boundary, suggest_only ingress gate,
 * execution policy, lease — so answering never bypasses approval. The worker
 * reads the reply from the task, so it survives an approval round trip.
 */
export async function answerTaskClarification(
    input: AnswerTaskClarificationInput
): Promise<AnswerTaskClarificationResult> {
    if (!isValidObjectId(input.taskId) || !isValidObjectId(input.actorUserId)) {
        throw new ValidationError("taskId and actorUserId must be valid ObjectIds");
    }

    const reply = typeof input.reply === "string" ? input.reply.trim() : "";
    if (reply.length === 0) {
        throw new ValidationError("reply is required");
    }
    if (reply.length > TASK_CLARIFICATION_REPLY_MAX_LENGTH) {
        throw new ValidationError(`reply must be at most ${TASK_CLARIFICATION_REPLY_MAX_LENGTH} characters`);
    }

    await connectToDatabase();

    const task = await TaskModel.findById(toObjectId(input.taskId)).exec();
    if (!task) {
        throw new AuthorizationError("NOT_FOUND", "Task not found");
    }

    const conversationId = task.conversationId.toString();
    const organizationId = task.organizationId ? task.organizationId.toString() : null;

    // Same permission as requesting execution: answering resumes tool execution.
    await assertCanDecideTaskExecutionApproval(
        input.actorUserId,
        { conversationId, organizationId },
        input.authOptions
    );

    if (task.cancelRequestedAt) {
        throw new ConflictError("Task has been cancelled");
    }

    const pending = task.clarification;
    if (task.status !== "waiting_for_input" || !pending?.question || pending.reply) {
        throw new ConflictError("Task is not waiting for a clarification reply");
    }

    const orgPolicy = organizationId ? await getOrganizationPolicy(organizationId) : null;
    const executionMode = getEffectiveExecutionMode({
        organizationId,
        executionMode: orgPolicy?.executionMode ?? null,
    });

    const actorObjectId = toObjectId(input.actorUserId);
    const resumeId = new Types.ObjectId().toString();
    const triggerMessageId = task.sourceMessageIds?.[0]
        ? task.sourceMessageIds[0].toString()
        : input.taskId;

    // Match the exact question that was asked: a newer pause replaces it.
    const pendingFilter = {
        _id: task._id,
        status: "waiting_for_input",
        cancelRequestedAt: null,
        "clarification.question": pending.question,
        "clarification.reply": null,
        "clarification.askedAt": pending.askedAt ?? null,
    };

    const storeReply = async (session?: mongoose.ClientSession) => {
        const updated = await TaskModel.findOneAndUpdate(
            pendingFilter,
            {
                $set: {
                    "clarification.reply": reply,
                    "clarification.answeredAt": new Date(),
                    "clarification.answeredBy": actorObjectId,
                    updatedBy: actorObjectId,
                },
            },
            { new: true, ...(session ? { session } : {}) }
        ).exec();
        if (!updated) {
            throw new ConflictError("Task is not waiting for a clarification reply");
        }
        return updated;
    };

    const enqueueResume = async (session?: mongoose.ClientSession) => {
        const result = await enqueueTaskExecutionRequested({
            dedupeKey: `task.execution.requested:${input.taskId}:clarification:${resumeId}`,
            executionMode,
            explicitManagerRequest: true,
            source: TASK_CLARIFICATION_SOURCE,
            ...(session ? { session } : {}),
            payload: {
                taskId: input.taskId,
                conversationId,
                triggerMessageId,
                requestedByType: "user",
                requestedById: input.actorUserId,
                actionType: "none",
                parameters: {
                    titleHint: task.title,
                    descriptionHint: task.description ?? "",
                    source: TASK_CLARIFICATION_SOURCE,
                },
                confidence: 1,
                needsApproval: true,
                explicitManagerRequest: true,
                clarificationResumeId: resumeId,
            },
        });
        if (!result.enqueued) {
            throw new ConflictError("Execution could not be resumed for this task");
        }
    };

    let updatedTask: ITask | null = null;
    const session = await mongoose.startSession();
    try {
        await session.withTransaction(async () => {
            updatedTask = await storeReply(session);
            await enqueueResume(session);
        });
    } catch (error) {
        if (!isMongoTransactionUnsupported(error)) {
            throw error;
        }

        // Standalone Mongo: write, then enqueue; undo the reply if enqueue fails
        // so the user can answer again instead of being stuck.
        updatedTask = await storeReply();
        try {
            await enqueueResume();
        } catch (enqueueError) {
            await TaskModel.updateOne(
                { _id: task._id, "clarification.reply": reply, "clarification.resumedAt": null },
                { $set: { "clarification.reply": null, "clarification.answeredAt": null, "clarification.answeredBy": null } }
            ).exec();
            throw enqueueError;
        }
    } finally {
        await session.endSession();
    }

    if (!updatedTask) {
        throw new Error("Failed to store clarification reply");
    }

    return { task: updatedTask, enqueued: true };
}
