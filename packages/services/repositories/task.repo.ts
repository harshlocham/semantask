import { toDueDay } from "@semantask/types";
import { Types } from "mongoose";
import { createHash } from "node:crypto";
import { connectToDatabase } from "@semantask/db";
import TaskModel, { ITask } from "@semantask/db/models/Task";
import TaskActionModel, { ITaskAction } from "@semantask/db/models/TaskAction";
import MessageModel, { IMessage } from "@semantask/db/models/Message";
import { Conversation } from "@semantask/db/models/Conversation";
import type { CreateTaskActionInput, CreateTaskInput, LinkMessageToTaskInput, UpdateTaskInput } from "../validators/task.schema";

const toObjectId = (value: string) => new Types.ObjectId(value);

function normalizeForStableHash(value: unknown, seen: WeakSet<object>): unknown {
    if (value === null) return null;

    const valueType = typeof value;
    if (valueType === "string" || valueType === "number" || valueType === "boolean") {
        return value;
    }

    if (valueType === "undefined") {
        return "[Undefined]";
    }

    if (valueType === "bigint") {
        return (value as bigint).toString();
    }

    if (valueType === "symbol") {
        return (value as symbol).toString();
    }

    if (valueType === "function") {
        return "[Function]";
    }

    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? "[Invalid Date]" : value.toISOString();
    }

    if (value instanceof Types.ObjectId) {
        return value.toHexString();
    }

    if (valueType !== "object") {
        return String(value);
    }

    const objectValue = value as object;
    if (seen.has(objectValue)) {
        return "[Circular]";
    }
    seen.add(objectValue);

    try {
        const maybeToJSON = (value as { toJSON?: () => unknown }).toJSON;
        if (typeof maybeToJSON === "function") {
            try {
                return normalizeForStableHash(maybeToJSON.call(value), seen);
            } catch {
                return "[toJSON-error]";
            }
        }

        if (Array.isArray(value)) {
            return value.map((entry) => normalizeForStableHash(entry, seen));
        }

        const output: Record<string, unknown> = {};
        const keys = Object.keys(value as Record<string, unknown>).sort();
        for (const key of keys) {
            output[key] = normalizeForStableHash((value as Record<string, unknown>)[key], seen);
        }

        return output;
    } finally {
        seen.delete(objectValue);
    }
}

function stableStringify(value: unknown): string {
    const normalized = normalizeForStableHash(value, new WeakSet<object>());
    return JSON.stringify(normalized);
}

export function buildTaskDedupeKey(
    conversationId: string,
    toolName: string,
    parameters: Record<string, unknown> = {},
    sourceMessageId?: string | null
) {
    const normalizedToolName = toolName.trim().toLowerCase();
    const hashInput = stableStringify({
        toolName: normalizedToolName,
        parameters,
    });

    const digest = createHash("sha256").update(hashInput).digest("hex");
    return [conversationId, digest, sourceMessageId ?? ""].join("::");
}

export function buildTaskActionIdempotencyKey(taskId: string, actionType: string, sourceId?: string | null) {
    return [taskId, actionType, sourceId ?? ""].join("::");
}

export function deriveTaskDedupeKey(input: {
    conversationId: string;
    title?: string;
    sourceMessageId?: string | null;
    toolName?: string;
    parameters?: Record<string, unknown>;
}) {
    const toolName = input.toolName ?? "manual";
    const parameters = input.parameters ?? (input.title
        ? { title: input.title.trim().toLowerCase().replace(/\s+/g, " ") }
        : {});

    return buildTaskDedupeKey(input.conversationId, toolName, parameters, input.sourceMessageId ?? null);
}

