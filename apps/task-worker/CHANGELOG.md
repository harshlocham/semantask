# @semantask/task-worker

## 3.4.0

### Minor Changes

- e2382c6: Run an approved single tool call exactly as approved. Approving a proposed
  call (for example the send_email proposed when a suggestion is accepted) used
  to do nothing: the re-run asked for approval again and stopped. Now the run
  skips planning and makes only that call, with the parameters the reviewer
  approved, through ToolExecutor's usual checks. ToolExecutor denies any other
  tool or parameters in that run with `APPROVAL_MISMATCH`. If the call fails or
  needs clarification, the task fails with the reason and nothing is retried
  without a new approval, including on a redelivered event: ToolExecutor refuses
  to run a failed approved call again (`APPROVED_CALL_ALREADY_FAILED`).

  The approvals route now refuses edited parameters on an "Allow AI tools"
  request, whose run plans its own calls, and the approvals inbox hides the
  parameter editor for those rows.

- bd3582f: Stop treating an LLM timeout or error at ingress as a final regex classification.

  The worker now allows 15 seconds per classifier call and retries retryable failures up to twice with backoff. If the LLM still fails, the message stays unclassified and the `message.created` outbox event is retried. A missing API key still uses regex, and `shadow` and `regex` modes are unchanged.

- bd3582f: Add `requeue:dead-letter-messages`, which moves dead-lettered `message.created` outbox events back to pending with attempts reset. Pass `--dry-run` to count them without writing.

### Patch Changes

- 96a0468: Follow-ups to the approval and suggest_only work.
  - A redelivered task no longer flips from completed to failed in any agent
    loop. When a side effect passes verification, the idempotency row records
    it, and a later replay of that side effect counts as verified. A replay of a
    side effect that was never verified is still verified again.

    Upgrade note: rows that succeeded before this release carry no verified
    mark, so they cannot be told apart from unverified ones. An event redelivered
    across the deploy (for example one released at shutdown) re-runs
    verification on a cached replay, which has no tool output to check, and can
    mark the task failed even though its side effect ran. The replay does not
    repeat the side effect, but a fresh approval to retry it would. To avoid
    this, let in-flight task execution events drain before deploying.

  - A reviewer-approved run that fails is logged as
    `execution.approved_run.failed` instead of `execution.policy.false_auto_execute`,
    including an approved re-entry that the policy passed as auto_execute.
  - `POST /api/task-approvals` returns 400 for a body that is not JSON or a
    `taskActionId` that is not an ObjectId, instead of 500.
  - The "Allow AI tools" availability check runs again when the window regains
    focus, so a mode changed elsewhere clears the block without a reload, and a
    newly loaded task reads as loading until its check settles. A slow earlier
    check can no longer overwrite a newer answer.

- ccd54ff: Let a paused agent run be answered and resumed. A manager answers the question
  on the task page (`POST /api/tasks/:id/clarification`); the reply is stored on
  `Task.clarification` and execution is re-enqueued through the normal policy and
  approval gates. The worker now reads the stored reply instead of `pausedReason`
  (which holds the question), passes it to the LLM in both loops, and unblocks the
  persistent-loop step that asked.
- bd3582f: Disable OpenAI SDK retries for classifier calls only, so `RetryManager` alone decides how many requests each message sends. Planner, step-loop, and reflection calls keep SDK retries.
- bd3582f: Add `replay:classifier`, which runs a fixture of messages through the real ingress classifier and reports type, confidence, suggestion decision, latency, and pass or fail. `--runs N` checks stability across repeated runs. `--mock` uses a stub LLM, so it needs no API key.
- ef9a0fe: Due dates are calendar days.
  - A task becomes overdue the day after its due day, by the viewer's own date.
    It used to be overdue from the first moment of that day. Overdue emails wait
    until the day has ended in every time zone.
  - Everyone sees the same due day. Viewers west of UTC used to see the day before.
  - "today", "tomorrow" and weekdays in a message are read from the date where the
    sender wrote it. `POST /api/messages` takes an optional `sentOn` (`YYYY-MM-DD`);
    if it is missing or invalid, the message's creation date in UTC is used.
  - `GET /api/work-board` and `GET /api/organizations/:id/work-summary` take an
    optional `today` (`YYYY-MM-DD`), the viewer's date. Without it, a task becomes
    overdue once its due day has ended in every time zone.
  - The suggestion page asks for a due date without a time, and any time of day
    sent as a task's `dueAt` is dropped.

