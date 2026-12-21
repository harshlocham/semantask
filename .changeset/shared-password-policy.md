---
"@semantask/types": minor
"@semantask/auth": minor
"@semantask/web": patch
"mobile": patch
---

One password policy for every path that sets a password.

- `@semantask/types` exports `checkPasswordPolicy`, `passwordPolicyMessage`,
  `PASSWORD_MIN_LENGTH` (8) and `PASSWORD_MAX_BYTES` (72, bcrypt's limit).
  Length counts characters; the byte cap counts UTF-8 bytes. The password is
  checked as it will be hashed, without trimming. Whitespace-only counts as
  missing.
- `@semantask/auth` exports `assertPasswordPolicy` and `PasswordPolicyError`.
  `registerService`, `verifyOtpAndRegisterService` (before the code is checked,
  so a refused password does not spend it) and `changePasswordService` enforce
  it.
- `POST /api/auth/verify-otp` refuses a password that breaks the policy with 400
  before checking the code, and records `register_failed` / `weak_password`.
  `POST /api/auth/change-password` uses the same rule and messages.
- The web register and account pages and the mobile register screen show the
  same rule. Signup now needs 8 characters instead of the UI's 6.
- Existing accounts with shorter passwords can still log in.
