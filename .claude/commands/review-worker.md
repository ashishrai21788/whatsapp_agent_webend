Deep review of the job worker for correctness, state management, and error handling.

## Focus Areas

### 1. RULE-005: Session persistence
- Read `src/workers/jobWorker.ts`
- For EVERY state change, verify `setSession()` is called:
  - BEFORE the state change (to persist intent)
  - AFTER the state change (to persist result)
- Flag any state transitions missing persistence

### 2. RULE-009: Cleanup on all exit paths
- Verify `cleanupJob()` is in every `finally` block
- Verify `activeStates` list is complete and correct
- Check that no early `return` bypasses the finally block

### 3. State machine integrity
- Verify all state transitions follow the documented state machine
- Check for impossible state transitions
- Verify no state can get "stuck" without a timeout or user action

### 4. Error handling
- Verify all errors set state to `failed` with a message
- Verify user is notified on every failure
- Check that partial work is cleaned up properly

### 5. Concurrency safety
- Check for race conditions between worker and messageHandler
- Verify session reads are fresh (not stale from job start)
- Check that cancel requests are handled mid-pipeline

## Output
List findings as:
- CRITICAL: Must fix (data loss, stuck states, missing cleanup)
- WARNING: Should fix (missing edge case, potential race)
- INFO: Suggestion (code clarity, logging improvement)
