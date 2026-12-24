---
"@semantask/web": patch
"@semantask/services": patch
---

Signing in as someone else in the same tab no longer shows the previous
person's data.

- Signing out clears the open chat, conversations, messages, tasks, suggestions
  and notifications. So does another account signing in. This includes the
  sign-out after a password change or after revoking every session.
- Messages queued offline are sent only for the account that wrote them. Other
  people's wait in the browser until they sign in again.
- `POST /api/messages` answers 409 when the request names a `senderId` other
  than the signed-in account. It used to save the message under the signed-in
  account's name.
- Requests still running when the account changes no longer put the previous
  person's data back.
- Logging out keeps you signed in and shows an error when the server refuses it.
  It used to show the login page while the session still worked.
- A notification with the same dedupe key as an earlier one replaces it in the
  tray.
