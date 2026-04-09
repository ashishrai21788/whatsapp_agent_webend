Guide for adding a new session state to the state machine.

New state to add: $ARGUMENTS

## Checklist — Follow in order

### 1. Update SessionState type
- File: `src/services/session/sessionService.ts`
- Add the new state to the `SessionState` type union

### 2. Add state handler in messageHandler
- File: `src/api/messageHandler.ts`
- Add a `case` for the new state in `processWebhookAsync()`
- Define what user messages are valid in this state
- Define transitions out of this state

### 3. Add state transitions in worker
- File: `src/workers/jobWorker.ts`
- Add the state transition(s) that enter this state
- Ensure `setSession()` is called BEFORE and AFTER the transition (RULE-005)

### 4. Determine cleanup behavior
- If this is an "active" state where the repo dir must be preserved:
  - Add it to the `activeStates` array in `jobWorker.ts` finally block
  - Add it to cleanup protection in `src/cron/cleanup.ts`

### 5. Update status command
- File: `src/api/messageHandler.ts`
- Add a human-readable description for the `status` command output

### 6. Add WhatsApp message template (if needed)
- File: `src/services/whatsapp/whatsappService.ts`
- Add any new `MSG_*` template functions for messages sent in this state

### 7. Type-check
- Run `npx tsc --noEmit` to verify no type errors

### 8. Verify rules
- RULE-005: Session persisted before AND after state change
- RULE-009: cleanupJob() covers the new state's exit paths
