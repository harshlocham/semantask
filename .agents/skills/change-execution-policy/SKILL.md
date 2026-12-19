---
name: change-execution-policy
description: >-
  Safely change Semantask execution policy, execution modes (suggest_only /
  require_approval / auto_execute), confidence thresholds, org overlays,
  prompt-guard, or suggest_only ingress gates. Use when editing when tools may
  run. Do not use for adding tools, rewriting the agent loop, or suggestion,
  notification, and UI work that does not change execution mode (AGENTS.md §3).
---

# Change Execution Policy

> Canonical repository invariants, package boundaries, and test commands live in
> [`AGENTS.md`](../../../AGENTS.md). This skill adds the task-scoped procedure and
> does not restate them.

## Purpose

Modify **when** autonomous tool execution is allowed, blocked, or sent to
approval — without breaking ADR-005 suggest-first invariants or leaking tool
side effects under `suggest_only`.

## When to use

- Changing confidence thresholds, email-domain rules, tool deny lists, or
  `requireApprovalFor`.
- Changing execution mode resolution or enforce behavior.
- Editing `suggest-only-execution-gate.ts` or ingress fail-closed paths in
  `apps/task-worker/index.ts`.
- Org policy overlay behavior for execution (`OrganizationPolicy` fields used by
  the worker).

## When not to use

- Adding a new tool adapter → `add-worker-tool`.
- Changing StepLoop / planner / memory → `change-agent-loop`.
- Pure debugging of a single stuck task → `trace-task-execution` first.
- Coordination, suggestions, or notifications that do not change execution mode → AGENTS.md §3.

## Workflow

1. **Inspect first**
   - `apps/task-worker/services/execution-policy.ts`
     (`evaluateExecutionPolicy`, `applyExecutionModeGate`).
   - `apps/task-worker/services/suggest-only-execution-gate.ts`.
   - Write-side refusal: `packages/services/task-execution-enqueue.service.ts`.
   - Prompt-guard module: `apps/task-worker/services/prompt-guard.ts`
     (imported by `execution-policy.ts`). Shadow emit:
     `apps/task-worker/services/policy-shadow.ts`.
   - Effective mode helpers:
     `getEffectiveExecutionMode` / `isExecutionModeEnforce` (services package).
   - ADR-005: `docs/decisions/ADR-005-suggest-first-work-coordination.md`.
   - Pinning tests: `tests/execution-policy.test.ts`,
     `tests/suggest-only-execution-gate.test.ts`,
     `packages/services/__tests__/organization-policy.execution-mode.test.ts`,
     `packages/services/__tests__/task-intelligence.suggest-only.test.ts`.

2. **Gather context**
   - Desired mode behavior per personal vs org overlay.
   - Prompt-guard modes (separate from execution-mode enforce): off / monitor /
     enforce.
   - Ingress skip: only a not-yet-approved `explicitManagerRequest` skips
     suggest_only ingress fail-closed, to reach approval. An approved re-entry
     (`humanApprovedExecution`) is stopped at ingress under suggest_only.
   - `requestTaskExecution` refuses a new request under suggest_only
     (`ConflictError`, 409) before creating a row, since its approval could only
     end in a block. `getTaskExecutionRequestAvailability` (behind
     `GET /api/tasks/:id/request-execution`) tells the UI to disable the action.
     Both resolve the mode with the same helper, so they cannot disagree.
   - Web never writes `task.execution.requested` to the outbox directly; it
     goes through `enqueueTaskExecutionRequested`, so the write-side
     suggest_only refusal sees every enqueue. Creating a task by hand
     (`POST /api/tasks`) enqueues nothing.
   - A reviewer's approval of an explicit manager request (`approvedTaskActionId`
     plus `approvedExplicitManagerRequest`, both set only by
     `processTaskExecutionApproved`) satisfies `approval_required`, including the
     `require_approval` cap — never `blocked`. Its parameters are hints, so the
     approvals route refuses edits to them.
   - An approval row that names a registered tool (a proposal from
     `proposeExecutionFromSuggestion`) approves exactly one call
     (`apps/task-worker/services/approved-tool-call.ts`). It also satisfies
     `approval_required`, never `blocked`. The run skips planning and makes only
     that call (`StepLoop.runApprovedToolCall`), and `ToolExecutor` denies any
     other tool or parameters with `APPROVAL_MISMATCH`. A failure or a needed
     clarification fails the task; nothing is retried without a new approval.
     A redelivered event cannot retry it either: `ToolExecutor` refuses a failed
     reservation for an approved call with `APPROVED_CALL_ALREADY_FAILED`
     (`tests/approved-call-retry.test.ts`).
   - Worker approval rows for tool `none` approve neither, so they still do
     not unlock a run.

