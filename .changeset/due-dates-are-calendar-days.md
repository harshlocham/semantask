---
"@semantask/web": patch
"@semantask/services": minor
"@semantask/types": minor
"@semantask/task-worker": patch
"@semantask/db": patch
---

Due dates are calendar days.

- A task becomes overdue the day after its due day, by the viewer's own date.
  It used to be overdue from the first moment of that day. Overdue emails wait
  until the day has ended in every time zone.
- Everyone sees the same due day. Viewers west of UTC used to see the day before.
- "today", "tomorrow" and weekdays in a message are read from the date where the
  sender wrote it. `POST /api/messages` takes an optional `sentOn` (`YYYY-MM-DD`);
  if it is missing or invalid, the message's creation date in UTC is used.
- `GET /api/work-board` and `GET /api/organizations/:id/work-summary` take an
  optional `today` (`YYYY-MM-DD`), the viewer's date. Without it, a task becomes
  overdue once its due day has ended in every time zone.
- The suggestion page asks for a due date without a time, and any time of day
  sent as a task's `dueAt` is dropped.
