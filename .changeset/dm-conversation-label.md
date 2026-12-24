---
"@semantask/web": patch
"@semantask/services": minor
---

Work pages name a direct conversation after the other person, like the
conversation list. They used the first participant, so people often saw their
own name. Someone who is not in the conversation sees both names.

`resolveConversationLabels`, `listWorkSuggestions`, `listWorkBoard`,
`getOrganizationWorkSummary` and `enrichTaskForProduct` now require the
viewer's id.
