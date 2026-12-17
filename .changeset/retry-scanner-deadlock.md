---
"@semantask/task-worker": patch
---

Fix lost retries on a replica set. The retry scanner claimed a due task inside a
transaction, then saved the task's FSM state outside it. That save waited on the
transaction's lock until MongoDB aborted the transaction, so the retry's outbox
event was rolled back and the task stayed `ready` with nothing to run it. The
FSM write now joins the transaction, and the retry's audit row is written after
the commit, so rows left by earlier aborted scans no longer block a retry.