3. **Trace relationships**
   - Policy decision outcomes: `auto_execute` | `approval_required` | `blocked`.
   - Mode gate: `suggest_only` → blocked with reason `execution_mode:suggest_only`
     when enforce is on; `require_approval` downgrades `auto_execute`.
   - Worker ingress may separately fail-closed for leaked suggest_only enqueues.
   - `ToolExecutor` also respects effective execution mode at tool time — policy
     and executor must stay consistent.
   - Approval side effects that are not the mode gate:
     `proposeExecutionFromSuggestion`
     (`packages/services/execution-proposal.service.ts`) and
     `requestTaskExecution`
     (`packages/services/task-execution-request.service.ts`).

4. **Evidence**
   - Existing reason strings and test assertions (do not rename casually).
   - Org overlay fields actually read today: `confidenceThresholds`,
     `allowedEmailDomains`, `requireApprovalFor`, `toolDenyList`,
     `promptGuardMode`, `executionMode`.

5. **Reason**
   - Prefer pure functions + unit tests (as `suggest-only-execution-gate.ts` does).
   - Never “fix” flaky autonomy by defaulting production to `auto_execute`.
   - Treat false tool side effects under effective `suggest_only` as **P0**.

6. **Validate**
   - Update/add tests that would fail if suggest_only allowed tools.
   - Run:
     - `pnpm --filter @semantask/task-worker exec tsx --test tests/execution-policy.test.ts tests/suggest-only-execution-gate.test.ts`
     - relevant `packages/services` policy/suggest-only tests when overlays change.
   - Confirm `tests/test-env.ts` still documents why tests use `auto_execute`.

7. **Produce** the change + summary below.

## Repository-specific knowledge

Policy-scoped facts (mode/enforce/bypass rules: AGENTS.md §2.1–2.3):

- ADR-005 text mentions allowlisted `auto_execute` intents/tools as product
  intent — verify what the code actually allowlists before assuming one exists.
- Per-intent thresholds live in `execution-confidence.ts`; org overlays may
  override them.
- Prompt-guard currently specializes email/meeting recipient checks inside
  policy (`send_email`, `schedule_meeting` only).
- Reason strings (e.g. `execution_mode:suggest_only`) are asserted by tests —
  renaming them is a breaking change.

## Rules

- Do not invent new execution modes without types + ADR update discussion.
- Do not broaden suggest_only bypasses beyond explicit manager / human-approved
  paths without explicit product approval.
- Keep policy functions pure where they already are; put I/O elsewhere.
- Preserve authorization and audit: blocked/approval paths should still leave
  explainable `reasons`.
- Distinguish product default (`suggest_only`) from test harness defaults.
- Do not reintroduce a global enforce toggle; production enforce is hardcoded on.

## Output

```markdown
## Policy change summary
- **Intent**: …
- **Modes / thresholds / overlays touched**: …
- **P0 suggest_only impact**: unchanged | tightened | relaxed (justify)
- **Bypass flags affected**: …
- **Files**: …
- **Tests**: …
- **Residual risk**: …
```

## Failure handling

- **Product intent unclear** (suggest vs auto): stop and ask; default to fail-closed.
- **Docs disagree with code**: implement to code + ADR-005; note doc drift.
- **Cannot run tests**: do not merge policy relaxation; ship only with failing-risk called out.
- **Change would allow tools under suggest_only**: refuse unless user explicitly redesigns ADR-005 and updates gates + tests together.

## Examples

- "Raise incident auto-execute threshold to 0.8" → confidence map + policy tests.
- "Org deny list blocks send_email" → overlay + evaluateExecutionPolicy tests.
- "Leaked execution events under suggest_only still call tools" → ingress gate + P0 tests.

## Quality checklist

- [ ] ADR-005 invariant preserved or explicitly redesigned
- [ ] Reasons remain assertable in tests
- [ ] Bypass paths remain narrow
- [ ] ToolExecutor/mode consistency considered
- [ ] Focused policy tests updated and run
