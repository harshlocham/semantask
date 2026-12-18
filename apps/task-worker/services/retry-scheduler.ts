import mongoose from "mongoose";
import TaskModel, { type ITask } from "@semantask/db/models/Task";
import OutboxEventModel from "@semantask/db/models/OutboxEvent";
import * as dbModule from "@semantask/db";
import { enqueueOutboxEvent } from "@semantask/services/outbox.service";
import type { TaskExecutionActionType } from "@semantask/types";
import * as taskRepo from "@semantask/services/repositories/task.repo";
import { isMongoTransactionUnsupported } from "@semantask/services/mongo-transaction";
import { emitRetryDueShadowState } from "./retry-shadow.js";
import {
    getWorkerRuntimeConfig,
    RETRY_SCAN_INTERVAL_MS_FALLBACK,
} from "../config/worker.js";

const connectToDatabase =
    (dbModule as unknown as { connectToDatabase?: () => Promise<unknown> }).connectToDatabase
    || ((dbModule as unknown as { default?: { connectToDatabase?: () => Promise<unknown> } }).default?.connectToDatabase)
    || (async () => undefined);

export const RETRY_SCAN_INTERVAL_MS = RETRY_SCAN_INTERVAL_MS_FALLBACK;

export function getRetryBatchSize(): number {
    return getWorkerRuntimeConfig().retryBatchSize;
}

function buildRetryPayload(task: ITask): Record<string, unknown> {
    const taskId = task._id.toString();
    const conversationId = task.conversationId.toString();
    const triggerMessageId = task.sourceMessageIds?.[0]?.toString() ?? taskId;

    return {
        taskId,
        conversationId,
        triggerMessageId,
        requestedByType: "system",
        requestedById: null,
        actionType: "none" as TaskExecutionActionType,
        parameters: {},
        confidence: typeof task.confidence === "number" ? task.confidence : 0.8,
        needsApproval: false,
        isRetry: true,
        retryCount: task.retryCount ?? 0,
    };
}

function retryDedupeKey(task: ITask): string {
    return `task.execution.requested:${task._id.toString()}:retry:${task.retryCount ?? 0}`;
}

async function enqueueRetryOutboxEvent(task: ITask, session?: mongoose.ClientSession): Promise<void> {
    await enqueueOutboxEvent({
        topic: "task.execution.requested",
        dedupeKey: retryDedupeKey(task),
        payload: buildRetryPayload(task),
        session,
    });
}

const RETRY_CANDIDATE_FILTER = (now: Date) => ({
    lifecycleState: "retry_scheduled" as const,
    nextRetryAt: { $lte: now },
    $or: [
        { leaseOwner: null },
        { leaseExpiresAt: { $lt: now } },
    ],
});

async function claimRetryCandidate(now: Date, session?: mongoose.ClientSession): Promise<ITask | null> {
    return TaskModel.findOneAndUpdate(
        RETRY_CANDIDATE_FILTER(now),
        {
            $set: {
                lifecycleState: "ready",
                lastRetryAt: now,
            },
        },
        {
            sort: { nextRetryAt: 1 },
            new: true,
            session,
        },
    ).exec();
}

async function revertRetryClaim(
    taskId: mongoose.Types.ObjectId,
    session?: mongoose.ClientSession,
): Promise<void> {
    await TaskModel.findOneAndUpdate(
        { _id: taskId, lifecycleState: "ready" },
        { $set: { lifecycleState: "retry_scheduled" } },
        { session },
    ).exec();
}

/**
 * Writes the retry's outbox event and moves the task's FSM to `queued`. Inside
 * the scanner's transaction every write must pass `session`: the claim already
 * holds this task's document lock, so a write outside the transaction waits on
 * it until MongoDB aborts the transaction and the outbox event is lost.
 */
async function enqueueRetryForCandidate(
    candidate: ITask,
    workerId: string,
    now: Date,
    session?: mongoose.ClientSession,
): Promise<void> {
    await enqueueRetryOutboxEvent(candidate, session);

    await emitRetryDueShadowState({
        taskId: candidate._id.toString(),
        queuedAt: now.toISOString(),
        workerId,
        source: "runRetryScannerOnce",
        session,
    });
}

/**
 * Audit row for an enqueued retry, written after the enqueue commits. It stays
 * out of the transaction because a duplicate key aborts a transaction, and rows
 * left behind by aborted scans would otherwise block that retry for good. The
 * retry is already enqueued, so a failure here is logged, not thrown.
 */
