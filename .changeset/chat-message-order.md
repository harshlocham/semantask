---
"@semantask/web": patch
---

Keep a chat's messages in order, oldest first.

A message that arrived before you opened a chat was shown above the older ones,
and messages missed while disconnected could load below newer ones. Messages
waiting to be sent now stay at the bottom until the server saves them.
