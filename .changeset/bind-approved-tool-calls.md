---
"@semantask/task-worker": minor
"@semantask/web": patch
---

Run an approved single tool call exactly as approved. Approving a proposed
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
