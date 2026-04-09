---
paths:
  - "src/workers/**/*.ts"
---

# Worker Rules

## RULE-005: Session Persistence
- Call `setSession()` BEFORE every state change (persist intent)
- Call `setSession()` AFTER every state change (persist result)
- Never change `session.state` without a corresponding `setSession()` call
- Read fresh session state with `getSession()` before acting on it — avoid stale reads

## RULE-009: Cleanup on ALL Exit Paths
- Every `try` block MUST have a `finally` that calls `cleanupJob(jobId, log)`
- The `finally` block must check `activeStates` before cleaning up:
  - `awaiting_understanding_confirm`, `awaiting_push_confirm`, `pushing`, `pr_created` preserve the repo dir
- Never add an early `return` that bypasses the `finally` block

## State Machine Integrity
- Only transition to states defined in the state machine (see CLAUDE.md)
- Every state must have a way to reach `idle` or `failed` — no stuck states
- The `failed` state must always notify the user via `sendMessage()`
- Cancel requests from the user must be honored mid-pipeline

## Error Handling
- Catch errors and set state to `failed` with a descriptive message
- Always notify the user on failure — silent failures are bugs
- Use `sendMessage()` which never throws — safe in catch blocks
