---
"@semantask/types": minor
"@semantask/db": minor
"@semantask/services": minor
"@semantask/task-worker": patch
"@semantask/web": minor
---

Let a paused agent run be answered and resumed. A manager answers the question
on the task page (`POST /api/tasks/:id/clarification`); the reply is stored on
`Task.clarification` and execution is re-enqueued through the normal policy and
approval gates. The worker now reads the stored reply instead of `pausedReason`
(which holds the question), passes it to the LLM in both loops, and unblocks the
persistent-loop step that asked.
