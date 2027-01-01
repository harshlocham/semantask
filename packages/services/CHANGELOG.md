# @semantask/services

## 3.4.0

### Minor Changes

- ccd54ff: Let a paused agent run be answered and resumed. A manager answers the question
  on the task page (`POST /api/tasks/:id/clarification`); the reply is stored on
  `Task.clarification` and execution is re-enqueued through the normal policy and
  approval gates. The worker now reads the stored reply instead of `pausedReason`
  (which holds the question), passes it to the LLM in both loops, and unblocks the
  persistent-loop step that asked.
- bd3582f: Stop treating an LLM timeout or error at ingress as a final regex classification.

  The worker now allows 15 seconds per classifier call and retries retryable failures up to twice with backoff. If the LLM still fails, the message stays unclassified and the `message.created` outbox event is retried. A missing API key still uses regex, and `shadow` and `regex` modes are unchanged.

- 9f2d2ef: Work pages name a direct conversation after the other person, like the
  conversation list. They used the first participant, so people often saw their
  own name. Someone who is not in the conversation sees both names.

  Signing in as someone else without reloading the page now starts with an empty
  query cache, so nothing fetched for the previous account is shown.

  `resolveConversationLabels`, `listWorkSuggestions`, `listWorkBoard`,
  `getOrganizationWorkSummary` and `enrichTaskForProduct` now require the
  viewer's id.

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
- bd3582f: Add `requeue:dead-letter-messages`, which moves dead-lettered `message.created` outbox events back to pending with attempts reset. Pass `--dry-run` to count them without writing.
- d8f3e03: Stop offering AI tool execution in suggest_only workspaces. Under suggest_only
  an approved request is stopped before it runs, so a request could only end in a
  block. `requestTaskExecution` now refuses it with a `ConflictError` (409) before
  creating a request row, and the new `getTaskExecutionRequestAvailability`,
  served at `GET /api/tasks/:id/request-execution`, reports the task's execution
  mode. The work inbox, suggestion detail, chat suggestion card, and the task
  detail Retry button use it to disable the action and say why.
- 69a25f1: Chat suggestion cards have a real review step.
  - "Review & approve" created the task on the first click. The button now reads
    "Review" and opens a form in the card with the AI's title, owner, due date and
    priority filled in. The task is created, and its owner notified, only on
    "Create task".
  - `POST /api/work-suggestions/:id/accept` and `acceptWorkSuggestion` take an
    optional `title` (3 to 200 characters) for the new task. The suggestion keeps
    its original title.
  - A tool action proposed on accept is drafted from the task's title, so it
    matches what the reviewer approved.
  - "Accept & assign" in the inbox with "Unassigned" selected now leaves the task
    unassigned. It used to assign and notify the AI's suggested person.
  - The owner picker in the inbox and on the suggestion page shows the suggested
    person even when they aren't in its list, instead of showing "Unassigned".

### Patch Changes

- f02921b: Signing in as someone else in the same tab no longer shows the previous
  person's data.
  - Signing out clears the open chat, conversations, messages, tasks, suggestions
    and notifications. So does another account signing in. This includes the
    sign-out after a password change or after revoking every session.
  - Messages queued offline are sent only for the account that wrote them. Other
    people's wait in the browser until they sign in again.
  - `POST /api/messages` answers 409 when the request names a `senderId` other
    than the signed-in account. It used to save the message under the signed-in
    account's name.
  - Requests still running when the account changes no longer put the previous
    person's data back.
  - Logging out keeps you signed in and shows an error when the server refuses it.
    It used to show the login page while the session still worked.
  - A notification with the same dedupe key as an earlier one replaces it in the
    tray.

- 2951358: Stop tasks from reading as pending approval forever.
  - A task now counts as pending approval only while one of its rows is
    `approval_pending`, the state that needs a reviewer. `requested` rows were
    counted too, and several kinds are never settled (the classification-path
    row, the row manual task creation wrote, and explicit requests from before
    the worker settled them), so those tasks stayed "Awaiting approval". This
    fixes existing tasks at read time; no data is rewritten.
  - Creating a task from the task panel (`POST /api/tasks`) is now coordination
    only, like accepting a suggestion. It no longer writes a `requested` row or
    queues an agent run. That enqueue skipped the write-side suggest_only
    refusal, and outside suggest_only it started a run without a manager
    request. A manager asks for tools with "Allow AI tools" instead: the task
    detail page now offers it on any open task that has never run, alongside
    the existing Retry after a failed run.

- c244703: Stop the task worker gracefully on `SIGTERM` or `SIGINT`. It finishes the current event and hands back the rest of its batch, so a deploy no longer delays claimed events by 5 minutes. `TASK_WORKER_SHUTDOWN_GRACE_MS` sets how long it waits, 20 seconds by default and at most 25. Adds `releaseClaimedOutboxEvent`, which hands an event back only while the given worker still holds it.
- Updated dependencies [ccd54ff]
- Updated dependencies [ef9a0fe]
- Updated dependencies [0b88a83]
- Updated dependencies [97e79a3]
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

