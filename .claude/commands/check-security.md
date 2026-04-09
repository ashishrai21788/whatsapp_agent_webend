Security audit of the webhook pipeline and code execution system.

## Checks

### 1. Webhook signature verification
- Read `src/middleware/signatureVerifier.ts`
- Verify HMAC-SHA256 with `crypto.timingSafeEqual` (RULE-015)
- Check for timing attack vectors (no early returns before comparison)

### 2. Rate limiter integrity
- Read `src/middleware/rateLimiter.ts`
- Verify it cannot be bypassed by header manipulation
- Verify fails-open behavior is intentional and documented

### 3. Phone whitelist enforcement
- Read `src/api/messageHandler.ts`
- Verify whitelist check is FIRST (RULE-010)
- Verify no code path can skip the whitelist

### 4. Command injection in git operations
- Read `src/services/git/gitService.ts`
- Check branch names are sanitized (no shell metacharacters)
- Check commit messages are passed safely (no injection via issue text)
- Verify all shell commands use array args, not string interpolation

### 5. Claude Code execution isolation
- Read `src/services/claude/runner.ts`
- Verify minimal env is passed (RULE-004)
- Verify GITHUB_TOKEN, WHATSAPP_TOKEN, WHATSAPP_APP_SECRET are NOT in child env
- Check for any path traversal in workspace directory

### 6. Secret leakage
- Check that error messages sent to WhatsApp don't contain tokens/keys
- Check that PR bodies don't leak internal paths or secrets
- Check log output doesn't contain raw secrets

### 7. Input validation
- Check that issue text from WhatsApp is sanitized before use in prompts
- Check that button reply payloads are validated (only expected values accepted)

## Output
Report each check as PASS/WARN/FAIL with details and file:line references.