export async function createTask(input: CreateTaskInput): Promise<ITask> {
    await connectToDatabase();

    let organizationId: Types.ObjectId | null = input.organizationId
        ? toObjectId(input.organizationId)
        : null;

    if (!organizationId) {
        const conversation = await Conversation.findById(input.conversationId)
            .select("organizationId")
            .lean<{ organizationId?: Types.ObjectId | null }>();
        if (conversation?.organizationId) {
            organizationId = conversation.organizationId;
        }
    }

    const task = new TaskModel({
        conversationId: toObjectId(input.conversationId),
        organizationId,
        parentTaskId: input.parentTaskId ? toObjectId(input.parentTaskId) : null,
        suggestionId: input.suggestionId ? toObjectId(input.suggestionId) : null,
        title: input.title,
        description: input.description ?? "",
        status: "pending",
        boardStatus: input.boardStatus ?? "todo",
        priority: input.priority ?? "medium",
        assignees: input.assignees.map(toObjectId),
        dueAt: input.dueAt ? toDueDay(input.dueAt) : null,
        createdBy: toObjectId(input.createdBy),
        source: input.source,
        sourceMessageIds: input.sourceMessageIds.map(toObjectId),
        latestContextMessageId: input.latestContextMessageId ? toObjectId(input.latestContextMessageId) : null,
        confidence: input.confidence ?? 1,
        tags: input.tags ?? [],
        dedupeKey: input.dedupeKey,
        subTasks: input.subTasks?.map(toObjectId) ?? [],
        dependencyIds: input.dependencyIds?.map(toObjectId) ?? [],
        retryCount: 0,
        maxRetries: 2,
        lifecycleState: input.lifecycleState ?? "ready",
        iterationCount: input.iterationCount ?? 0,
        currentRunId: input.currentRunId ? toObjectId(input.currentRunId) : null,
        currentStepId: input.currentStepId ?? null,
        leaseOwner: input.leaseOwner ?? null,
        leaseExpiresAt: input.leaseExpiresAt ?? null,
        lastHeartbeatAt: input.lastHeartbeatAt ?? null,
        nextRetryAt: input.nextRetryAt ?? null,
        blockedReason: input.blockedReason ?? null,
        pausedReason: input.pausedReason ?? null,
        progress: input.progress ?? 0,
        checkpoints: input.checkpoints ?? [],
        executionHistory: input.executionHistory ?? {
            attempts: 0,
            failures: 0,
            results: [],
        },
        result: {
            success: false,
            confidence: 0,
            evidence: null,
        },
    });

    await task.save();
    return task;
}