- c6680b1: Fix the explicit "request execution" approval flow. The worker now settles each
  request: it becomes the row a reviewer approves, or moves to `approved` or
  `blocked` when policy decides, so a later request is no longer stuck as
  `alreadyPending`. Each request gets its own idempotency and outbox keys. A
  reviewer's approval of an explicit request now satisfies `approval_required`, so
  approved runs in `require_approval` mode execute instead of asking for approval
  again. Other approval rows, which name one tool call with exact parameters, keep
  the old behaviour. Under
  `suggest_only`, an approved request is stopped before the agent run with a clear
  reason, since tools cannot run in that mode; the unused mode-denial bypass is
  removed.
  The task's lifecycle state also moves to `failed` there, so the board no longer
  shows an approved task as awaiting approval.
  Live clients also receive the task snapshot after a block, so Cancel and the
  status update without a reload.
- bd3582f: Write the outbox processed marker only after a handler succeeds. Previously a worker crash mid-processing left the marker behind, so the reclaimed event was marked completed without being processed.
- 7c2c64e: Recover retries stranded by the old retry-scanner deadlock. Those tasks were
  left `ready` with no outbox event, so nothing picked them up. The retry
  scheduler now finds them (`lastRetryAt < nextRetryAt` while `ready`/`queued`)
  and re-enqueues the lost retry event if it was due in the last 24 hours. Older
  ones are logged as `retry.stranded_too_old` and left for a manager to request
  again, so a stale task does not run its tools long after anyone expects it.
- 5c1e738: Fix lost retries on a replica set. The retry scanner claimed a due task inside a
  transaction, then saved the task's FSM state outside it. That save waited on the
  transaction's lock until MongoDB aborted the transaction, so the retry's outbox
  event was rolled back and the task stayed `ready` with nothing to run it. The
  FSM write now joins the transaction, and the retry's audit row is written after
  the commit, so rows left by earlier aborted scans no longer block a retry.
- c244703: Stop the task worker gracefully on `SIGTERM` or `SIGINT`. It finishes the current event and hands back the rest of its batch, so a deploy no longer delays claimed events by 5 minutes. `TASK_WORKER_SHUTDOWN_GRACE_MS` sets how long it waits, 20 seconds by default and at most 25. Adds `releaseClaimedOutboxEvent`, which hands an event back only while the given worker still holds it.
- Updated dependencies [f02921b]
- Updated dependencies [ccd54ff]
- Updated dependencies [bd3582f]
- Updated dependencies [9f2d2ef]
- Updated dependencies [ef9a0fe]
- Updated dependencies [c6680b1]
- Updated dependencies [2951358]
- Updated dependencies [0b88a83]
- Updated dependencies [bd3582f]
- Updated dependencies [97e79a3]
- Updated dependencies [d8f3e03]
- Updated dependencies [69a25f1]
- Updated dependencies [c244703]
  - @semantask/services@3.4.0
  - @semantask/types@2.3.0
  - @semantask/db@3.4.0

## 3.3.0

### Minor Changes

- 293f039: ADR-005 S0.2 — default workspace `executionMode` (`suggest_only` | `require_approval` | `auto_execute`) with shadow→enforce flags.

  ### Added
  - `ExecutionMode` type and `OrganizationPolicy.executionMode` (+ updatedAt/By)
  - `getEffectiveExecutionMode` / `EXECUTION_MODE_ENFORCE` / `DEFAULT_EXECUTION_MODE` / `GRANDFATHER_AUTO_TENANTS`
  - Policy GET/PUT surfaces `executionMode`; logs `policy.execution_mode.changed`
  - Worker policy gate: enforce + `suggest_only` blocks tools (`EXECUTION_MODE_DENIED`); `require_approval` caps auto-execute; shadow logs; tool-executor fail-closed

### Patch Changes

- acb22ec: Always enforce execution mode. `EXECUTION_MODE_ENFORCE=0` is ignored (one-time warning). The env parser stays until a later delete PR.
- 78ee072: Stop reading `EXECUTION_MODE_ENFORCE`. `isExecutionModeEnforce()` is a constant `true`; the env name is unused.
- 073bdfd: Deprecate `EXECUTION_MODE_ENFORCE=0` with a one-time boot/read warning. Shadow (`0`) is still honored this release; the next cutover ignores it.
- 90eedd7: Parse FSM migration flags through `apps/task-worker/config/migration` and derive `getFsmRollout()` from the existing env names.

  Individual parsers keep today's defaults and mixed-flag behavior; env variable names are unchanged.

