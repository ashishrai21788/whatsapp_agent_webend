---
paths:
  - "src/services/claude/**/*.ts"
---

# Claude Code Runner Rules

## RULE-004: Blocklist Environment
- Claude CLI child process inherits the full process env with BLOCKED secrets stripped
- Blocked vars are defined in `src/services/claude/env.ts` (`buildClaudeEnv()`)
- NEVER pass: `CLAUDECODE`, `GITHUB_TOKEN`, `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, `REDIS_URL`, or other secrets
- Full env inheritance is required because Claude subscription auth uses macOS Keychain which needs system env vars
- When adding new secret env vars, add them to the `BLOCKED_VARS` set in `env.ts`
- The `buildClaudeEnv()` function has `// hook-exempt` for its single process.env access

## Execution
- Claude Code runs via CLI: `claude --print --output-format json --permission-mode bypassPermissions --max-turns N`
- Max turns controlled by `config.claudeMaxTurns` (default 25)
- Timeout controlled by `config.jobTimeoutMs` (default 300s)
- Working directory is the cloned repo path

## Output Parsing
- Claude CLI returns JSON envelope: `{ "type": "result", "subtype": "success", "result": "..." }`
- Parser must handle: valid JSON, markdown-wrapped JSON, malformed JSON, raw text
- Never crash on unexpected output — degrade gracefully to raw text

## Retry Logic
- Retry on: rate limit, timeout, ECONNRESET, HTTP 503/504/529, OAuth expired
- Max 3 attempts with exponential backoff (5s, 10s)
- Notify user on each retry attempt
- Non-retryable errors fail immediately

## Contextual Prompts
- When `PROJECT INTELLIGENCE REPORT` is in the prompt, use it directly — don't wrap in default template
- Enriched prompts include architecture, conventions, risk zones from the intelligence system
