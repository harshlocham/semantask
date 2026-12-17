import assert from "node:assert/strict";
import { test } from "node:test";
import {
    isApprovedReentryUnderSuggestOnly,
    resolveSuggestOnlyPolicyOverride,
    shouldSkipSuggestOnlyIngressFailClosed,
} from "../services/suggest-only-execution-gate.js";

test("leaked suggest_only events do not skip fail-closed", () => {
    assert.equal(shouldSkipSuggestOnlyIngressFailClosed({}), false);
    assert.equal(
        shouldSkipSuggestOnlyIngressFailClosed({
            explicitManagerRequest: false,
            needsApproval: false,
            humanApprovedExecution: false,
        }),
        false
    );
});

test("needsApproval alone does not skip ingress fail-closed", () => {
    assert.equal(
        shouldSkipSuggestOnlyIngressFailClosed({ needsApproval: true }),
        false
    );
});

test("explicit manager request skips ingress fail-closed", () => {
    assert.equal(
        shouldSkipSuggestOnlyIngressFailClosed({ explicitManagerRequest: true }),
        true
    );
});

test("approved re-entry does not skip ingress fail-closed (tools are denied under suggest_only)", () => {
    assert.equal(
        shouldSkipSuggestOnlyIngressFailClosed({ humanApprovedExecution: true }),
        false
    );
    assert.equal(
        shouldSkipSuggestOnlyIngressFailClosed({ explicitManagerRequest: true, humanApprovedExecution: true }),
        false
    );
});

test("approved re-entry is reported as an approved block, not a leak", () => {
    assert.equal(isApprovedReentryUnderSuggestOnly({ explicitManagerRequest: true, humanApprovedExecution: true }), true);
    assert.equal(isApprovedReentryUnderSuggestOnly({ explicitManagerRequest: true }), false);
    assert.equal(isApprovedReentryUnderSuggestOnly({ needsApproval: true }), false);
});

test("suggest_only + explicit → force approval_required (pending)", () => {
    const result = resolveSuggestOnlyPolicyOverride({
        policyOutcome: "blocked",
        modeDeniedBySuggestOnly: true,
        explicitManagerRequest: true,
        needsApproval: true,
        humanApprovedExecution: false,
    });
    assert.equal(result.forceApprovalForExplicit, true);
    assert.deepEqual(Object.keys(result), ["forceApprovalForExplicit"]);
});

test("suggest_only + needsApproval without explicit does not force approval", () => {
    const result = resolveSuggestOnlyPolicyOverride({
        policyOutcome: "blocked",
        modeDeniedBySuggestOnly: true,
        explicitManagerRequest: false,
        needsApproval: true,
        humanApprovedExecution: false,
    });
    assert.equal(result.forceApprovalForExplicit, false);
    assert.deepEqual(Object.keys(result), ["forceApprovalForExplicit"]);
});

test("suggest_only + humanApproved without explicit does not bypass", () => {
    const result = resolveSuggestOnlyPolicyOverride({
        policyOutcome: "blocked",
        modeDeniedBySuggestOnly: true,
        explicitManagerRequest: false,
        needsApproval: false,
        humanApprovedExecution: true,
    });
    assert.equal(result.forceApprovalForExplicit, false);
    assert.deepEqual(Object.keys(result), ["forceApprovalForExplicit"]);
});

test("suggest_only + explicit + humanApproved has no mode-denial bypass", () => {
    const result = resolveSuggestOnlyPolicyOverride({
        policyOutcome: "blocked",
        modeDeniedBySuggestOnly: true,
        explicitManagerRequest: true,
        needsApproval: false,
        humanApprovedExecution: true,
    });
    assert.deepEqual(result, { forceApprovalForExplicit: false });
});

test("non-suggest_only blocks do not force approval or bypass", () => {
    const result = resolveSuggestOnlyPolicyOverride({
        policyOutcome: "blocked",
        modeDeniedBySuggestOnly: false,
        explicitManagerRequest: true,
        humanApprovedExecution: true,
    });
    assert.equal(result.forceApprovalForExplicit, false);
    assert.deepEqual(Object.keys(result), ["forceApprovalForExplicit"]);
});