- a0d4e81: Document execution-mode overlay order and lock it with tests: env → org field → grandfather; org `confidenceThresholds` / `allowedEmailDomains` beat env JSON. No runtime change.
- 6f8a55d: Worker Redis is `REDIS_URL` only (`UPSTASH_REDIS_REST_URL` is web REST, not ioredis). Boot warns once when only a dual-read alias is set; alias reads are unchanged.
- fc4cade: Bake remaining config cutovers: accept never enqueues execution, inbox always on, FSM authoritative, `TASK_TOOL_RBAC` default enforce, `TASK_PROMPT_GUARD` default monitor, drop `NEXT_PUBLIC_APP_URL` Docker ARG, and hard-cut dual-read aliases except `INTERNAL_SECRET`.
- fc4cade: WorkSuggestion ingress is always on. `shouldBlockExecutionEnqueue` is `suggest_only` only. `SUGGESTION_INGRESS` and `SUGGESTION_BLOCK_EXEC` are no longer read.
- 3b8f53c: Parse task-worker LLM and runtime knobs through `apps/task-worker/config`. Credential, base URL, and provider come from `LLM_API_KEY`, `LLM_BASE_URL`, and `LLM_PROVIDER` only.
- 70f89dc: Parse worker tool credentials and the email-domain allowlist through `apps/task-worker/config/tools`.

  `ALLOWED_EMAIL_DOMAINS` remains an alias of `TASK_WORKER_ALLOWED_EMAIL_DOMAINS`. Env names are unchanged.

- d63de76: Harden classifier shadow metrics/isolation, add assignee/due heuristics, and ship a labeled evaluation harness. Production default remains `TASK_CLASSIFIER_MODE=regex`.

  ### Added
  - `classifier_classifications_total{mode,source}`; disagreement counter labels `{regex_type,llm_type}`
  - Failure-isolated disagreement hooks; shadow LLM failures cannot break classification
  - Deterministic assignee (@mention/email) + due-date heuristics → MessageIntent / WorkSuggestion candidates
  - Extractor version `intelligent-v7-entity-heuristics`
  - Seed gold eval harness (`packages/services/eval/`) with CI gate (≥0.7 type accuracy)

  ### Compatibility
  - `regex` remains default authority; shadow never alters product path or execution

- 5049ff5: Classifier ingress creates reviewable WorkSuggestions under `suggest_only` without enqueueing execution.

  ### Added
  - `SUGGESTION_INGRESS` / `SUGGESTION_BLOCK_EXEC` flags and `shouldBlockExecutionEnqueue`
  - Dual-write: actionable classify → MessageIntent + idempotent WorkSuggestion (`SUGGESTION_INGRESS=1`)
  - Shared enqueue guard: refuse `task.execution.requested` at the worker/enqueue boundary under suggest_only
  - Worker defense-in-depth for leaked execution events; `classifier_disagreement_total` hook
  - Metrics: `suggestions_created_total`, `suggestion_latency_ms`, `execution_enqueue_attempted_while_suggest_only_total` + P0 alert

  ### Compatibility
  - `SUGGESTION_INGRESS=0` (default) preserves legacy classify → Task → enqueue behavior

- 24955f9: Phase 2 PR5 — Explicit manager “Allow AI tools” / request-execution path, distinct from WorkSuggestion accept, reusing TaskAction approvals.
- 8b85a51: Phase 3 PR4 — Close approval_pending notification gaps (proposal + worker), add absolute deep-link CTAs, and SMTP fallback for product notify (Resend preferred).
- Updated dependencies [dc86cda]
- Updated dependencies [acb22ec]
- Updated dependencies [78ee072]
- Updated dependencies [073bdfd]
- Updated dependencies [f688f0c]
- Updated dependencies [a0d4e81]
- Updated dependencies [fc4cade]
- Updated dependencies [fc4cade]
- Updated dependencies [bc0f525]
- Updated dependencies [45d3e43]
- Updated dependencies [4c99f61]
- Updated dependencies [293f039]
- Updated dependencies [1c65b43]
- Updated dependencies [d63de76]
- Updated dependencies [5049ff5]
- Updated dependencies [78a9a0a]
- Updated dependencies [4de730c]
- Updated dependencies [24955f9]
- Updated dependencies [eb2ed2b]
- Updated dependencies [0e84316]
- Updated dependencies [5bcff34]
- Updated dependencies [3861d6e]
- Updated dependencies [8b85a51]
- Updated dependencies [428d748]
  - @semantask/services@3.3.0
  - @semantask/db@3.3.0
  - @semantask/types@2.2.0
  - @semantask/observability@1.2.0

