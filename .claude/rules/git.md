---
paths:
  - "src/services/git/**/*.ts"
---

# Git & GitHub Service Rules

## Timeouts
- All GitHub API calls: 10s (`GITHUB_API_TIMEOUT_MS`)
- Git clone: 2min (`CLONE_TIMEOUT_MS`)
- Never increase these without documenting why

## Branch Naming
- Format: `fix/agent-{jobId}`
- Branch names must be sanitized — no shell metacharacters from user input
- Never use issue text directly in branch names

## Commit Format
```
fix: {summary from Claude}

Author: WhatsApp Agent <whatsapp-agent@bot.local>
```

## Error Handling
- PR creation must handle HTTP 422 (PR already exists) — look up existing PR on same branch
- Push failure must keep state at `awaiting_push_confirm` so user can retry with YES
- Clone failure should report clearly — common causes: token expired, repo not found, network
- All GitHub API errors should be caught and produce user-friendly messages

## Security
- Never interpolate user input (issue text) into shell commands
- Use array arguments for git commands, not string concatenation
- Commit messages must be passed safely — sanitize or escape if needed
- Never log the GITHUB_TOKEN