- 1c65b43: Default ingress classification to the LLM, with regex fallback when the model is missing or fails.

  `TASK_CLASSIFIER_MODE` still selects `llm`, `regex`, or `shadow`. Unset is `llm`. An unrecognized value stays `regex`.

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

- 78a9a0a: Expose WorkSuggestion create/get/list service and read-only APIs so proposed work can be fetched under conversation or org authz, without implying Task creation or tool execution.
- 24955f9: Phase 2 PR5 — Explicit manager “Allow AI tools” / request-execution path, distinct from WorkSuggestion accept, reusing TaskAction approvals.
- eb2ed2b: Phase 2 hardening — emit `work.suggestion.accepted|dismissed` outbox events, triage accept/dismiss metrics + latency, and accept→execution-while-disabled safety signal. AuthZ matrix documented as conversation participant OR org owner/admin (no behavior change; no conversation manager role).
- 0e84316: Feature-flagged read-only `/inbox` Work Inbox (`WORK_INBOX_UI`) listing authorized WorkSuggestions with server-side pagination.
- 5bcff34: Phase 2 PR1 — Accept/dismiss/assign WorkSuggestion mutations create coordination Tasks without enqueueing execution (`ACCEPT_CREATES_EXECUTION=0` rail, `Task.suggestionId` linkage).
- 3861d6e: Phase 3 PR1 — Additive Task `boardStatus` (`todo | doing | done`) with PATCH, work-board list API, and a feature-flagged `/inbox/board` (COORDINATION_BOARD default off). Accept creates coordination tasks in `todo` without enqueueing execution.
- 8b85a51: Phase 3 PR4 — Close approval_pending notification gaps (proposal + worker), add absolute deep-link CTAs, and SMTP fallback for product notify (Resend preferred).
- 428d748: Phase 3 PR3 — Feature-flagged org coordination dashboard (`ORG_DASHBOARD` default off) with `GET /api/organizations/:id/work-summary` and `/inbox/dashboard` widgets for open work, aging approvals, and pending high-risk tools.

### Patch Changes

- dc86cda: New conversations search a workspace-scoped directory instead of downloading every user.
- acb22ec: Always enforce execution mode. `EXECUTION_MODE_ENFORCE=0` is ignored (one-time warning). The env parser stays until a later delete PR.
- 78ee072: Stop reading `EXECUTION_MODE_ENFORCE`. `isExecutionModeEnforce()` is a constant `true`; the env name is unused.
- 073bdfd: Deprecate `EXECUTION_MODE_ENFORCE=0` with a one-time boot/read warning. Shadow (`0`) is still honored this release; the next cutover ignores it.
- f688f0c: Add an ops one-shot to persist `executionMode: auto_execute` for `GRANDFATHER_AUTO_TENANTS`, then clear that env in the same deploy. The parser stays until the list is empty.
- a0d4e81: Document execution-mode overlay order and lock it with tests: env → org field → grandfather; org `confidenceThresholds` / `allowedEmailDomains` beat env JSON. No runtime change.
- fc4cade: Bake remaining config cutovers: accept never enqueues execution, inbox always on, FSM authoritative, `TASK_TOOL_RBAC` default enforce, `TASK_PROMPT_GUARD` default monitor, drop `NEXT_PUBLIC_APP_URL` Docker ARG, and hard-cut dual-read aliases except `INTERNAL_SECRET`.
- fc4cade: WorkSuggestion ingress is always on. `shouldBlockExecutionEnqueue` is `suggest_only` only. `SUGGESTION_INGRESS` and `SUGGESTION_BLOCK_EXEC` are no longer read.
- bc0f525: Extract deploy-wide product flags into `@semantask/services/config` and document actual env defaults.

  Existing imports from `organization-policy.service` and `message-classifier.service` still work (re-exports). Env variable names are unchanged.

- 4c99f61: Security dependency updates: bump `nodemailer` to ^10.0.10 (GHSA-v53p-9fqp-m79j, GHSA-prgh-xp8r-p3m5), `socket.io` to ^4.8.4 with `engine.io` >=6.6.10 (GHSA-2gc4-cqfq-p2gv), and align workspace overrides for `axios` ^1.20.0, `undici` ^6.28.1, and patched `brace-expansion` lines.
- Updated dependencies [45d3e43]
- Updated dependencies [293f039]
- Updated dependencies [d63de76]
- Updated dependencies [5049ff5]
- Updated dependencies [4de730c]
- Updated dependencies [eb2ed2b]
- Updated dependencies [5bcff34]
- Updated dependencies [3861d6e]
- Updated dependencies [428d748]
  - @semantask/db@3.3.0
  - @semantask/types@2.2.0
  - @semantask/observability@1.2.0

## 3.2.0

### Minor Changes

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

