---
"@semantask/web": patch
---

Name the task and the conversation on each approval card.

Cards in the Approvals inbox linked to "Open task" and "Open conversation",
and the admin approval queue showed raw ids, so several pending requests could
not be told apart without opening each one. `GET /api/task-approvals` now
returns `taskTitle` and `conversationLabel`, and both pages show them. The
response no longer carries the stored `patch` or the `idempotencyKey`, which
only the server uses: it returns `agentRun` and `policyReasons`, the two things
the cards read from the patch.
