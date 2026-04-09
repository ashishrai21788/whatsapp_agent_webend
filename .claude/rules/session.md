---
paths:
  - "src/services/session/**/*.ts"
---

# Session Service Rules

## Redis Persistence
- Sessions keyed by phone number: `session:{phone}`
- TTL: 6 hours (auto-expire in Redis)
- `setSession()` merges partial updates with existing session — never overwrites entirely
- `getSession()` returns `null` for missing sessions — callers must handle this

## RULE-005 Enforcement
- Every consumer of `setSession()` must call it BEFORE and AFTER state changes
- This rule is enforced in `jobWorker.ts` and `messageHandler.ts`, not in this service
- This service provides the primitives — callers enforce the pattern

## Session Interface
- All new fields must be optional (backward-compatible with existing sessions)
- Use `?` for optional fields — never add required fields to an active session format
- Timestamps (`createdAt`, `updatedAt`) are always set automatically

## Cleanup
- `clearSession()` deletes the session from Redis entirely
- `getAllSessionKeys()` is used by cron cleanup — must be efficient (SCAN, not KEYS)
- Stale sessions (>6h) are cleaned by cron, not by the session service itself

## Concurrency
- Redis operations are atomic per key — no explicit locking needed
- However, read-modify-write patterns can race between worker and messageHandler
- Always read fresh state before making decisions — don't cache session objects
