import assert from "node:assert/strict";
import { test } from "node:test";
import {
    buildApprovalPendingIdempotencyKey,
    buildApprovalPendingPatchAfter,
    describeFailedRun,
    isApprovalSatisfiedByReviewer,
} from "../services/approval-pending-action.js";
import {
    isApprovedReentryUnderSuggestOnly,
    resolveApprovedReentryFlags,
    resolveSuggestOnlyPolicyOverride,
    shouldSkipSuggestOnlyIngressFailClosed,
} from "../services/suggest-only-execution-gate.js";

const base = {
    taskId: "task-1",
    actionType: "none",
    triggerMessageId: "msg-1",
    parameters: { titleHint: "Email launch notes" },
};

test("approval row records an explicit manager request", () => {
    const patchAfter = buildApprovalPendingPatchAfter(
        { ...base, explicitManagerRequest: true },
        1,
        { outcome: "blocked" }
    );
    assert.equal(patchAfter.explicitManagerRequest, true);
    assert.equal(patchAfter.status, "approval_pending");
    assert.deepEqual(patchAfter.policyDecision, { outcome: "blocked" });
});

test("a worker-written approval row never counts as a request generation", () => {
    // requestTaskExecution derives its key from rows carrying
    // explicitRequestFlowVersion. A clarification resume's approval row can
    // settle while a request is in flight, so it must not carry the marker.
    const patchAfter = buildApprovalPendingPatchAfter(
        { ...base, explicitManagerRequest: true, clarificationResumeId: "r1" },
        1,
        null
    );
    assert.equal(patchAfter.explicitManagerRequest, true);
    assert.equal("explicitRequestFlowVersion" in patchAfter, false);
});

test("approval row for any other request is not marked explicit", () => {
    assert.equal(buildApprovalPendingPatchAfter(base, 0.9, null).explicitManagerRequest, false);
    assert.equal(
        buildApprovalPendingPatchAfter({ ...base, explicitManagerRequest: false }, 0.9, null).explicitManagerRequest,
        false
    );
});

test("approving an explicit request's row marks the re-entry approved, which suggest_only stops at ingress", () => {
    const patchAfter = buildApprovalPendingPatchAfter({ ...base, explicitManagerRequest: true }, 1, null);
    const flags = resolveApprovedReentryFlags(patchAfter);
    assert.deepEqual(flags, { explicitManagerRequest: true, humanApprovedExecution: true });

    // Under suggest_only: no ingress skip and no mode-denial bypass.
    assert.equal(shouldSkipSuggestOnlyIngressFailClosed(flags), false);
    assert.equal(isApprovedReentryUnderSuggestOnly(flags), true);
    const override = resolveSuggestOnlyPolicyOverride({
        policyOutcome: "blocked",
        modeDeniedBySuggestOnly: true,
        needsApproval: false,
        ...flags,
    });
    assert.deepEqual(override, { forceApprovalForExplicit: false });
});

test("approving a non-explicit row is never treated as an approved explicit re-entry", () => {
    const patchAfter = buildApprovalPendingPatchAfter({ ...base, explicitManagerRequest: false }, 1, null);
    const flags = resolveApprovedReentryFlags(patchAfter);
    assert.deepEqual(flags, { explicitManagerRequest: false, humanApprovedExecution: false });

    assert.equal(shouldSkipSuggestOnlyIngressFailClosed(flags), false);
    assert.equal(isApprovedReentryUnderSuggestOnly(flags), false);
});

test("re-entry flags ignore anything but a literal true marker", () => {
    for (const value of [undefined, "true", 1, null, false]) {
        assert.deepEqual(resolveApprovedReentryFlags({ explicitManagerRequest: value }), {
            explicitManagerRequest: false,
            humanApprovedExecution: false,
        });
    }
});

test("approval key is stable per delivery and unique per clarification resume", () => {
    assert.equal(buildApprovalPendingIdempotencyKey(base), "task-1:none:msg-1:approval_pending");
    assert.equal(
        buildApprovalPendingIdempotencyKey({ ...base, clarificationResumeId: "r1" }),
        "task-1:none:msg-1:approval_pending:r1"
    );
});

