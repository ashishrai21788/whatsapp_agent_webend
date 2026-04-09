---
paths:
  - "src/middleware/**/*.ts"
---

# Middleware Security Rules

## RULE-015: Signature Verification (`signatureVerifier.ts`)
- MUST use `crypto.timingSafeEqual()` for HMAC comparison — never `===`
- Compute HMAC-SHA256 of the raw request body with `WHATSAPP_APP_SECRET`
- Read signature from `X-Hub-Signature-256` header
- Return 401 immediately if header is missing or invalid
- Never log the expected signature or the app secret

## RULE-013: Rate Limiter (`rateLimiter.ts`)
- Rate counter increments only on job submissions, NOT on help/status/cancel
- Uses Redis sorted set with sliding window per phone number
- Must fail open — if Redis is down, allow requests through
- When rate limit exceeded: send `res.sendStatus(200)` (satisfy WhatsApp) + notify user + do NOT call `next()`
- Never expose rate limit internals in user-facing messages

## General Middleware Rules
- Middleware chain order: `signatureVerifier` -> `rateLimiter` -> `handleWebhook`
- Never reorder this chain — signature must be verified before any processing
- Never add middleware that performs async work before `res.sendStatus(200)` in the webhook handler
- All middleware must handle errors gracefully — a middleware crash blocks all webhooks