async function recordRetryEnqueued(candidate: ITask, workerId: string): Promise<void> {
    const retryCount = candidate.retryCount ?? 0;

    await taskRepo.createTaskAction({
        taskId: candidate._id.toString(),
        conversationId: candidate.conversationId.toString(),
        actorType: "system",
        actorId: null,
        actionType: "none",
        toolName: null,
        messageId: candidate.sourceMessageIds?.[0]?.toString() ?? null,
        parameters: { retryCount },
        executionState: "queued",
        summary: `Autonomous retry #${retryCount} enqueued.`,
        error: null,
        patch: { before: null, after: { retryCount, lastRetryReason: candidate.lastRetryReason } },
        reason: candidate.lastRetryReason ?? "Scheduled retry",
        idempotencyKey: `task.execution.requested:${candidate._id.toString()}:retry:${retryCount}:action`,
    }).catch((error: unknown) => {
        const maybeMongo = error as { code?: number };
        if (maybeMongo?.code !== 11000) {
            console.error("task-worker retry.audit_failed", {
                workerId,
                taskId: candidate._id.toString(),
                retryCount,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    });

    console.info("task-worker retry.enqueued", {
        workerId,
        taskId: candidate._id.toString(),
        retryCount,
        runId: candidate.executionRunId ?? null,
    });
}

async function promoteAndEnqueueRetry(
    workerId: string,
    now: Date,
    session?: mongoose.ClientSession,
): Promise<ITask | null> {
    const candidate = await claimRetryCandidate(now, session);
    if (!candidate) {
        return null;
    }

    try {
        await enqueueRetryForCandidate(candidate, workerId, now, session);
    } catch (error) {
        // Without a transaction, the lifecycle claim above is already committed.
        // Restore retry_scheduled so a failed enqueue can be picked up again.
        if (!session) {
            try {
                await revertRetryClaim(candidate._id);
            } catch (revertError) {
                console.error("task-worker retry.revert_claim_failed", {
                    workerId,
                    taskId: candidate._id.toString(),
                    error: revertError instanceof Error ? revertError.message : String(revertError),
                });
            }
        }

        throw error;
    }

    return candidate;
}

export async function runRetryScannerOnce(workerId: string): Promise<number> {
    await connectToDatabase();

    const now = new Date();
    const batchSize = getRetryBatchSize();
    const session = await mongoose.startSession();

    try {
        let totalEnqueued = 0;

        for (let i = 0; i < batchSize; i += 1) {
            // withTransaction may run the callback more than once; only the
            // attempt that commits decides what was enqueued.
            let enqueued = null as ITask | null;

            try {
                await session.withTransaction(async () => {
                    enqueued = await promoteAndEnqueueRetry(workerId, now, session);
                });
            } catch (error) {
                if (!isMongoTransactionUnsupported(error)) {
                    throw error;
                }

                enqueued = await promoteAndEnqueueRetry(workerId, now);
            }

            if (!enqueued) {
                break;
            }

            await recordRetryEnqueued(enqueued, workerId);
            totalEnqueued += 1;
        }

        if (totalEnqueued > 0) {
            console.info("task-worker retry.batch_promoted", {
                workerId,
                promoted: totalEnqueued,
                batchSize,
            });
        }

        return totalEnqueued;
    } finally {
        await session.endSession();
    }
}

/**
 * How long after its due time a stranded retry is still re-run. Older ones are
 * only logged: a late agent run could send an email or open an issue long
 * after anyone expects it, so a manager re-requests those instead.
 */
export const STRANDED_RETRY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * A retry the scanner promoted but whose outbox event was lost. Before the
 * scanner wrote the FSM inside its transaction, that write deadlocked the
 * transaction until MongoDB aborted it: the claim and the outbox event rolled
 * back, then the FSM write landed and left the task `ready`/`queued` with no
 * event, where the scanner (which looks for `retry_scheduled`) never sees it.
 *
 * `lastRetryAt < nextRetryAt` is what tells it apart. Scheduling a retry sets
 * `lastRetryAt` to now and `nextRetryAt` to now plus a positive backoff, and a
 * real claim sets `lastRetryAt` to the scan time, at or after `nextRetryAt`.
 * Only the rolled-back claim leaves it behind. Tasks that never retried have
 * no `nextRetryAt`.
 */
const STRANDED_RETRY_FILTER = (now: Date) => ({
    lifecycleState: "ready" as const,
    "executionState.kind": "queued",
    nextRetryAt: { $ne: null, $lte: now },
    cancelRequestedAt: null,
    $expr: { $lt: ["$lastRetryAt", "$nextRetryAt"] },
    $or: [
        { leaseOwner: null },
        { leaseExpiresAt: { $lt: now } },
    ],
});

export type StrandedRetryScanResult = {
    recovered: number;
    stale: number;
};

/**
 * Claims one recent stranded retry by stamping `lastRetryAt` (so it stops
 * matching) and writes the outbox event the lost scan should have written.
 * `recovered` carries the task as it was before the stamp; `skipped` means
 * its event turned out to exist already.
 */
type StrandedRetryClaim =
    | { kind: "none" }
    | { kind: "skipped" }
    | { kind: "recovered"; task: ITask };

async function recoverStrandedRetry(
    workerId: string,
    now: Date,
    session?: mongoose.ClientSession,
): Promise<StrandedRetryClaim> {
    const recentCutoff = new Date(now.getTime() - STRANDED_RETRY_MAX_AGE_MS);
    const filter = STRANDED_RETRY_FILTER(now);
    const stranded = await TaskModel.findOneAndUpdate(
        { ...filter, nextRetryAt: { ...filter.nextRetryAt, $gte: recentCutoff } },
        { $set: { lastRetryAt: now } },
        { sort: { nextRetryAt: 1 }, new: false, session },
    ).exec();
    if (!stranded) {
        return { kind: "none" };
    }

    const dedupeKey = retryDedupeKey(stranded);
    const existing = await OutboxEventModel.exists({ dedupeKey }).session(session ?? null);
    if (existing) {
        // Not stranded after all. Keep the stamp so it is not checked again.
        console.info("task-worker retry.stranded_already_enqueued", {
            workerId,
            taskId: stranded._id.toString(),
            retryCount: stranded.retryCount ?? 0,
        });
        return { kind: "skipped" };
    }

    try {
        await enqueueRetryOutboxEvent(stranded, session);
    } catch (error) {
        // Without a transaction the stamp is already committed: put back the
        // old value so the next scan tries again.
        if (!session) {
            await TaskModel.updateOne(
                { _id: stranded._id, lastRetryAt: now },
                { $set: { lastRetryAt: stranded.lastRetryAt ?? null } },
            ).exec().catch((revertError: unknown) => {
                console.error("task-worker retry.stranded_revert_failed", {
                    workerId,
                    taskId: stranded._id.toString(),
                    error: revertError instanceof Error ? revertError.message : String(revertError),
                });
            });
        }
        throw error;
    }

    return { kind: "recovered", task: stranded };
}

/** Stranded retries already logged as too old by this process, to log each once. */
const loggedStaleStrandedRetries = new Set<string>();

/**
 * Finds retries stranded by the lost-event bug. Re-enqueues those due within
 * STRANDED_RETRY_MAX_AGE_MS; the re-enqueued event is the one the scanner
 * would have written, so the worker runs it through the usual suggest_only
 * gate, policy, lease and tool idempotency. Older ones are logged once per
 * process and left for a manager to re-request.
 */
export async function recoverStrandedRetriesOnce(workerId: string): Promise<StrandedRetryScanResult> {
    await connectToDatabase();

    const now = new Date();
    const batchSize = getRetryBatchSize();
    const session = await mongoose.startSession();
    let recovered = 0;

    try {
        for (let i = 0; i < batchSize; i += 1) {
            let claim: StrandedRetryClaim = { kind: "none" };

            try {
                await session.withTransaction(async () => {
                    claim = await recoverStrandedRetry(workerId, now, session);
                });
            } catch (error) {
                if (!isMongoTransactionUnsupported(error)) {
                    throw error;
                }

                claim = await recoverStrandedRetry(workerId, now);
            }

            if (claim.kind === "none") {
                break;
            }
            if (claim.kind === "skipped") {
                continue;
            }
            const { task } = claim;

            const overdueMs = now.getTime() - (task.nextRetryAt?.getTime() ?? now.getTime());
            console.warn("task-worker retry.stranded_recovered", {
                workerId,
                taskId: task._id.toString(),
                retryCount: task.retryCount ?? 0,
                overdueMs,
            });
            await recordRetryEnqueued(task, workerId);
            recovered += 1;
        }
    } finally {
        await session.endSession();
    }

    const recentCutoff = new Date(now.getTime() - STRANDED_RETRY_MAX_AGE_MS);
    const staleTasks = await TaskModel.find({
        ...STRANDED_RETRY_FILTER(now),
        nextRetryAt: { $ne: null, $lt: recentCutoff },
    })
        .select({ _id: 1, conversationId: 1, retryCount: 1, nextRetryAt: 1 })
        .sort({ nextRetryAt: 1 })
        .limit(100)
        .lean()
        .exec();

    for (const stale of staleTasks) {
        const taskId = stale._id.toString();
        if (loggedStaleStrandedRetries.has(taskId)) {
            continue;
        }
        loggedStaleStrandedRetries.add(taskId);
        console.warn("task-worker retry.stranded_too_old", {
            workerId,
            taskId,
            conversationId: stale.conversationId?.toString() ?? null,
            retryCount: stale.retryCount ?? 0,
            nextRetryAt: stale.nextRetryAt?.toISOString() ?? null,
            action: "not re-run; request execution again to run it",
        });
    }

    return { recovered, stale: staleTasks.length };
}

export function startRetryScheduler(workerId: string): () => void {
    let stopped = false;

    const tick = async () => {
        if (stopped) {
            return;
        }

        try {
            await runRetryScannerOnce(workerId);
        } catch (error) {
            console.error("task-worker retry.scanner_failed", {
                workerId,
                error: error instanceof Error ? error.message : String(error),
            });
        }

        try {
            await recoverStrandedRetriesOnce(workerId);
        } catch (error) {
            console.error("task-worker retry.stranded_scan_failed", {
                workerId,
                error: error instanceof Error ? error.message : String(error),
            });
        }

        if (!stopped) {
            setTimeout(tick, getWorkerRuntimeConfig().retryScanIntervalMs);
        }
    };

    void tick();

    return () => {
        stopped = true;
    };
}
