---
paths:
  - "src/services/whatsapp/**/*.ts"
---

# WhatsApp Service Rules

## Never-Throw Pattern
- `sendMessage()` must NEVER throw — all errors caught, logged, and swallowed
- This is critical because `sendMessage()` is called in catch blocks throughout the codebase
- If adding new WhatsApp API functions, follow the same never-throw pattern
- Retry once on 5xx errors after 2s delay, then give up silently

## RULE-012: Message Splitting
- Long messages auto-split at 3500 chars (WhatsApp limit is 4096)
- Split at newlines first, then spaces, then hard-break
- Add `[1/N]` pagination headers for multi-part messages
- 300ms delay between chunks for delivery order

## Message Templates
- All `MSG_*` functions must return strings, not send messages
- Keep messages under 3500 chars when possible
- Use WhatsApp markdown: `*bold*`, `_italic_`, `` `code` ``
- End interactive messages with clear action instructions

## API Timeout
- WhatsApp API timeout is 8s (`WA_API_TIMEOUT_MS`)
- Never increase this — WhatsApp's servers are fast, longer means something is wrong

## Interactive Messages
- Button payloads must be short identifiers (YES, NO, ACCEPT, IGNORE, PROCEED, CANCEL)
- Always validate button reply payloads — don't trust arbitrary input
