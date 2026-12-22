---
"@semantask/web": patch
"@semantask/services": minor
---

Chat suggestion cards have a real review step.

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
