---
"@semantask/web": patch
---

Stop the conversation filters from firing a refused request on every keystroke.

- The inbox, work board, approvals inbox, and admin approval queue each had a
  free-text conversation id filter that sent a request with whatever was typed
  so far. Every partial id came back 403 (or 500 on the approval endpoints).
  The filters now send a conversation id only once it is complete (24 hex
  characters) or cleared, keep the last applied filter while you edit, and
  show a hint until the id is complete.
- When a complete id is refused, the inbox and board now say "You don't have
  access to that conversation, or it doesn't exist." instead of "Forbidden".
- `GET /api/task-approvals` now answers 400 for a malformed `conversationId`
  before any lookup or access check. It used to pass it to
  `Conversation.findById`, which threw and returned a 500. An empty
  `conversationId` is treated as absent.