## 3.2.0

### Minor Changes

- 68df795: Split the AgentRunner monolith into focused collaborators under
  `services/agent/` (`ToolExecutor`, `StepLoop`, `ShadowFsmWriter`,
  `ClarificationHandler`, and a shared `AgentContext`), leaving `AgentRunner` as a
  thin facade with an unchanged public API. Add a minimal workflow layer
  (`WorkflowTemplate`, `DefaultAgentLoopTemplate`, `WorkflowRegistry`) and route
  auto-executed tasks through `WorkflowRegistry.resolve(semanticType)` so future
  intents can select specialized execution strategies (default = the existing
  agent loop). Implements roadmap milestones 5.3 and 5.4 (TD-06).
- c280792: ## Runtime

  Phase 6 Scalability — conversation-scoped presence, retry batching, outbox partitions + Redis prod gate, Mongo index + outbox archival (Production Roadmap 6.1–6.4).

  ### Added
  - `POST /api/internal/socket/presence-peers` and socket peer-scoped `USER_ONLINE` / `USER_OFFLINE` (TD-07)
  - `TASK_RETRY_BATCH_SIZE` for multi-promote retry scanner ticks (TD-08)
  - Production Redis requirement for task-worker (`TASK_WORKER_ALLOW_NO_REDIS=1` override)
  - Optional `OUTBOX_PARTITION_COUNT` / `OUTBOX_PARTITION_ID` claim filter
  - Message `{ conversationId, createdAt }` index
  - Outbox terminal-row archival (`OUTBOX_RETENTION_DAYS`, `OUTBOX_ARCHIVE_INTERVAL_MS`)

  ### Fixed
  - Socket stays transport-only: removed dead `message.controller.ts` (it imported `@semantask/services` validators) and dropped unused `mongoose` / `mongodb` / `bcryptjs` deps from `@semantask/socket`

- 44aa330: Enterprise — personal workspace + optional organizations, org policy overlays, usage metering and quotas

  ### Added
  - `Organization` / `OrganizationMembership` with owner|admin|member roles
  - Optional `organizationId` on Conversation, Task, ToolGrant, ExecutionAuditLog
  - `OrganizationPolicy`, `OrganizationQuota`, `UsageEvent`
  - Org CRUD/members/policy/quota APIs; `X-Organization-Id` context; ADR-004
  - Execution policy + ToolGrant org overlays; billing outbox topics + `/api/internal/billing/events`

### Patch Changes

- Updated dependencies [2a8828a]
- Updated dependencies [c280792]
- Updated dependencies [44aa330]
- Updated dependencies [8cbc661]
  - @semantask/db@3.2.0
  - @semantask/services@3.2.0

## 3.1.0

### Minor Changes

- 1308ef0: ## Runtime

  Phase 3 Security — prompt injection boundaries, tool RBAC, execution audit trail, and per-service internal secrets (Production Roadmap 3.1–3.4).

  ### Added
  - Prompt guard (`TASK_PROMPT_GUARD=off|monitor|enforce`) with untrusted content fencing and participant/contact validation for email/meeting tools
  - `ToolGrant` model + admin grant/revoke/seed API and UI; `TASK_TOOL_RBAC=off|enforce`
  - Append-only `ExecutionAuditLog` dual-write on tool start/complete/deny/approval + `GET /api/admin/execution-audit`
  - Per-service secrets: `INTERNAL_SECRET_SOCKET` / `INTERNAL_SECRET_WORKER` (+ `*_PREVIOUS` rotation) with legacy `INTERNAL_SECRET` fallback
  - Threat model doc, rotation runbook, and unit tests

  ### Updated
  - Planner and agent-runner fence task title/description before LLM calls
  - Execution policy and agent execute path enforce prompt-guard + tool grants
  - Socket and web internal bridges use audience-aware secret validation
  - Production requirements / roadmap acceptance for 3.1–3.4

  ### Compatibility
  - Prompt guard and tool RBAC default to `off`; enable after staging monitor / grant seed
  - Legacy `INTERNAL_SECRET` still accepted on both audiences during the deprecation window
  - When distinct secrets are active (no legacy fallback), the socket secret (`INTERNAL_SECRET_SOCKET`) alone cannot authorize web `/api/internal/*`

