# semantask

## 2.0.14

### Patch Changes

- Workspace release: @semantask/auth, @semantask/db, @semantask/services, @semantask/socket, @semantask/task-worker, @semantask/types, @semantask/web, mobile (see package changelogs for details)

## 2.0.13

### Patch Changes

- Workspace release: @semantask/auth, @semantask/db, @semantask/observability, @semantask/services, @semantask/socket, @semantask/task-worker, @semantask/types, @semantask/web (see package changelogs for details)

## 2.0.12

### Patch Changes

- Workspace release: @semantask/auth, @semantask/db, @semantask/services, @semantask/socket, @semantask/task-worker, @semantask/web (see package changelogs for details)

## 2.0.11

### Patch Changes

- Workspace release: @semantask/db, @semantask/observability, @semantask/redis, @semantask/services, @semantask/socket, @semantask/task-worker, @semantask/types, @semantask/web (see package changelogs for details)

## 2.0.10

### Patch Changes

- Workspace release: @semantask/services, @semantask/task-worker, @semantask/web (see package changelogs for details)

## 2.0.9

### Patch Changes

- Workspace release: @semantask/auth, @semantask/db, @semantask/redis, @semantask/services, @semantask/socket, @semantask/task-worker, @semantask/types, @semantask/web, mobile (see package changelogs for details)

## 2.0.8

### Patch Changes

- 51f6a45: Hardened realtime authorization and internal communication architecture across the platform. Refactored the socket server into a transport-only layer using secure internal web authorization bridges, centralized conversation/task ACL enforcement, server-resolved participant fan-out, and mandatory INTERNAL_SECRET validation. Added shared authorization services for REST and socket flows, removed client-trusted recipient authorization paths, restricted unsafe task status mutations, and improved overall security consistency for realtime messaging and task execution.

## 2.0.7

### Patch Changes

- 5a2cba8: - Socket: register message:send handlers; broadcast online status on connect; remove duplicate join/leave handlers
  - Web: connect socket after login/register without reload; stop disconnecting on tab visibility changes
  - Mobile: reconnect on app foreground instead of disconnecting in background
  - Task worker: use @semantask/services package imports so production start resolves modules correctly
  - Root: Next 15.5.18 override, uuid 14, ESLint config baseDirectory for apps/web

## 2.0.6

### Patch Changes

- 8e3ed9a: Introduce LLM provider abstraction: pluggable providers, shared interfaces, and cleaner configuration.

## 2.0.5

### Patch Changes

- 6c57198: Fix socket auth and deployment flow for production by normalizing origins, enabling cross-subdomain auth cookies, and binding the socket server to the Render-injected port.

## 2.0.4

### Patch Changes

- 5fb4167: fix socket production connection issue

## 2.0.3

### Patch Changes

- dc73990: task-worker: unify LLM boundary, preserve step IO, add self-heal and clarification flows; redact policy decisions and improve execution updates

## 2.0.2

### Patch Changes

- e3ad385: The system has been fully implemented to support multi-step execution with strict safety and hallucination prevention.d it can self-heal a failed tool execution by asking the LLM for a corrected decision before falling back to normal retry behavior. The planner now preserves step input/output from LLM plans and explicitly asks for template-ready step context

## 2.0.1

### Patch Changes

- 67ff3ac: Publish dedicated chat-socket image with legacy compatibility aliases and add otp stepup-up flow in stepup challenge

## 2.0.0

### Major Changes

- 8a4de46: Added task management across the stack, including shared task models/types, task APIs and socket events, a real-time task panel in the web app, and an outbox-driven worker for task intelligence and execution.

### Patch Changes

- Bump root package version to publish release metadata.