## 3.1.0

### Minor Changes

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

- e0f352b: ## Runtime

  Persist MessageIntent rows from classification (Production Roadmap 2.3).

  ### Added
  - `message-intent.service` with semantic→speech-act mapper, heuristic entity extract, and upsert by `messageId`
  - `GET /api/messages/:id/semantic` returns message semantic fields + `intent`
  - Intent write on every classify path in `task-intelligence.service`

  ### Updated
  - `PATCH /api/messages/:id/semantic` upserts Intent on manual override
  - `aiVersion` bumped to `intelligent-v6-message-intent`
  - Roadmap TD-04 (orphaned MessageIntent) resolved

  ### Compatibility

  No breaking API changes. MessageIntent uses existing speech-act enum; product taxonomy remains on `Message.semanticType`.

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

- Updated dependencies [6343a6f]
- Updated dependencies [1308ef0]
- Updated dependencies [4a0b104]
- Updated dependencies [8049e1b]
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

- Updated dependencies [3842f81]
- Updated dependencies [fe46888]
  - @semantask/types@2.0.0
  - @semantask/db@3.0.0

## 2.0.3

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

## 2.0.2

### Patch Changes

- 51f6a45: Hardened realtime authorization and internal communication architecture across the platform. Refactored the socket server into a transport-only layer using secure internal web authorization bridges, centralized conversation/task ACL enforcement, server-resolved participant fan-out, and mandatory INTERNAL_SECRET validation. Added shared authorization services for REST and socket flows, removed client-trusted recipient authorization paths, restricted unsafe task status mutations, and improved overall security consistency for realtime messaging and task execution.
- Updated dependencies [51f6a45]
  - @semantask/db@2.0.3

## 2.0.1

### Patch Changes

- e3ad385: The system has been fully implemented to support multi-step execution with strict safety and hallucination prevention.d it can self-heal a failed tool execution by asking the LLM for a corrected decision before falling back to normal retry behavior. The planner now preserves step input/output from LLM plans and explicitly asks for template-ready step context
- Updated dependencies [e3ad385]
  - @semantask/types@1.3.1
  - @semantask/db@2.0.2

## 2.0.0

### Major Changes

- 8a4de46: Added task management across the stack, including shared task models/types, task APIs and socket events, a real-time task panel in the web app, and an outbox-driven worker for task intelligence and execution.

### Patch Changes

- Updated dependencies [8a4de46]
  - @semantask/db@2.0.0
  - @semantask/types@1.3.0

## 1.1.0

### Minor Changes

- 3215a80: Enhanced mobile authentication and chat session management, and standardized monorepo build tooling across shared packages.
  - Added mobile auth support improvements and session flow hardening.
  - Added explicit build scripts/config for shared packages (auth, db, services, redis, types) to emit dist artifacts consistently.
  - Improved repository cleanup scripts with safer artifact cleanup and full-reset options.
  - Updated Turbo build outputs for better Next.js build caching behavior.

### Patch Changes

- Updated dependencies [3215a80]
  - @semantask/types@1.1.0

## 1.0.3

### Patch Changes

- 86f8cfe: Refactor CI/CD to use Changesets-native package tags for deployment
  - Removed root `v*` tag creation logic from release workflow
  - Updated deploy workflow to trigger on Changesets tags (`@semantask/services@*`)
  - Implemented strict tag parsing and validation
  - Added package-specific deployment gating
  - Improved Docker tagging and metadata extraction
  - Enforced PAT usage for reliable workflow chaining

- Updated dependencies [86f8cfe]
  - @semantask/types@1.0.3

## 1.0.2

### Patch Changes

- 86f8cfe: Fix release workflow to create root version tags for deploy trigger
  - **release.yml**: Add step to create root repository version tag (v\*) based on highest package version
  - **deploy.yml compatibility**: Root v\* tags now enable proper deployment workflow triggering
  - This resolves the issue where release workflow created only package-scoped tags but deploy workflow needed root tags

- Updated dependencies [86f8cfe]
  - @semantask/types@1.0.2

## 1.0.1

### Patch Changes

- 3b307d2: Fix CI/CD release and deployment pipeline configuration
  - **release.yml**: Fix publish step to actually create git tags using `npx changeset tag` instead of echo fallback
  - **release.yml**: Add robust token fallback (`CHANGESETS_GITHUB_TOKEN || GITHUB_TOKEN`) for private repo releases
  - **deploy.yml**: Relax actor gate to allow repository owner to trigger deployments from token-based releases
  - **deploy.yml**: Add comprehensive deployment provenance validation (semver format, commit ancestry, GitHub Release verification)
  - **deploy.yml**: Add timeout configurations and improve error handling for staging/production builds

  These fixes ensure the automated release pipeline correctly creates version tags and the deployment workflow is properly triggered, enabling end-to-end CI/CD automation for the monorepo.

- Updated dependencies [3b307d2]
  - @semantask/types@1.0.1