- 4a0b104: ## Runtime

  Phase 4 Observability — structured correlation logs, Prometheus metrics, OpenTelemetry foundation, and SLO alerts (Production Roadmap 4.1–4.4).

  ### Added
  - `@semantask/observability` package: JSON logger + ALS `correlationId`, Prometheus registry, OTLP tracing bootstrap
  - Outbox payloads carry `correlationId` (and `traceparent` when tracing); worker binds ALS on claim; `x-correlation-id` on internal bridges
  - Scrape endpoints: web `GET /api/metrics`, socket `GET /metrics`, worker `METRICS_PORT` `/metrics`; RUM moved to `POST /api/metrics/rum`
  - Manual spans `message.created` → `task.execution` → `tool.execute` when `OTEL_EXPORTER_OTLP_ENDPOINT` is set
  - `docs/operations/SLO.md` and `deploy/observability/` Prometheus/alerts/Grafana assets

  ### Updated
  - Task-worker execution logger wraps shared JSON logger; LLM metrics dual-write histogram/counters
  - Production roadmap Phase 4 milestones marked complete

- 5df0c20: ## Runtime

  Phase 5 Architecture Refactoring — remove dead execution path and lifecycle projection layer (Production Roadmap 5.1–5.2).

  ### Removed
  - Dead `buildExecutionPlan` / `runExecutionPlan` path and orphan adapter helpers in `apps/task-worker/index.ts` (TD-05)

  ### Added
  - `TASK_STATE_PROJECTION_MODE=off|shadow|enforce` (default `off`)
  - `state-projection.ts`: on FSM persist, shadow-logs mismatches or enforces `lifecycleState` + `status` from `deriveLegacyLifecycleState` / `deriveLegacyTaskStatus`
  - Wired into `persistShadowExecutionState` and `emitPolicyShadowState`

  ### Compatibility
  - Default `off` preserves prior agent-runner behavior
  - Policy-shadow path still aligns legacy lifecycle when mode is unset (`treatOffAs: enforce`)

### Patch Changes

- ac9bb5f: ## Runtime

  Per-intent confidence calibration for execution policy (Production Roadmap 2.4).

  ### Added
  - `execution-confidence` defaults + `TASK_EXECUTION_CONFIDENCE_THRESHOLDS` JSON overlay
  - Policy decisions cite `semanticType`, confidence, and threshold (including `actionType: none`)
  - Structured logs: `execution.policy.decision`, `false_auto_execute_risk`, `false_auto_execute`
  - Unit tests for execution policy thresholds

  ### Updated
  - Ingress outbox payload passes classifier `confidence` + `semanticType` (was hardcoding `confidence: 1`)
  - Removed duplicate hardcoded `0.7` gate in worker handler; policy is authoritative

  ### Compatibility

  Some low-confidence ingress tasks that previously auto-executed may now require approval.

- 6343a6f: ## Runtime

  Implement intent taxonomy V1 for message ingress (Production Roadmap 2.2).

  ### Added
  - `MessageSemanticType` taxonomy: `chat`, `task`, `incident`, `scheduling`, `escalation`, `approval`, `automation`, `unknown`
  - Semantic helpers (`ACTIONABLE_SEMANTIC_TYPES`, `normalizeSemanticTypeForClient`, legacy mapping)
  - Classifier emits `semanticType` (regex + LLM); shadow mode compares full intents
  - `IntentBadge` component in web chat UI

  ### Updated
  - `task-intelligence.service` writes full intent; actionable intents (`task`, `scheduling`, `incident`, `automation`) auto-create tasks
  - `Message` model enum expanded; legacy `decision`/`reminder` mapped on read
  - `aiVersion` bumped to `intelligent-v5-intent-taxonomy`

  ### Compatibility

  Additive enum expansion. Existing `task` and `unknown` messages remain valid. Clients tolerate unknown values via display fallback.

