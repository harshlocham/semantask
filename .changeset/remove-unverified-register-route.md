---
"@semantask/web": patch
---

Remove `POST /api/auth/register`. It created a verified, active account and
signed it in without checking the email OTP or any password rule, so anyone
could register an address they don't own. No client called it: signup goes
through `POST /api/auth/sendOtp` and `POST /api/auth/verify-otp`, which is
unchanged. A request to the old path now gets a 404.
