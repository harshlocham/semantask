---
"@semantask/web": patch
"@semantask/services": patch
---

Stop tasks from reading as pending approval forever.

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