export async function upsertTaskByDedupeKey(input: CreateTaskInput): Promise<ITask> {
    await connectToDatabase();

    const task = await TaskModel.findOneAndUpdate(
        { dedupeKey: input.dedupeKey },
        {
            $setOnInsert: {
                conversationId: toObjectId(input.conversationId),
                parentTaskId: input.parentTaskId ? toObjectId(input.parentTaskId) : null,
                suggestionId: input.suggestionId ? toObjectId(input.suggestionId) : null,
                title: input.title,
                description: input.description ?? "",
                status: "pending",
                boardStatus: input.boardStatus ?? "todo",
                priority: input.priority ?? "medium",
                assignees: input.assignees.map(toObjectId),
                dueAt: input.dueAt ? toDueDay(input.dueAt) : null,
                createdBy: toObjectId(input.createdBy),
                source: input.source,
                sourceMessageIds: input.sourceMessageIds.map(toObjectId),
                latestContextMessageId: input.latestContextMessageId ? toObjectId(input.latestContextMessageId) : null,
                confidence: input.confidence ?? 1,
                tags: input.tags ?? [],
                dedupeKey: input.dedupeKey,
                subTasks: input.subTasks?.map(toObjectId) ?? [],
                dependencyIds: input.dependencyIds?.map(toObjectId) ?? [],
                retryCount: 0,
                maxRetries: 2,
                lifecycleState: input.lifecycleState ?? "ready",
                iterationCount: input.iterationCount ?? 0,
                currentRunId: input.currentRunId ? toObjectId(input.currentRunId) : null,
                currentStepId: input.currentStepId ?? null,
                leaseOwner: input.leaseOwner ?? null,
                leaseExpiresAt: input.leaseExpiresAt ?? null,
                lastHeartbeatAt: input.lastHeartbeatAt ?? null,
                nextRetryAt: input.nextRetryAt ?? null,
                blockedReason: input.blockedReason ?? null,
                pausedReason: input.pausedReason ?? null,
                progress: input.progress ?? 0,
                checkpoints: input.checkpoints ?? [],
                executionHistory: input.executionHistory ?? {
                    attempts: 0,
                    failures: 0,
                    results: [],
                },
                result: {
                    success: false,
                    confidence: 0,
                    evidence: null,
                },
            },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    if (!task) {
        throw new Error("Failed to create or load task");
    }

    return task;
}

export async function updateTask(update: UpdateTaskInput): Promise<ITask | null> {
    await connectToDatabase();

    const next = await TaskModel.findByIdAndUpdate(
        update.taskId,
        {
            ...(update.title !== undefined ? { title: update.title } : {}),
            ...(update.description !== undefined ? { description: update.description } : {}),
            ...(update.status !== undefined ? { status: update.status } : {}),
            ...(update.boardStatus !== undefined ? { boardStatus: update.boardStatus } : {}),
            ...(update.priority !== undefined ? { priority: update.priority } : {}),
            ...(update.assignees !== undefined ? { assignees: update.assignees.map(toObjectId) } : {}),
            ...(update.dueAt !== undefined ? { dueAt: update.dueAt ? toDueDay(update.dueAt) : null } : {}),
            ...(update.tags !== undefined ? { tags: update.tags } : {}),
            ...(update.parentTaskId !== undefined
                ? { parentTaskId: update.parentTaskId ? toObjectId(update.parentTaskId) : null }
                : {}),
            ...(update.subTasks !== undefined ? { subTasks: update.subTasks.map(toObjectId) } : {}),
            ...(update.dependencyIds !== undefined ? { dependencyIds: update.dependencyIds.map(toObjectId) } : {}),
            ...(update.latestContextMessageId !== undefined
                ? { latestContextMessageId: update.latestContextMessageId ? toObjectId(update.latestContextMessageId) : null }
                : {}),
            ...(update.result !== undefined ? { result: update.result } : {}),
            ...(update.retryCount !== undefined ? { retryCount: update.retryCount } : {}),
            ...(update.maxRetries !== undefined ? { maxRetries: update.maxRetries } : {}),
            ...(update.progress !== undefined ? { progress: update.progress } : {}),
            ...(update.checkpoints !== undefined ? { checkpoints: update.checkpoints } : {}),
            ...(update.executionHistory !== undefined ? { executionHistory: update.executionHistory } : {}),
            ...(update.updatedBy !== undefined
                ? { updatedBy: update.updatedBy ? toObjectId(update.updatedBy) : null }
                : {}),
        },
        { new: true }
    );

    return next;
}

export async function createTaskAction(input: CreateTaskActionInput): Promise<ITaskAction> {
    await connectToDatabase();

    const action = new TaskActionModel({
        taskId: toObjectId(input.taskId),
        conversationId: toObjectId(input.conversationId),
        actorType: input.actorType,
        actorId: input.actorId ? toObjectId(input.actorId) : null,
        actionType: input.actionType,
        toolName: input.toolName ?? input.actionType,
        messageId: input.messageId ? toObjectId(input.messageId) : null,
        parameters: input.parameters ?? {},
        executionState: input.executionState ?? null,
        summary: input.summary ?? null,
        error: input.error ?? null,
        patch: input.patch,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
    });

    await action.save();
    return action;
}

export async function getLatestExecutionTaskAction(taskId: string): Promise<ITaskAction | null> {
    await connectToDatabase();

    return TaskActionModel.findOne({
        taskId: toObjectId(taskId),
    })
        .sort({ createdAt: -1 })
        .exec();
}

export async function migrateTaskActionToolNames(taskId?: string): Promise<{ matchedCount: number; modifiedCount: number }> {
    await connectToDatabase();

    const query: Record<string, unknown> = {
        $or: [
            { toolName: { $exists: false } },
            { toolName: null },
            { toolName: "" },
        ],
    };

    if (taskId) {
        query.taskId = toObjectId(taskId);
    }

    const result = await TaskActionModel.updateMany(query, [
        {
            $set: {
                toolName: "$actionType",
            },
        },
    ]);

    return {
        matchedCount: result.matchedCount,
        modifiedCount: result.modifiedCount,
    };
}

export async function getTaskActionById(taskActionId: string): Promise<ITaskAction | null> {
    await connectToDatabase();
    return TaskActionModel.findById(toObjectId(taskActionId)).exec();
}

export async function getPendingApprovalTaskActions(conversationId?: string): Promise<ITaskAction[]> {
    await connectToDatabase();

    const query: Record<string, unknown> = {
        executionState: "approval_pending",
    };

    if (conversationId) {
        query.conversationId = toObjectId(conversationId);
    }

    return TaskActionModel.find(query)
        .sort({ createdAt: -1 })
        .exec();
}

export async function getPendingApprovalTaskActionForTask(taskId: string): Promise<ITaskAction | null> {
    await connectToDatabase();
    return TaskActionModel.findOne({
        taskId: toObjectId(taskId),
        executionState: "approval_pending",
    })
        .sort({ createdAt: -1 })
        .exec();
}

/**
 * Marker on explicit request rows the worker settles. Rows written before the
 * worker settled them stay `requested` forever, so only marked rows count as
 * in flight while `requested`.
 */
export const EXPLICIT_REQUEST_FLOW_VERSION = 2;

/** Request states that count as in flight; see getInFlightExplicitRequestTaskAction. */
const IN_FLIGHT_EXPLICIT_REQUEST_STATES = [
    { executionState: "approval_pending" },
    {
        executionState: "requested",
        "patch.after.explicitRequestFlowVersion": EXPLICIT_REQUEST_FLOW_VERSION,
    },
];

/**
 * Find an in-flight explicit manager request: one the worker has not picked up
 * yet (`requested`), or one awaiting a reviewer (`approval_pending`).
 */
export async function getInFlightExplicitRequestTaskAction(
    taskId: string
): Promise<ITaskAction | null> {
    await connectToDatabase();
    return TaskActionModel.findOne({
        taskId: toObjectId(taskId),
        "patch.after.explicitManagerRequest": true,
        $or: IN_FLIGHT_EXPLICIT_REQUEST_STATES,
    })
        .sort({ createdAt: -1 })
        .exec();
}

/**
 * Number of settled requests made through requestTaskExecution; a new
 * request's idempotency key is derived from it. Only rows carrying
 * EXPLICIT_REQUEST_FLOW_VERSION count. Other explicit rows, such as the
 * approval row a clarification resume writes, can settle while a request is
 * in flight and would move the count under it. A counted row settles only
 * after it was the one in-flight request, settled rows never return to an
 * in-flight state, the marker survives every later write, and TaskActions are
 * not deleted. So the count stays fixed while a request is in flight
 * (concurrent requests collide on one key) and grows once it settles. It does
 * not depend on createdAt or ObjectId order, which clock skew can reverse.
 */
export async function countSettledExplicitRequestTaskActions(taskId: string): Promise<number> {
    await connectToDatabase();
    return TaskActionModel.countDocuments({
        taskId: toObjectId(taskId),
        "patch.after.explicitManagerRequest": true,
        "patch.after.explicitRequestFlowVersion": EXPLICIT_REQUEST_FLOW_VERSION,
        executionState: { $nin: ["requested", "approval_pending"] },
    }).exec();
}

function explicitRequestFilter(taskActionId: string, taskId: string) {
    return {
        _id: toObjectId(taskActionId),
        taskId: toObjectId(taskId),
        "patch.after.explicitManagerRequest": true,
    };
}

/**
 * Policy requires approval for an explicit request: the request row itself
 * becomes the row a reviewer approves, so its `explicitManagerRequest` marker
 * reaches the approval decision. Idempotent under redelivery: returns the row
 * in whatever state it is already in, or null when there is no such row.
 */
export async function promoteExplicitRequestToApprovalPending(input: {
    taskActionId: string;
    taskId: string;
    policyDecision: unknown;
    reason: string;
}): Promise<ITaskAction | null> {
    if (!Types.ObjectId.isValid(input.taskActionId) || !Types.ObjectId.isValid(input.taskId)) {
        return null;
    }
    await connectToDatabase();
    const filter = explicitRequestFilter(input.taskActionId, input.taskId);
    const promoted = await TaskActionModel.findOneAndUpdate(
        { ...filter, executionState: "requested" },
        {
            $set: {
                executionState: "approval_pending",
                reason: input.reason,
                "patch.after.status": "approval_pending",
                "patch.after.policyDecision": input.policyDecision,
            },
        },
        { new: true }
    ).exec();
    if (promoted) {
        return promoted;
    }
    return TaskActionModel.findOne(filter).exec();
}

/**
 * Policy decided an explicit request without a reviewer: `approved` when it
 * runs, `blocked` when it is refused. Only moves a row still in `requested`.
 */
export async function settleExplicitRequest(input: {
    taskActionId: string;
    taskId: string;
    executionState: "approved" | "blocked";
    error?: string | null;
}): Promise<void> {
    if (!Types.ObjectId.isValid(input.taskActionId) || !Types.ObjectId.isValid(input.taskId)) {
        return;
    }
    await connectToDatabase();
    await TaskActionModel.updateOne(
        { ...explicitRequestFilter(input.taskActionId, input.taskId), executionState: "requested" },
        {
            $set: {
                executionState: input.executionState,
                error: input.error ?? null,
            },
        }
    ).exec();
}

export async function getPendingApprovalTaskActionsForOrganization(
    organizationId: string
): Promise<ITaskAction[]> {
    await connectToDatabase();

    const conversations = await Conversation.find({ organizationId: toObjectId(organizationId) })
        .select("_id")
        .lean<{ _id: Types.ObjectId }[]>();

    const conversationIds = conversations.map((conversation) => conversation._id);
    if (conversationIds.length === 0) {
        return [];
    }

    return TaskActionModel.find({
        executionState: "approval_pending",
        conversationId: { $in: conversationIds },
    })
        .sort({ createdAt: -1 })
        .exec();
}

export async function updateTaskActionExecutionState(input: {
    taskActionId: string;
    executionState: ITaskAction["executionState"];
    summary?: string | null;
    error?: string | null;
    parameters?: Record<string, unknown>;
    reason?: string;
    patch?: {
        before: unknown | null;
        after: unknown | null;
    };
}): Promise<ITaskAction | null> {
    await connectToDatabase();

    return TaskActionModel.findByIdAndUpdate(
        input.taskActionId,
        {
            executionState: input.executionState,
            ...(input.summary !== undefined ? { summary: input.summary } : {}),
            ...(input.error !== undefined ? { error: input.error } : {}),
            ...(input.parameters !== undefined ? { parameters: input.parameters } : {}),
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
            ...(input.patch !== undefined ? { patch: input.patch } : {}),
        },
        { new: true }
    ).exec();
}

export async function linkMessageToTask(input: LinkMessageToTaskInput) {
    await connectToDatabase();

    const [message, task] = await Promise.all([
        MessageModel.findById(input.messageId),
        TaskModel.findById(input.taskId),
    ]);

    if (!message) {
        throw new Error("Message not found");
    }

    if (!task) {
        throw new Error("Task not found");
    }

    await MessageModel.updateOne(
        { _id: message._id },
        {
            $addToSet: { linkedTaskIds: task._id },
            $set: {
                semanticType: input.semanticType ?? "task",
                aiStatus: "classified",
                semanticProcessedAt: new Date(),
            },
        }
    );

    await TaskModel.updateOne(
        { _id: task._id },
        {
            $addToSet: { sourceMessageIds: message._id },
            $set: { latestContextMessageId: message._id },
        }
    );

    return {
        taskId: task._id.toString(),
        messageId: message._id.toString(),
        conversationId: input.conversationId,
        linkType: input.linkType,
    };
}

export async function updateMessageSemanticState(messageId: string, patch: Partial<Pick<IMessage, "semanticType" | "semanticConfidence" | "aiStatus" | "aiVersion" | "manualOverride" | "semanticProcessedAt">> & {
    linkedTaskIds?: string[];
    overrideBy?: string | null;
    overrideAt?: Date | null;
}) {
    await connectToDatabase();

    const update: Record<string, unknown> = {};

    if (patch.semanticType !== undefined) update.semanticType = patch.semanticType;
    if (patch.semanticConfidence !== undefined) update.semanticConfidence = patch.semanticConfidence;
    if (patch.aiStatus !== undefined) update.aiStatus = patch.aiStatus;
    if (patch.aiVersion !== undefined) update.aiVersion = patch.aiVersion;
    if (patch.manualOverride !== undefined) update.manualOverride = patch.manualOverride;
    if (patch.semanticProcessedAt !== undefined) update.semanticProcessedAt = patch.semanticProcessedAt;
    if (patch.overrideBy !== undefined) update.overrideBy = patch.overrideBy ? new Types.ObjectId(patch.overrideBy) : null;
    if (patch.overrideAt !== undefined) update.overrideAt = patch.overrideAt;
    if (patch.linkedTaskIds !== undefined) {
        update.linkedTaskIds = patch.linkedTaskIds.map((id) => new Types.ObjectId(id));
    }

    return MessageModel.updateOne({ _id: messageId }, { $set: update });
}