- dcb50e2: ## Runtime

  Add LLM message classifier for ingress task detection (Production Roadmap 2.1).

  ### Added
  - `message-classifier.service` with `regex`, `shadow`, and `llm` modes (`TASK_CLASSIFIER_MODE`)
  - `message-classifier-llm` in task-worker (OpenAI-compatible provider, 3s timeout, regex fallback)
  - Shadow disagreement logging via `classifier.shadow.disagreement` execution events
  - Unit tests for classifier modes and fallback behavior

  ### Updated
  - `task-intelligence.service` uses async `classifyMessage()` and `aiVersion: intelligent-v4-classifier`
  - `env.sample` documents classifier env vars
  - Production roadmap TD-01 marked complete

  ### Compatibility

  Default mode remains `regex` (no behavior change until `TASK_CLASSIFIER_MODE=shadow` or `llm`).

- 8049e1b: ## Runtime

  Implemented end-to-end task cancellation from the web API through the outbox to the task worker and agent runner.

  ### Added
  - `POST /api/tasks/:id/cancel` API (409 on terminal tasks; idempotent when already requested)
  - `task.cancel.requested` outbox topic
  - `task-cancellation` service (`CANCEL_REQUESTED` / `CANCEL_FINALIZED` shadow + legacy finalize)
  - Per-iteration cancellation checks in `AgentRunner`
  - Cancel button in task panel
  - Unit tests

  ### Updated
  - Task model (`cancelRequestedAt`, `cancelReason`, …)
  - Gap audit (P3-12)

  ### Compatibility

  No breaking changes to existing APIs.

  Cancellation is idempotent on terminal tasks (409) and duplicate cancel requests (200).

  Legacy `lifecycleState` remains `failed` for cancelled tasks (FSM `cancelled` projection).

- Updated dependencies [ac9bb5f]
- Updated dependencies [6343a6f]
- Updated dependencies [dcb50e2]
- Updated dependencies [e0f352b]
- Updated dependencies [1308ef0]
- Updated dependencies [4a0b104]
- Updated dependencies [8049e1b]
  - @semantask/services@3.1.0
  - @semantask/types@2.1.0
  - @semantask/db@3.1.0
  - @semantask/observability@1.1.0

## 3.0.1

### Patch Changes

- 4818bb5: ## Runtime

  Hardened the retry scanner for standalone Mongo and aligned the shadow FSM on retry promote.

  ### Added
  - Shared `isMongoTransactionUnsupported` helper (`packages/services/mongo-transaction.ts`)
  - Non-transactional fallback in `runRetryScannerOnce` (mirrors `message.service.ts`)
  - `emitRetryDueShadowState` for `RETRY_DUE` shadow emission when `TASK_RETRY_SHADOW_EMIT=1`
  - Unit tests for transaction detection and `RETRY_DUE` transitions

  ### Updated
  - `message.service.ts` uses shared transaction-unsupported detection
  - Production runbook, gap audit (P1-4, P1-7), ADR-001/ADR-002

  ### Compatibility

  No breaking changes.

  No database migrations.

  Feature flags disabled by default (`TASK_RETRY_SHADOW_EMIT`).

  Standalone Mongo no longer causes `retry.scanner_failed` every tick.

- Updated dependencies [4818bb5]
  - @semantask/services@3.0.1

## 3.0.0

### Major Changes

- fe46888: Rebrand from chat-app / @chat to Semantask / @semantask.
  - Product name: AgentMesh AI → Semantask
  - npm scope: @chat/_ → @semantask/_
  - Default MongoDB database: chat-app → semantask
  - VPS deploy path example: /opt/chat-app → /opt/semantask

  Breaking for anyone still importing @chat/\* or using the old DB/deploy paths.
  Existing Mongo data in `chat-app` is unchanged; update MONGODB_URI or migrate data.

### Patch Changes

- 3842f81: ## Runtime

  Introduced feature-flagged task state divergence detection to compare the legacy lifecycle state with the projected shadow execution state.

  The implementation is observability-only and does not modify runtime behavior unless `TASK_STATE_DIVERGENCE_CHECK=1` is enabled.

  ### Added
  - Projection comparison helper
  - State divergence detector
  - Structured divergence logging
  - Worker integration hooks
  - Feature flag support
  - Unit tests

  ### Updated
  - Production runbook
  - Environment documentation
  - Architecture gap audit

  ### Compatibility

  No breaking changes.

  No database migrations.

  No API changes.

  No socket protocol changes.

  Feature disabled by default.