test("a reviewer's approval satisfies approval_required only", () => {
    const approved = { approvedTaskActionId: "action-1", approvedExplicitManagerRequest: true };
    assert.equal(isApprovalSatisfiedByReviewer({ policyOutcome: "approval_required", ...approved }), true);
    assert.equal(isApprovalSatisfiedByReviewer({ policyOutcome: "blocked", ...approved }), false);
    assert.equal(isApprovalSatisfiedByReviewer({ policyOutcome: "auto_execute", ...approved }), false);
});

test("an approval that is neither an explicit request nor a single call does not satisfy approval_required", () => {
    // For example a worker approval row for an agent run (tool none): it must
    // not unlock an open-ended run.
    assert.equal(
        isApprovalSatisfiedByReviewer({ policyOutcome: "approval_required", approvedTaskActionId: "action-1" }),
        false
    );
    assert.equal(
        isApprovalSatisfiedByReviewer({
            policyOutcome: "approval_required",
            approvedTaskActionId: "action-1",
            approvedExplicitManagerRequest: false,
        }),
        false
    );
});

test("an approved single tool call satisfies approval_required, but never blocked", () => {
    // The run is pinned to that call, and ToolExecutor denies anything else.
    const single = { approvedTaskActionId: "action-1", approvedSingleToolCall: true };
    assert.equal(isApprovalSatisfiedByReviewer({ policyOutcome: "approval_required", ...single }), true);
    assert.equal(isApprovalSatisfiedByReviewer({ policyOutcome: "blocked", ...single }), false);
    assert.equal(
        isApprovalSatisfiedByReviewer({ policyOutcome: "approval_required", approvedTaskActionId: "", approvedSingleToolCall: true }),
        false
    );
});

test("without a recorded approval, approval_required still requires one", () => {
    const explicit = { approvedExplicitManagerRequest: true };
    assert.equal(isApprovalSatisfiedByReviewer({ policyOutcome: "approval_required", ...explicit }), false);
    assert.equal(isApprovalSatisfiedByReviewer({ policyOutcome: "approval_required", approvedTaskActionId: "", ...explicit }), false);
    assert.equal(isApprovalSatisfiedByReviewer({ policyOutcome: "approval_required", approvedTaskActionId: null, ...explicit }), false);
});

test("describeFailedRun: a reviewer-approved run that fails is not logged as a false auto_execute", () => {
    const approvedRun = describeFailedRun({ approvedTaskActionId: "row-1", approvedExplicitManagerRequest: true });
    assert.equal(approvedRun.event, "execution.approved_run.failed");
    assert.match(approvedRun.defaultSummary, /reviewer approved/);
    assert.equal(approvedRun.approvedTaskActionId, "row-1");

    const approvedCall = describeFailedRun({ approvedTaskActionId: "row-2", approvedSingleToolCall: true });
    assert.equal(approvedCall.event, "execution.approved_run.failed");
    assert.equal(approvedCall.approvedTaskActionId, "row-2");

    const policyRun = describeFailedRun({});
    assert.equal(policyRun.event, "execution.policy.false_auto_execute");
    assert.equal(policyRun.approvedTaskActionId, undefined);
});

test("describeFailedRun: an approved re-entry that policy passed as auto_execute is still a reviewer-approved run", () => {
    const identity = { approvedTaskActionId: "row-1", approvedExplicitManagerRequest: true };
    // Under auto_execute the policy can return auto_execute for the approved
    // re-entry, so the gate reports no reviewer approval...
    assert.equal(isApprovalSatisfiedByReviewer({ policyOutcome: "auto_execute", ...identity }), false);
    // ...but a failure must still be logged as a reviewer-approved run.
    assert.equal(describeFailedRun(identity).event, "execution.approved_run.failed");
});

test("describeFailedRun: an approval marker without its row id is not a reviewer-approved run", () => {
    assert.equal(describeFailedRun({ approvedExplicitManagerRequest: true }).event, "execution.policy.false_auto_execute");
    assert.equal(describeFailedRun({ approvedTaskActionId: "", approvedSingleToolCall: true }).event, "execution.policy.false_auto_execute");
    assert.equal(describeFailedRun({ approvedTaskActionId: "row-1" }).event, "execution.policy.false_auto_execute");
});
