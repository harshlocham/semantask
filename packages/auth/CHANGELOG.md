# @semantask/auth

## 3.1.0

### Minor Changes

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

- 0b88a83: Limit email OTP guessing at signup.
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

### Patch Changes

- Updated dependencies [ccd54ff]
- Updated dependencies [ef9a0fe]
- Updated dependencies [97e79a3]
  - @semantask/types@2.3.0

## 3.0.2

### Patch Changes

- e8752cf: Send newly created Google accounts through the existing onboarding wizard. Returning Google sign-ins still open the app.
- 45d3e43: Remove automatic step-up OTP challenges from normal session refresh and bootstrap. Access-token refresh rotates tokens without creating challenges; challenge UI/API and StepUpChallenge model are removed as dead code. Docs updated to the MVP session contract (silent refresh; login/register OTP remains account verification only).

## 3.0.1

### Patch Changes

- 2a8828a: Enforce admin force-password-change via a persisted mustChangePassword flag: set on force, clear on password change, expose on login, and block refresh/Google OAuth until changed.
- 8cbc661: Make step-up "Challenge expired" errors reachable, and create OTP-method challenges for Google-only / passwordless accounts on refresh drift.
- 1cd1496: Revoke password step-up sessions on non-retryable user-state failures (missing user, inactive account, password auth unavailable), while keeping the session pending for incorrect-password retries.

## 3.0.0

### Major Changes

- fe46888: Rebrand from chat-app / @chat to Semantask / @semantask.
  - Product name: AgentMesh AI → Semantask
  - npm scope: @chat/_ → @semantask/_
  - Default MongoDB database: chat-app → semantask
  - VPS deploy path example: /opt/chat-app → /opt/semantask

  Breaking for anyone still importing @chat/\* or using the old DB/deploy paths.
  Existing Mongo data in `chat-app` is unchanged; update MONGODB_URI or migrate data.

## 2.3.3

### Patch Changes

- 9040db3: - Added markSessionStepUpPending function to manage session state during step-up authentication.
  - Updated session model to include state field with values "active" and "step_up_pending".
  - Modified refresh and step-up services to handle session state transitions appropriately.
  - Ensured session state is restored to "active" upon successful token rotation.
- ac01b5e: Significantly expand auth test coverage with new integration and E2E suites covering login, refresh, token revocation, password management, step-up authentication, OAuth flows, and auth lifecycle scenarios. Add reusable testing infrastructure and factories for future auth testing.
- 5eece69: Fix authentication and step-up flows:
  - @semantask/auth: Block token refresh while a session is step_up_pending so challenges stay valid through verification
  - @semantask/web: Reset auth bootstrap after login, register, and step-up completion
  - @semantask/web: Prevent duplicate refresh and OTP send requests that caused 429 rate limits
  - @semantask/web: Handle unauthenticated API calls without throwing after bootstrap

## 2.3.2

### Patch Changes

- 6c57198: Fix socket auth and deployment flow for production by normalizing origins, enabling cross-subdomain auth cookies, and binding the socket server to the Render-injected port.

## 2.3.1

### Patch Changes

- 67ff3ac: Publish dedicated chat-socket image with legacy compatibility aliases and add otp stepup-up flow in stepup challenge

## 2.3.0

### Minor Changes

- 2c48736: Add Google OAuth auth-flow reliability fixes in auth and web, including monorepo env loading support, clearer callback failure handling, and improved login fallback behavior

## 2.2.0

### Minor Changes

- e396e5f: Fix realtime message delivery and auth infrastructure

## 2.1.0

### Minor Changes

- 3215a80: Enhanced mobile authentication and chat session management, and standardized monorepo build tooling across shared packages.
  - Added mobile auth support improvements and session flow hardening.
  - Added explicit build scripts/config for shared packages (auth, db, services, redis, types) to emit dist artifacts consistently.
  - Improved repository cleanup scripts with safer artifact cleanup and full-reset options.
  - Updated Turbo build outputs for better Next.js build caching behavior.

## 2.0.3

### Patch Changes

- 86f8cfe: Refactor CI/CD to use Changesets-native package tags for deployment
  - Removed root `v*` tag creation logic from release workflow
  - Updated deploy workflow to trigger on Changesets tags (`@semantask/services@*`)
  - Implemented strict tag parsing and validation
  - Added package-specific deployment gating
  - Improved Docker tagging and metadata extraction
  - Enforced PAT usage for reliable workflow chaining

## 2.0.2

### Patch Changes

- 86f8cfe: Fix release workflow to create root version tags for deploy trigger
  - **release.yml**: Add step to create root repository version tag (v\*) based on highest package version
  - **deploy.yml compatibility**: Root v\* tags now enable proper deployment workflow triggering
  - This resolves the issue where release workflow created only package-scoped tags but deploy workflow needed root tags

## 2.0.1

### Patch Changes

- 3b307d2: Fix CI/CD release and deployment pipeline configuration
  - **release.yml**: Fix publish step to actually create git tags using `npx changeset tag` instead of echo fallback
  - **release.yml**: Add robust token fallback (`CHANGESETS_GITHUB_TOKEN || GITHUB_TOKEN`) for private repo releases
  - **deploy.yml**: Relax actor gate to allow repository owner to trigger deployments from token-based releases
  - **deploy.yml**: Add comprehensive deployment provenance validation (semver format, commit ancestry, GitHub Release verification)
  - **deploy.yml**: Add timeout configurations and improve error handling for staging/production builds

  These fixes ensure the automated release pipeline correctly creates version tags and the deployment workflow is properly triggered, enabling end-to-end CI/CD automation for the monorepo.

## 2.0.0

### Major Changes

- c5b8b6c: Migrate authentication to JWT with stronger session controls and security hardening.
  - Replace legacy auth flow with access/refresh JWT tokens and server-backed session validation.
  - Add tokenVersion-based global session invalidation for emergency token revocation.
  - Harden login, refresh, logout, and logout-all flows with stricter validation and invalidation behavior.
  - Update user schema for mixed provider accounts, including OAuth-only users with optional password.
  - Apply OAuth/provider-linking and auth-route security hardening to close identified edge cases.
