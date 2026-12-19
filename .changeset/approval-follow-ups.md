---
"@semantask/task-worker": patch
"@semantask/web": patch
---

Follow-ups to the approval and suggest_only work.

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
