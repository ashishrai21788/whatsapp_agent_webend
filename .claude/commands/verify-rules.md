Verify all non-negotiable rules in the codebase. Report PASS/FAIL for each with file:line references.

## Rules to Check

### RULE-004: Claude Code minimal env
- Read `src/services/claude/runner.ts` and `src/services/claude/callClaude.ts`
- Verify child process receives only minimal env (PATH, HOME, LANG, CLAUDE_CONFIG_DIR, ANTHROPIC_API_KEY)
- Verify GITHUB_TOKEN, WHATSAPP_TOKEN, and other secrets are NOT passed

### RULE-005: Session persistence before AND after state changes
- Read `src/workers/jobWorker.ts` and `src/api/messageHandler.ts`
- Verify every `state:` assignment has a `setSession()` call before AND after

### RULE-006: Zero awaits before res.sendStatus(200)
- Read `src/api/messageHandler.ts`, find `handleWebhook()`
- Verify `res.sendStatus(200)` is called with zero `await` statements before it

### RULE-007: No process.env outside config
- Run: `grep -rn "process.env\." src/ --include="*.ts" | grep -v "src/config/"`
- Must return empty (except PATH/HOME/LANG for child spawns)

### RULE-009: cleanupJob on ALL exit paths
- Read `src/workers/jobWorker.ts`
- Verify `cleanupJob()` is called in every `finally` block

### RULE-010: Phone whitelist is FIRST check
- Read `src/api/messageHandler.ts`, find `processWebhookAsync()`
- Verify phone whitelist check is the very first validation

### RULE-012: Message auto-split at 3500 chars
- Read `src/services/whatsapp/whatsappService.ts`
- Verify `splitMessage()` exists and splits at 3500 chars with `[1/N]` pagination

### RULE-013: Rate limiter counts only job submissions
- Read `src/middleware/rateLimiter.ts` and `src/api/messageHandler.ts`
- Verify rate counter is incremented only on job enqueue, not on help/status/cancel

### RULE-015: Timing-safe signature verification
- Read `src/middleware/signatureVerifier.ts`
- Verify `crypto.timingSafeEqual` is used for HMAC comparison

## Output Format

```
RULE-004: [PASS/FAIL] — {detail}
RULE-005: [PASS/FAIL] — {detail}
RULE-006: [PASS/FAIL] — {detail}
RULE-007: [PASS/FAIL] — {detail}
RULE-009: [PASS/FAIL] — {detail}
RULE-010: [PASS/FAIL] — {detail}
RULE-012: [PASS/FAIL] — {detail}
RULE-013: [PASS/FAIL] — {detail}
RULE-015: [PASS/FAIL] — {detail}
```
