# @semantask/web

## 5.3.0

### Minor Changes

- ccd54ff: Let a paused agent run be answered and resumed. A manager answers the question
  on the task page (`POST /api/tasks/:id/clarification`); the reply is stored on
  `Task.clarification` and execution is re-enqueued through the normal policy and
  approval gates. The worker now reads the stored reply instead of `pausedReason`
  (which holds the question), passes it to the LLM in both loops, and unblocks the
  persistent-loop step that asked.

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

- 10a503b: Name the task and the conversation on each approval card.

  Cards in the Approvals inbox linked to "Open task" and "Open conversation",
  and the admin approval queue showed raw ids, so several pending requests could
  not be told apart without opening each one. `GET /api/task-approvals` now
  returns `taskTitle` and `conversationLabel`, and both pages show them. The
  response no longer carries the stored `patch` or the `idempotencyKey`, which
  only the server uses: it returns `agentRun` and `policyReasons`, the two things
  the cards read from the patch.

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

- 23c4843: Keep a chat's messages in order, oldest first.

  A message that arrived before you opened a chat was shown above the older ones,
  and messages missed while disconnected could load below newer ones. Messages
  waiting to be sent now stay at the bottom until the server saves them.

- 00ab718: Stop the conversation filters from firing a refused request on every keystroke.
  - The inbox, work board, approvals inbox, and admin approval queue each had a
    free-text conversation id filter that sent a request with whatever was typed
    so far. Every partial id came back 403 (or 500 on the approval endpoints).
    The filters now send a typed conversation id only once it is complete (24
    hex characters) or cleared, keep the last applied filter while you edit, and
    show a hint until the id is complete. A `?conversationId=` link is still
    applied as given, so a malformed link is refused rather than quietly showing
    another list.
  - When a complete id is refused, the inbox and board now say "You don't have
    access to that conversation, or it doesn't exist." instead of "Forbidden".
    To make that possible, the shared API `request` helper now throws
    `ApiHttpError` (an `Error` with the same message, plus the HTTP status), so
    the approvals inbox's existing 403 message also shows now.
  - The admin approval queue ignores a slow response for a filter that has since
    changed, so it no longer shows another conversation's approvals.
  - `GET /api/task-approvals` now answers 400 for a malformed `conversationId`
    before any lookup or access check. It used to pass it to
    `Conversation.findById`, which threw and returned a 500. Only an omitted or
    empty `conversationId` means no filter; a whitespace-only value is rejected
    too, so it cannot widen the scope to the org or global queue.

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
- f0ae583: A failed login no longer reveals whether an account exists or a password was right.
  - `POST /api/auth/login` answers 401 `Invalid email or password` for an unknown
    email, a wrong password, an account without a password (Google sign-in only)
    and an account that is not active. These used to have their own messages, and
    403 or 400 for some.
  - Each of these failures runs one password comparison, so they take about as
    long as each other.
  - Any other failure, such as a database error, answers 500 `Login failed`
    instead of the internal error message.
  - The mobile app no longer tries to refresh a stored session when a login is
    refused.
  - `loginUser` throws `InvalidCredentialsError` for them. Its `reason` keeps the
    cause for the auth audit log.

- 989e348: Show a task made by hand as created manually on its detail page.

  With no actions yet, the Activity list fell back to "Suggestion created →
  Accepted" even for a task that never had a suggestion, and the Source card
  offered "View original message" for a task with no source message. A task
  without a suggestion now reads "Created manually", and the link only shows
  when there is a message to open.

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

- 0b88a83: Limit email OTP guessing at signup.
  - Each emailed code allows 5 guesses (`OTP_MAX_ATTEMPTS`). Every guess claims an
    attempt atomically before the code is compared, so parallel guesses each use
    one. The guess that reaches the cap deletes the code, and a new one must be
    requested. `verifyEmailOtpService` throws `OtpAttemptsExceededError` in that
    case. Codes issued before this release have no `attempts` field and are
    counted from zero.
  - `POST /api/auth/verify-otp` is rate-limited per IP and per email with the
    `register` limits (3 per minute, with escalating backoff). It answers 429 when
    rate-limited or when the code's attempts are used up, and records a
    `register_failed` auth event for both.
  - The `Otp` model has a new `attempts` field (default 0).

- aec5f9b: The profile picture upload button is named "Upload profile picture" for screen
  readers, and it shows on keyboard focus and on touch screens, not only on mouse
  hover. The profile dialog's title reads "Change your profile picture".
