/**
 * S2.4 suggest_only exceptions for explicit manager request / human-approved re-entry.
 * Pure helpers so unit tests can cover the gate without booting the full worker.
 */

export type SuggestOnlyExecutionPayloadFlags = {
    humanApprovedExecution?: boolean;
    explicitManagerRequest?: boolean;
    needsApproval?: boolean;
};

/**
 * Skip the leaked-ingress fail-closed path only for a not-yet-approved explicit
 * manager request, so it can reach the approval step. Never for generic
 * needsApproval / silent accept leaks.
 *
 * An approved re-entry (`humanApprovedExecution`) does not skip: under
 * suggest_only, ToolExecutor denies every tool, so the run is stopped at
 * ingress instead of starting an agent loop that cannot act (ADR-005).
 */
export function shouldSkipSuggestOnlyIngressFailClosed(
    payload: SuggestOnlyExecutionPayloadFlags
): boolean {
    return payload.explicitManagerRequest === true
        && payload.humanApprovedExecution !== true;
}

/** Ingress block under suggest_only for a run a reviewer already approved (not a leak). */
export function isApprovedReentryUnderSuggestOnly(
    payload: SuggestOnlyExecutionPayloadFlags
): boolean {
    return payload.humanApprovedExecution === true;
}

export type SuggestOnlyPolicyOverrideInput = {
    policyOutcome: string;
    modeDeniedBySuggestOnly: boolean;
    explicitManagerRequest?: boolean;
    needsApproval?: boolean;
    humanApprovedExecution?: boolean;
};

/**
 * Under suggest_only mode denial, an explicit manager request that has not been
 * approved yet goes to approval_required instead of a hard block. Nothing
 * bypasses the mode denial: an approved re-entry is stopped at ingress.
 */
export function resolveSuggestOnlyPolicyOverride(input: SuggestOnlyPolicyOverrideInput): {
    forceApprovalForExplicit: boolean;
} {
    const forceApprovalForExplicit = input.policyOutcome === "blocked"
        && input.modeDeniedBySuggestOnly
        && input.explicitManagerRequest === true
        && input.humanApprovedExecution !== true;

    return { forceApprovalForExplicit };
}

/**
 * Flags for the run a reviewer's approval re-enters with, from the approved
 * row's `patch.after`. `humanApprovedExecution` marks an approved explicit
 * request; under suggest_only it is stopped at ingress, elsewhere it skips the
 * forced approval it already went through.
 */
export function resolveApprovedReentryFlags(approvalPatchAfter: Record<string, unknown>): {
    explicitManagerRequest: boolean;
    humanApprovedExecution: boolean;
} {
    const explicitManagerRequest = approvalPatchAfter.explicitManagerRequest === true;
    return {
        explicitManagerRequest,
        humanApprovedExecution: explicitManagerRequest,
    };
}
