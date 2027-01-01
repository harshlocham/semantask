# mobile

## 3.0.1

### Patch Changes

- f0ae583: A failed login no longer reveals whether an account exists or a password was right.
  - `POST /api/auth/login` answers 401 `Invalid email or password` for an unknown
    email, a wrong password, an account without a password (Google sign-in only)
    and an account that is not active. These used to have their own messages, and
    403 or 400 for some.
  - Each of these failures runs one password comparison, so they take about as
    long as each other.
  - Any other failure, such as a database error, answers 500 `Login failed`
    instead of the internal error message.
  - The mobile app no longer tries to refresh a stored session when a login is
    refused.
  - `loginUser` throws `InvalidCredentialsError` for them. Its `reason` keeps the
    cause for the auth audit log.

- 97e79a3: One password policy for every path that sets a password.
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

## 3.0.0

### Major Changes

- fe46888: Rebrand from chat-app / @chat to Semantask / @semantask.
  - Product name: AgentMesh AI → Semantask
  - npm scope: @chat/_ → @semantask/_
  - Default MongoDB database: chat-app → semantask
  - VPS deploy path example: /opt/chat-app → /opt/semantask

  Breaking for anyone still importing @chat/\* or using the old DB/deploy paths.
  Existing Mongo data in `chat-app` is unchanged; update MONGODB_URI or migrate data.

## 2.1.1

### Patch Changes

- 5a2cba8: - Socket: register message:send handlers; broadcast online status on connect; remove duplicate join/leave handlers
  - Web: connect socket after login/register without reload; stop disconnecting on tab visibility changes
  - Mobile: reconnect on app foreground instead of disconnecting in background
  - Task worker: use @semantask/services package imports so production start resolves modules correctly
  - Root: Next 15.5.18 override, uuid 14, ESLint config baseDirectory for apps/web

## 2.1.0

### Minor Changes

- 8a4de46: Added task management across the stack, including shared task models/types, task APIs and socket events, a real-time task panel in the web app, and an outbox-driven worker for task intelligence and execution.

## 2.0.0

### Major Changes

- 3215a80: Enhanced mobile authentication and chat session management, and standardized monorepo build tooling across shared packages.
  - Added mobile auth support improvements and session flow hardening.
  - Added explicit build scripts/config for shared packages (auth, db, services, redis, types) to emit dist artifacts consistently.
  - Improved repository cleanup scripts with safer artifact cleanup and full-reset options.
  - Updated Turbo build outputs for better Next.js build caching behavior.
