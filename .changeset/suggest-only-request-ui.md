---
"@semantask/services": minor
"@semantask/web": patch
---

Stop offering AI tool execution in suggest_only workspaces. Under suggest_only
an approved request is stopped before it runs, so a request could only end in a
block. `requestTaskExecution` now refuses it with a `ConflictError` (409) before
creating a request row, and the new `getTaskExecutionRequestAvailability`,
served at `GET /api/tasks/:id/request-execution`, reports the task's execution
mode. The work inbox, suggestion detail, chat suggestion card, and the task
detail Retry button use it to disable the action and say why.
