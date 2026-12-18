---
"@semantask/task-worker": patch
---

Recover retries stranded by the old retry-scanner deadlock. Those tasks were
left `ready` with no outbox event, so nothing picked them up. The retry
scheduler now finds them (`lastRetryAt < nextRetryAt` while `ready`/`queued`)
and re-enqueues the lost retry event if it was due in the last 24 hours. Older
ones are logged as `retry.stranded_too_old` and left for a manager to request
again, so a stale task does not run its tools long after anyone expects it.
