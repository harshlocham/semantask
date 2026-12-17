---
"@semantask/services": minor
"@semantask/task-worker": patch
"@semantask/web": patch
---

Fix the explicit "request execution" approval flow. The worker now settles each
request: it becomes the row a reviewer approves, or moves to `approved` or
`blocked` when policy decides, so a later request is no longer stuck as
`alreadyPending`. Each request gets its own idempotency and outbox keys. A
reviewer's approval now satisfies `approval_required`, so approved runs in
`require_approval` mode execute instead of asking for approval again. Under
`suggest_only`, an approved request is stopped before the agent run with a clear
reason, since tools cannot run in that mode; the unused mode-denial bypass is
removed.
The task's lifecycle state also moves to `failed` there, so the board no longer
shows an approved task as awaiting approval.