- 7d2f690: ## Runtime

  Aligned the shadow execution FSM with the legacy lifecycle on the policy early-return paths of `processTaskExecutionRequested`.

  When `TASK_POLICY_SHADOW_EMIT=1` (and FSM shadow mode is on), the blocked and approval-required paths now emit `POLICY_BLOCKED` / `POLICY_APPROVAL_REQUIRED` shadow events and write an aligned legacy `lifecycleState` (the FSM projection), so dual-state stays consistent instead of leaving the shadow FSM stale.

  ### Added
  - `emitPolicyShadowState` helper (policy-shadow.ts)
  - `POLICY_BLOCKED` / `POLICY_APPROVAL_REQUIRED` shadow emission on policy early returns
  - `APPROVAL_GRANTED` resume in `startShadowExecutionRun` for approved re-runs
  - Feature flag `TASK_POLICY_SHADOW_EMIT`
  - Unit tests

  ### Updated
  - Production runbook
  - Environment documentation
  - Architecture gap audit (P1-6)

  ### Compatibility

  No breaking changes.

  No database migrations.

  No API changes.

  No socket protocol changes.

  Feature disabled by default.

- Updated dependencies [3842f81]
- Updated dependencies [fe46888]
  - @semantask/types@2.0.0
  - @semantask/services@3.0.0
  - @semantask/db@3.0.0

## 2.0.6

### Patch Changes

- 072fafc: - Introduced markOutboxEventDeferred function to handle event deferral in case of execution lease conflicts.
  - Updated task processing logic to defer events when an ExecutionLeaseBusyError occurs.
  - Enhanced outbox function retrieval to include the new defer functionality.
  - Removed unnecessary runId references in agent-runner for improved idempotency.
  - Added tests to verify the behavior of event deferral and its impact on claim attempts.
- 4a29cb5: Enhance execution lease management and task processing.
  - Added execution lease validation before task processing begins.
  - Improved handling of lease contention with a dedicated execution lease busy error.
  - Refined task action ID generation for more consistent task tracking.
  - Cleaned up task-related API code and removed unused imports.

- Updated dependencies [072fafc]
- Updated dependencies [4a29cb5]
  - @semantask/services@2.0.3

## 2.0.5

### Patch Changes

- 51f6a45: Hardened realtime authorization and internal communication architecture across the platform. Refactored the socket server into a transport-only layer using secure internal web authorization bridges, centralized conversation/task ACL enforcement, server-resolved participant fan-out, and mandatory INTERNAL_SECRET validation. Added shared authorization services for REST and socket flows, removed client-trusted recipient authorization paths, restricted unsafe task status mutations, and improved overall security consistency for realtime messaging and task execution.
- Updated dependencies [51f6a45]
  - @semantask/services@2.0.2
  - @semantask/db@2.0.3

## 2.0.4

### Patch Changes

- 5a2cba8: - Socket: register message:send handlers; broadcast online status on connect; remove duplicate join/leave handlers
  - Web: connect socket after login/register without reload; stop disconnecting on tab visibility changes
  - Mobile: reconnect on app foreground instead of disconnecting in background
  - Task worker: use @semantask/services package imports so production start resolves modules correctly
  - Root: Next 15.5.18 override, uuid 14, ESLint config baseDirectory for apps/web

## 2.0.3

### Patch Changes

- 8e3ed9a: Introduce LLM provider abstraction: pluggable providers, shared interfaces, and cleaner configuration.

## 2.0.2

### Patch Changes

- dc73990: task-worker: unify LLM boundary, preserve step IO, add self-heal and clarification flows; redact policy decisions and improve execution updates
- Updated dependencies [dc73990]
  - @semantask/types@1.3.2

## 2.0.1

### Patch Changes

- e3ad385: The system has been fully implemented to support multi-step execution with strict safety and hallucination prevention.d it can self-heal a failed tool execution by asking the LLM for a corrected decision before falling back to normal retry behavior. The planner now preserves step input/output from LLM plans and explicitly asks for template-ready step context
- Updated dependencies [e3ad385]
  - @semantask/services@2.0.1
  - @semantask/types@1.3.1
  - @semantask/db@2.0.2

## 2.0.0

### Major Changes

- 8a4de46: Added task management across the stack, including shared task models/types, task APIs and socket events, a real-time task panel in the web app, and an outbox-driven worker for task intelligence and execution.

### Patch Changes

- Updated dependencies [8a4de46]
  - @semantask/services@2.0.0
  - @semantask/db@2.0.0
  - @semantask/types@1.3.0
