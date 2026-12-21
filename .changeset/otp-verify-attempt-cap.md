---
"@semantask/auth": minor
"@semantask/db": patch
"@semantask/web": patch
---

Limit email OTP guessing at signup.

- Each emailed code allows 5 guesses (`OTP_MAX_ATTEMPTS`). Every guess claims an
  attempt atomically before the code is compared, so parallel guesses each use
  one. The guess that reaches the cap deletes the code, and a new one must be
  requested. `verifyEmailOtpService` throws `OtpAttemptsExceededError` in that
  case. Codes issued before this release have no `attempts` field and are
  counted from zero.
- `POST /api/auth/verify-otp` is rate-limited per IP and per email with the
  `register` limits (3 per minute, with escalating backoff). It answers 429 when
  rate-limited or when the code's attempts are used up, and records a
  `register_failed` auth event for both.
- The `Otp` model has a new `attempts` field (default 0).
