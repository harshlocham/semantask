import type { PendingResolution } from "../entity-resolution.service.js";
import type { AgentContext } from "./context.js";
import type { ActionExecutionResult, StoredClarification, TaskDocumentLike } from "./types.js";

function nonEmptyString(value: unknown): string | null {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function parsePendingResolution(candidate: unknown): PendingResolution | null {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        return null;
    }

    const pending = candidate as Partial<PendingResolution>;
    if (pending.toolName !== "send_email") {
        return null;
    }

    if (!pending.parametersSnapshot || typeof pending.parametersSnapshot !== "object" || Array.isArray(pending.parametersSnapshot)) {
        return null;
    }

    if (!Array.isArray(pending.ambiguities) || pending.ambiguities.length === 0) {
        return null;
    }

    return pending as PendingResolution;
}

/**
 * Copy the stored fields into a plain object. `task.clarification` may be a
 * Mongoose subdocument, which must not be spread.
 */
function toPlainClarification(stored: StoredClarification): StoredClarification {
    return {
        question: stored.question,
        reply: stored.reply ?? null,
        stepId: stored.stepId ?? null,
        pendingResolution: stored.pendingResolution ?? null,
        askedAt: stored.askedAt ?? null,
        answeredAt: stored.answeredAt ?? null,
        answeredBy: stored.answeredBy ?? null,
        resumedAt: stored.resumedAt ?? null,
    };
}

/**
 * Owns the clarification lifecycle: pausing a task while awaiting user input,
 * reading the stored question/reply/pending resolution off a task, extracting a
 * clarification request from a tool result, and resuming a paused task.
 *
 * The question lives in `task.clarification.question` (mirrored into
 * `pausedReason` for display). The answer lives only in
 * `task.clarification.reply`.
 */
export class ClarificationHandler {
    constructor(private readonly ctx: AgentContext) {}

    /** Fresh clarification state for a new question. Discards any earlier reply. */
    buildPendingClarification(question: string, stepId?: string | null, pendingResolution?: unknown): StoredClarification {
        return {
            question,
            reply: null,
            stepId: stepId ?? null,
            pendingResolution: parsePendingResolution(pendingResolution),
            askedAt: new Date(),
            answeredAt: null,
            answeredBy: null,
            resumedAt: null,
        };
    }

    async pauseForClarification(task: TaskDocumentLike, clarificationQuestion: string, stepId?: string, clarificationContext?: unknown) {
        await this.ctx.updateTask(task, {
            status: "waiting_for_input",
            lifecycleState: "paused",
            pausedReason: clarificationQuestion,
            blockedReason: stepId ? `Awaiting clarification for ${stepId}` : "Awaiting clarification",
            clarification: this.buildPendingClarification(clarificationQuestion, stepId, clarificationContext),
            result: {
                success: false,
                confidence: 0,
                evidence: {
                    needsClarification: true,
                    clarificationQuestion,
                    stepId: stepId ?? null,
                    pendingResolution: clarificationContext ?? null,
                },
                error: clarificationQuestion,
            },
        });
    }

    /** The stored answer to the latest question, or null when unanswered. */
    getReply(task: TaskDocumentLike): string | null {
        return nonEmptyString(task.clarification?.reply);
    }

    getQuestion(task: TaskDocumentLike): string | null {
        return nonEmptyString(task.clarification?.question);
    }

    /** Plan step that asked the answered question, if any. */
    getAnsweredStepId(task: TaskDocumentLike): string | null {
        if (!this.getReply(task)) {
            return null;
        }
        return nonEmptyString(task.clarification?.stepId);
    }

    /** True when a reply was stored but the paused task has not been resumed with it yet. */
    hasUnresumedReply(task: TaskDocumentLike): boolean {
        return Boolean(this.getReply(task)) && !task.clarification?.resumedAt;
    }

    getPendingResolution(task: TaskDocumentLike): PendingResolution | null {
        // Prefer the copy on `clarification`: policy and approval round trips
        // overwrite `task.result` before the resumed run starts.
        const stored = parsePendingResolution(task.clarification?.pendingResolution);
        if (stored) {
            return stored;
        }

        const evidence = task.result?.evidence;
        if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
            return null;
        }

        return parsePendingResolution((evidence as Record<string, unknown>).pendingResolution);
    }

    getClarificationPayload(result: ActionExecutionResult): { question: string; pendingResolution: PendingResolution | null } | null {
        if (!result.evidence || typeof result.evidence !== "object" || Array.isArray(result.evidence)) {
            return null;
        }

        const evidence = result.evidence as Record<string, unknown>;
        const needsClarification = evidence.needsClarification === true;
        if (!needsClarification) {
            return null;
        }

        const question = typeof evidence.clarificationQuestion === "string"
            ? evidence.clarificationQuestion
            : "Please clarify the recipient.";

        const pendingResolution = evidence.pendingResolution && typeof evidence.pendingResolution === "object" && !Array.isArray(evidence.pendingResolution)
            ? evidence.pendingResolution as PendingResolution
            : null;

        return {
            question,
            pendingResolution,
        };
    }

    /**
     * Marks a paused task ready to resume. When `userReply` is given it is
     * stored as the answer; otherwise the reply already stored on the task is
     * used. The caller re-runs the loop.
     */
    async resume(task: TaskDocumentLike, userReply?: string | null) {
        const reply = nonEmptyString(userReply) ?? this.getReply(task);
        const now = new Date();
        const existing = task.clarification ? toPlainClarification(task.clarification) : null;
        const question = existing?.question ?? nonEmptyString(task.pausedReason) ?? "Clarification requested.";

        await this.ctx.updateTask(task, {
            status: "executing",
            lifecycleState: "ready",
            pausedReason: null,
            blockedReason: null,
            clarification: {
                ...(existing ?? this.buildPendingClarification(question)),
                reply,
                answeredAt: existing?.reply && existing.reply === reply && existing.answeredAt
                    ? existing.answeredAt
                    : now,
                resumedAt: now,
            },
        });
    }
}
