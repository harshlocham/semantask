---
"@semantask/web": patch
---

Read the Board and dashboard flags per request on every workspace page.

The workspace layouts of `/app`, `/account` and `/organizations` (and the
other sections that render the workspace sidebar) were rendered statically, so
`COORDINATION_BOARD` and `ORG_DASHBOARD` were read once at build time there,
and the Board link appeared or disappeared as you moved between pages. Every
layout that renders the sidebar is now rendered per request.