- 8d2c1c2: Stop retrying a page's data request that the server refused with a 4xx.

  React Query was set to retry every failed query once, so a 401, 403 or 404
  went out twice, logged a second error and showed its error state a second
  later. A query is now retried once only after a network error, a 5xx or a 429.

- a1f1b15: Remove `POST /api/auth/register`. It created a verified, active account and
  signed it in without checking the email OTP or any password rule, so anyone
  could register an address they don't own. No client called it: signup goes
  through `POST /api/auth/sendOtp` and `POST /api/auth/verify-otp`, which is
  unchanged. A request to the old path now gets a 404.
- 97e79a3: One password policy for every path that sets a password.
  - `@semantask/types` exports `checkPasswordPolicy`, `passwordPolicyMessage`,
    `PASSWORD_MIN_LENGTH` (8) and `PASSWORD_MAX_BYTES` (72, bcrypt's limit).
    Length counts characters; the byte cap counts UTF-8 bytes. The password is
    checked as it will be hashed, without trimming. Whitespace-only counts as
    missing.
  - `@semantask/auth` exports `assertPasswordPolicy` and `PasswordPolicyError`.
    `registerService`, `verifyOtpAndRegisterService` (before the code is checked,
    so a refused password does not spend it) and `changePasswordService` enforce
    it.
  - `POST /api/auth/verify-otp` refuses a password that breaks the policy with 400
    before checking the code, and records `register_failed` / `weak_password`.
    `POST /api/auth/change-password` uses the same rule and messages.
  - The web register and account pages and the mobile register screen show the
    same rule. Signup now needs 8 characters instead of the UI's 6.
  - Existing accounts with shorter passwords can still log in.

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

- 4bb722c: Let users create a manual conversation task by pressing Enter in its title field while keeping the description field multiline.
- a888560: Log a warning, at most once a minute for each of the rate limiter and the user state cache, when either falls back because Upstash timed out or returned an error.
- a888560: Make the Upstash rate limiter fail fast. Each call now gets a 500ms timeout and no SDK retries, including the block check in `enforceAuthRateLimit`. A timeout or error falls back to the in-memory limiter, so a host that stops answering no longer allows requests without a limit or leaves auth requests waiting.
- a888560: Make the Upstash user state cache fail fast. Each call now gets a 500ms timeout and no SDK retries, so an unreachable host costs a cache miss instead of about 8.7s per authenticated request.
- 9cbf03d: Read the Board and dashboard flags per request on every workspace page.

  The workspace layouts of `/app`, `/account` and `/organizations` (and the
  other sections that render the workspace sidebar) were rendered statically, so
  `COORDINATION_BOARD` and `ORG_DASHBOARD` were read once at build time there,
  and the Board link appeared or disappeared as you moved between pages. Every
  layout that renders the sidebar is now rendered per request.

- Updated dependencies [f02921b]
- Updated dependencies [ccd54ff]
- Updated dependencies [bd3582f]
- Updated dependencies [9f2d2ef]
- Updated dependencies [ef9a0fe]
- Updated dependencies [c6680b1]
- Updated dependencies [f0ae583]
- Updated dependencies [2951358]
- Updated dependencies [0b88a83]
- Updated dependencies [bd3582f]
- Updated dependencies [97e79a3]
- Updated dependencies [d8f3e03]
- Updated dependencies [69a25f1]
- Updated dependencies [c244703]
  - @semantask/services@3.4.0
  - @semantask/types@2.3.0
  - @semantask/auth@3.1.0

## 5.2.1

### Patch Changes

- dc86cda: New conversations search a workspace-scoped directory instead of downloading every user.
- 6f8a55d: Worker Redis is `REDIS_URL` only (`UPSTASH_REDIS_REST_URL` is web REST, not ioredis). Boot warns once when only a dual-read alias is set; alias reads are unchanged.
- fc4cade: Bake remaining config cutovers: accept never enqueues execution, inbox always on, FSM authoritative, `TASK_TOOL_RBAC` default enforce, `TASK_PROMPT_GUARD` default monitor, drop `NEXT_PUBLIC_APP_URL` Docker ARG, and hard-cut dual-read aliases except `INTERNAL_SECRET`.
- 4a52da6: Drop unread leftovers from `env.sample` and Turbo `globalEnv`: `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `APP_NAME`, `EMAIL_SENDER_NAME`, `NEXT_PUBLIC_API_URL`.

  Keep SMTP / `EMAIL_USER` aliases and the Docker `NEXT_PUBLIC_APP_URL` ARG until a dedicated follow-up.

- 42dbcb4: Parse web and socket deploy knobs through typed config helpers without renaming env vars.

  SMTP still dual-reads `EMAIL_USER` / `EMAIL_PASS`. Client files keep `NEXT_PUBLIC_*` via a client-safe helper.

- e8752cf: Keep the conversation work panel coordination-first, wait for org membership before treating a workspace as personal, and stop members from fetching org-wide approval badges.
- e8752cf: Send newly created Google accounts through the existing onboarding wizard. Returning Google sign-ins still open the app.
- 45d3e43: Remove automatic step-up OTP challenges from normal session refresh and bootstrap. Access-token refresh rotates tokens without creating challenges; challenge UI/API and StepUpChallenge model are removed as dead code. Docs updated to the MVP session contract (silent refresh; login/register OTP remains account verification only).
- 43a0c6f: Patch Next.js 15.5.24, nodemailer 9.1.x, and transitive sharp / js-yaml / xmldom overrides so production audit is clear of known high and critical advisories.
- 293f039: ADR-005 S0.2 — default workspace `executionMode` (`suggest_only` | `require_approval` | `auto_execute`) with shadow→enforce flags.

  ### Added
  - `ExecutionMode` type and `OrganizationPolicy.executionMode` (+ updatedAt/By)
  - `getEffectiveExecutionMode` / `EXECUTION_MODE_ENFORCE` / `DEFAULT_EXECUTION_MODE` / `GRANDFATHER_AUTO_TENANTS`
  - Policy GET/PUT surfaces `executionMode`; logs `policy.execution_mode.changed`
  - Worker policy gate: enforce + `suggest_only` blocks tools (`EXECUTION_MODE_DENIED`); `require_approval` caps auto-execute; shadow logs; tool-executor fail-closed

- 293f039: ADR-005 S0.3 — language pass: Suggested work / Approval queue labels in task panel and admin (copy only).
- 2b614f9: Intent badge “Review suggestion” CTA deep-links to a read-only WorkSuggestion detail stub when a suggestion exists for the message.

  ### Added
  - Client helpers `listWorkSuggestions` / `getWorkSuggestion`
  - Conversation suggestion index (refresh on `message:semantic_updated`)
  - Intent badge CTA → `/work-suggestions/[id]` (no accept/dismiss)

- 78a9a0a: Expose WorkSuggestion create/get/list service and read-only APIs so proposed work can be fetched under conversation or org authz, without implying Task creation or tool execution.
- 7c10441: Feature-flagged `/inbox/approvals` product surface reusing the existing task-approvals API inside Work Inbox IA.
- 24955f9: Phase 2 PR5 — Explicit manager “Allow AI tools” / request-execution path, distinct from WorkSuggestion accept, reusing TaskAction approvals.
- 0e84316: Feature-flagged read-only `/inbox` Work Inbox (`WORK_INBOX_UI`) listing authorized WorkSuggestions with server-side pagination.
- 5bcff34: Phase 2 PR1 — Accept/dismiss/assign WorkSuggestion mutations create coordination Tasks without enqueueing execution (`ACCEPT_CREATES_EXECUTION=0` rail, `Task.suggestionId` linkage).
- 46ed62c: Phase 2 PR4 — Make Work Inbox suggestions actionable with Accept / Assign / Dismiss triage using existing mutation APIs.
- 3861d6e: Phase 3 PR1 — Additive Task `boardStatus` (`todo | doing | done`) with PATCH, work-board list API, and a feature-flagged `/inbox/board` (COORDINATION_BOARD default off). Accept creates coordination tasks in `todo` without enqueueing execution.
- b51ea39: Phase 3 PR2 — Bidirectional conversation ↔ suggestion ↔ task deep links via thin `/c/[id]` and `/tasks/[id]` pages over existing chat, inbox, and board surfaces.
- 8b85a51: Phase 3 PR4 — Close approval_pending notification gaps (proposal + worker), add absolute deep-link CTAs, and SMTP fallback for product notify (Resend preferred).
- 428d748: Phase 3 PR3 — Feature-flagged org coordination dashboard (`ORG_DASHBOARD` default off) with `GET /api/organizations/:id/work-summary` and `/inbox/dashboard` widgets for open work, aging approvals, and pending high-risk tools.
- 5b18ffa: Adopt TanStack Query on web for work inbox, execution approvals, and organizations server state.
- Updated dependencies [dc86cda]
- Updated dependencies [acb22ec]
- Updated dependencies [78ee072]
- Updated dependencies [073bdfd]
- Updated dependencies [f688f0c]
- Updated dependencies [a0d4e81]
- Updated dependencies [fc4cade]
- Updated dependencies [fc4cade]
- Updated dependencies [bc0f525]
- Updated dependencies [e8752cf]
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
  - @semantask/auth@3.0.2
  - @semantask/types@2.2.0
  - @semantask/observability@1.2.0

## 5.2.0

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

- 2a8828a: Enforce admin force-password-change via a persisted mustChangePassword flag: set on force, clear on password change, expose on login, and block refresh/Google OAuth until changed.
- Updated dependencies [2a8828a]
- Updated dependencies [c280792]
- Updated dependencies [44aa330]
- Updated dependencies [8cbc661]
- Updated dependencies [1cd1496]
  - @semantask/auth@3.0.1
  - @semantask/services@3.2.0

## 5.1.0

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

### Patch Changes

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
  - @semantask/observability@1.1.0

## 5.0.1

### Patch Changes

- Updated dependencies [4818bb5]
  - @semantask/services@3.0.1

## 5.0.0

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
  - @semantask/services@3.0.0
  - @semantask/auth@3.0.0

## 4.0.5

### Patch Changes

- 5eece69: Fix authentication and step-up flows:
  - @semantask/auth: Block token refresh while a session is step_up_pending so challenges stay valid through verification
  - @semantask/web: Reset auth bootstrap after login, register, and step-up completion
  - @semantask/web: Prevent duplicate refresh and OTP send requests that caused 429 rate limits
  - @semantask/web: Handle unauthenticated API calls without throwing after bootstrap

- 4a29cb5: Enhance execution lease management and task processing.
  - Added execution lease validation before task processing begins.
  - Improved handling of lease contention with a dedicated execution lease busy error.
  - Refined task action ID generation for more consistent task tracking.
  - Cleaned up task-related API code and removed unused imports.

- Updated dependencies [9040db3]
- Updated dependencies [072fafc]
- Updated dependencies [ac01b5e]
- Updated dependencies [5eece69]
- Updated dependencies [4a29cb5]
  - @semantask/auth@2.3.3
  - @semantask/services@2.0.3

## 4.0.4

### Patch Changes

- 51f6a45: Hardened realtime authorization and internal communication architecture across the platform. Refactored the socket server into a transport-only layer using secure internal web authorization bridges, centralized conversation/task ACL enforcement, server-resolved participant fan-out, and mandatory INTERNAL_SECRET validation. Added shared authorization services for REST and socket flows, removed client-trusted recipient authorization paths, restricted unsafe task status mutations, and improved overall security consistency for realtime messaging and task execution.
- Updated dependencies [51f6a45]
  - @semantask/services@2.0.2

## 4.0.3

### Patch Changes

- 5a2cba8: - Socket: register message:send handlers; broadcast online status on connect; remove duplicate join/leave handlers
  - Web: connect socket after login/register without reload; stop disconnecting on tab visibility changes
  - Mobile: reconnect on app foreground instead of disconnecting in background
  - Task worker: use @semantask/services package imports so production start resolves modules correctly
  - Root: Next 15.5.18 override, uuid 14, ESLint config baseDirectory for apps/web

## 4.0.2

### Patch Changes

- 6c57198: Fix socket auth and deployment flow for production by normalizing origins, enabling cross-subdomain auth cookies, and binding the socket server to the Render-injected port.
- Updated dependencies [6c57198]
  - @semantask/auth@2.3.2

## 4.0.1

### Patch Changes

- 67ff3ac: Publish dedicated chat-socket image with legacy compatibility aliases and add otp stepup-up flow in stepup challenge
- Updated dependencies [67ff3ac]
  - @semantask/auth@2.3.1

## 4.0.0

### Major Changes

- 8a4de46: Added task management across the stack, including shared task models/types, task APIs and socket events, a real-time task panel in the web app, and an outbox-driven worker for task intelligence and execution.

### Patch Changes

- Updated dependencies [8a4de46]
  - @semantask/services@2.0.0
  - @semantask/types@1.3.0

## 3.1.0

### Minor Changes

- 2c48736: Add Google OAuth auth-flow reliability fixes in auth and web, including monorepo env loading support, clearer callback failure handling, and improved login fallback behavior

### Patch Changes

- Updated dependencies [2c48736]
  - @semantask/auth@2.3.0
