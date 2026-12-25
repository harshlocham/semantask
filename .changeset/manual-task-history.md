---
"@semantask/web": patch
---

Show a task made by hand as created manually on its detail page.

With no actions yet, the Activity list fell back to "Suggestion created →
Accepted" even for a task that never had a suggestion, and the Source card
offered "View original message" for a task with no source message. A task
without a suggestion now reads "Created manually", and the link only shows
when there is a message to open.
