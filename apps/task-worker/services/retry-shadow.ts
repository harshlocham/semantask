import type { ClientSession } from "mongoose";
import TaskModel from "@semantask/db/models/Task";
import type { ExecutionState, TaskLifecycleState } from "@semantask/types";
import { deriveLegacyLifecycleState } from "@semantask/types";
import {
    appendShadowHistory,
    reduceShadowExecutionEvent,
    resolveCurrentShadowState,
    type ShadowExecutionStateHistoryEntry,
} from "./execution-state-shadow.js";
import { isRetryShadowEmitEnabled } from "../config/migration.js";
import { logExecution } from "./execution-logger.js";
import { maybeLogTaskStateDivergence } from "./state-divergence-check.js";

/**
 * The retry scanner promotes legacy `lifecycleState` to `ready` but historically
 * left the shadow FSM at `retry_scheduled`. Always emit `RETRY_DUE` so the FSM
 * moves to `queued` (projects to `ready`, matching the scanner's legacy write).
 */
export { isRetryShadowEmitEnabled };

export interface EmitRetryDueShadowStateInput {
    taskId: string;
    queuedAt: string;
    workerId?: string;
    source?: string;
    /**
     * The retry scanner's transaction. Pass it whenever the caller holds one:
     * the scanner has already written this task inside it, so a write outside
     * it waits on the transaction's lock until MongoDB aborts the transaction.
     */
    session?: ClientSession;
}

/** Applies `RETRY_DUE` to the task shadow FSM. Always on in the authoritative FSM stage. */
export async function emitRetryDueShadowState(input: EmitRetryDueShadowStateInput): Promise<boolean> {
    if (!isRetryShadowEmitEnabled()) {
        return false;
    }

    const task = await TaskModel.findById(input.taskId).session(input.session ?? null);
    if (!task) {
        return false;
    }

    const current: ExecutionState = resolveCurrentShadowState(task.executionState);
    const result = reduceShadowExecutionEvent({
        current,
        event: { type: "RETRY_DUE", queuedAt: input.queuedAt },
        workerId: input.workerId ?? null,
    });

    const history: ShadowExecutionStateHistoryEntry[] = appendShadowHistory(
        (Array.isArray(task.stateHistory) ? task.stateHistory : []) as unknown as ShadowExecutionStateHistoryEntry[],
        result.historyEntry,
    );

    logExecution(result.ok ? "info" : "warn", {
        event: result.ok
            ? "execution.fsm_shadow.transition"
            : "execution.fsm_shadow.invalid_transition",
        workerId: input.workerId,
        taskId: input.taskId,
        transitionEvent: "RETRY_DUE",
        from: result.from.kind,
        to: result.to.kind,
        source: input.source ?? "retry_shadow",
        ...(result.ok ? {} : { error: result.error.message }),
    });

    if (!result.ok) {
        return false;
    }

    const projectedLifecycle: TaskLifecycleState = deriveLegacyLifecycleState(result.to);

    task.executionState = result.to as unknown as typeof task.executionState;
    task.stateHistory = history as unknown as typeof task.stateHistory;
    task.lifecycleState = projectedLifecycle;

    try {
        await task.save(input.session ? { session: input.session } : undefined);
    } catch (error) {
        // Inside a transaction the failed write has already aborted it, so
        // surface the error rather than let the caller try to commit.
        if (input.session) {
            throw error;
        }
        logExecution("warn", {
            event: "execution.fsm_shadow.persist_failed",
            workerId: input.workerId,
            taskId: input.taskId,
            source: input.source ?? "retry_shadow",
            error: error instanceof Error ? error.message : String(error),
        });
        return false;
    }

    maybeLogTaskStateDivergence({
        taskId: input.taskId,
        lifecycleState: task.lifecycleState,
        executionState: task.executionState,
        workerId: input.workerId,
        source: input.source ?? "retry_shadow",
    });

    return true;
}
