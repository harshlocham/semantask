/**
 * Pure builders for the `approval_pending` TaskAction the worker writes when
 * policy requires a reviewer. Kept out of index.ts so the S2.4 marker and the
 * idempotency key can be pinned by unit tests.
 */

export type ApprovalPendingInput = {
    taskId: string;
    actionType: string;
    triggerMessageId: string;
    parameters?: Record<string, unknown>;
    explicitManagerRequest?: boolean;
    /** Set when a clarification reply resumes a paused run; unique per answer. */
    clarificationResumeId?: string;
};

/**
 * `patch.after` for a new approval row. Carries `explicitManagerRequest` so the
 * approval route and `processTaskExecutionApproved` can tell an approved
 * explicit manager request (which may proceed under suggest_only) from any
 * other approval (which may not).
 */
export function buildApprovalPendingPatchAfter(
    input: ApprovalPendingInput,
    confidence: number,
    policyDecision: unknown
): Record<string, unknown> {
    return {
        actionType: input.actionType,
        parameters: input.parameters,
        confidence,
        needsApproval: true,
        status: "approval_pending",
        policyDecision,
        explicitManagerRequest: input.explicitManagerRequest === true,
    };
}

/**
 * Stable per delivery, so a redelivered event does not create a second row. A
 * clarification resume reuses the original trigger, so it adds its own suffix;
 * otherwise its approval row would collide with the first run's and be skipped.
 */
export function buildApprovalPendingIdempotencyKey(input: ApprovalPendingInput): string {
    const base = `${input.taskId}:${input.actionType}:${input.triggerMessageId}:approval_pending`;
    return input.clarificationResumeId ? `${base}:${input.clarificationResumeId}` : base;
}

/**
 * A reviewer already approved this run (`processTaskExecutionApproved`
 * re-entry). That approval satisfies an `approval_required` outcome, including
 * the `require_approval` mode cap; without this, the re-entry asks for approval
 * again and never runs. It never overrides `blocked`, and suggest_only keeps its
 * own S2.4 rules in suggest-only-execution-gate.ts.
 *
 * Two approvals count:
 * - An approved explicit manager request ("Allow AI tools"). Its approval means
 *   "let the agent run with its granted tools"; the row's parameters are hints,
 *   and every tool call still passes ToolExecutor's grants, mode denial,
 *   prompt-guard and idempotency.
 * - An approved single tool call (`approvedSingleToolCall`, see
 *   approved-tool-call.ts). The run makes exactly that call with the approved
 *   parameters, and ToolExecutor denies anything else (APPROVAL_MISMATCH).
 *
 * Any other approval (for example a worker row for an agent run with tool
 * `none`) stays `approval_required`, as before.
 */
export function isApprovalSatisfiedByReviewer(input: {
    policyOutcome: string;
} & ReviewerApprovalIdentity): boolean {
    return input.policyOutcome === "approval_required" && isReviewerApprovedRun(input);
}

export type ReviewerApprovalIdentity = {
    approvedTaskActionId?: string | null;
    approvedExplicitManagerRequest?: boolean;
    approvedSingleToolCall?: boolean;
};

/**
 * Whether this run is the approved re-entry of a reviewer approval, whatever
 * the policy decided this time. Under auto_execute the policy can return
 * `auto_execute` for an approved re-entry, so the policy outcome alone does
 * not say whether a reviewer approved the run. Used only to describe a run;
 * gating goes through isApprovalSatisfiedByReviewer.
 */
export function isReviewerApprovedRun(input: ReviewerApprovalIdentity): boolean {
    return (input.approvedExplicitManagerRequest === true || input.approvedSingleToolCall === true)
        && typeof input.approvedTaskActionId === "string"
        && input.approvedTaskActionId.length > 0;
}

/**
 * How a run that did not complete is logged. `false_auto_execute` tracks runs
 * the policy let through on its own; a run a reviewer approved is not one, so
 * it gets its own event instead of skewing that signal.
 */
export function describeFailedRun(input: ReviewerApprovalIdentity): {
    event: "execution.approved_run.failed" | "execution.policy.false_auto_execute";
    defaultSummary: string;
    approvedTaskActionId?: string;
} {
    return isReviewerApprovedRun(input)
        ? {
            event: "execution.approved_run.failed",
            defaultSummary: "Task failed after a reviewer approved the run.",
            approvedTaskActionId: input.approvedTaskActionId ?? undefined,
        }
        : { event: "execution.policy.false_auto_execute", defaultSummary: "Task failed after auto_execute policy decision." };
}
