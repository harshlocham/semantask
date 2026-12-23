---
"@semantask/auth": minor
"@semantask/web": patch
"mobile": patch
---

A failed login no longer reveals whether an account exists or a password was right.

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
