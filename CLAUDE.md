# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build & Run Commands

```bash
# Install dependencies
npm install

# Type-check (no emit)
npx tsc --noEmit

# Build (TypeScript → dist/)
npm run build

# Local development (requires Redis running)
docker-compose up redis -d
npm run worker &          # BullMQ job processor (separate process)
npm run dev &             # Express API server on port 3000

# Simulate a WhatsApp webhook locally
npm run simulate                            # default issue text
npm run simulate "describe the bug here"    # custom issue text

# Test scripts (each exits 0 on success)
npm run test:claude      # Claude CLI invocation test
npm run test:git         # Clone, branch, commit against configured repo
npm run test:whatsapp    # Send test message + interactive button via API

# Production (compiled JS — requires prior `npm run build`)
npm run start              # API server
npm run start:worker       # Worker process
docker-compose up -d       # Or: Redis + API + Worker via Docker
```

## Architecture

Two-process system: **API server** (`src/index.ts`) and **Worker** (`src/workers/jobWorker.ts`), connected via BullMQ queue backed by Redis. Repos are cloned to `/tmp/claude-jobs/{jobId}/`.

```
WhatsApp POST /webhook
  → signatureVerifier (HMAC-SHA256)
  → rateLimiter (Redis sliding window, read-only check)
  → handleWebhook: res.sendStatus(200) immediately, then async:
      → messageHandler routes by session state
      → enqueueJob() for new issues (rate counter incremented here, not on every message)
          → Worker picks up job (concurrency=2, rate=5/min, 7-step pipeline):
              triage → cloneRepo → projectIntelligence → [gate] → claudeCodeFix → build → PR
```

### State Machine (src/api/messageHandler.ts)

Session state drives all routing. States: `idle → job_submitted → analyzing_project → awaiting_understanding_confirm → claude_running → build_ready → awaiting_push_confirm → pushing → pr_created → idle`. The `failed` state supports `retry` or a new issue.

User-facing transitions:
- **awaiting_understanding_confirm**: user replies PROCEED (start fix) / DETAILS (full report) / CANCEL
- **awaiting_push_confirm**: user replies YES (push+PR) or NO (discard)
- **pr_created**: user taps Accept (merge) or Ignore (close PR)

### Two Intent Paths

The triage step classifies requests as **fix** or **query**:
- **Fix path**: Full 7-step pipeline (clone → analyze → fix → build → PR)
- **Query path**: Clone repo → run Claude in read-only mode → send plain text answer → cleanup. No branch, no build, no PR. Session returns to `idle` immediately after answering.

### Worker Re-entry via `continueFrom`

When a new/unknown project pauses at `awaiting_understanding_confirm`, the user's PROCEED reply in `messageHandler.ts` re-enqueues the job with `continueFrom: 'fix'`. The worker detects this flag and **skips** steps 1-3 (triage, clone, intelligence), jumping straight to the fixer step using the already-cloned repo and cached intelligence from the session.

### Key Types

```typescript
// src/queue/jobTypes.ts
type JobSource = 'whatsapp' | 'sentry' | 'github_issue';
type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
type Intent   = 'query' | 'fix';

interface AgentJobData {
  jobId: string; phone: string; issueText: string;
  source?: JobSource; severity?: Severity; intent?: Intent;
  continueFrom?: 'fix';   // Resume after understanding gate
}

// src/services/session/sessionService.ts
type SessionState =
  | 'idle' | 'job_submitted' | 'analyzing_project'
  | 'awaiting_understanding_confirm' | 'claude_running'
  | 'build_ready' | 'awaiting_push_confirm'
  | 'pushing' | 'pr_created' | 'failed';
```

### Key Modules

| Module | Responsibility |
|--------|---------------|
| `src/config/index.ts` | **Single source of truth** for all env vars. Only file that reads `process.env`. |
| `src/services/session/sessionService.ts` | Redis-backed session CRUD, keyed by phone number, 6h TTL |
| `src/services/claude/runner.ts` | Spawns Claude Code CLI on host with minimal env, parses JSON output |
| `src/services/claude/callClaude.ts` | Lightweight Claude API wrapper with retry (used by triage, reviewer, healer) |
| `src/services/claude/env.ts` | Builds safe child-process environment — inherits full env, blocks secrets via `BLOCKED_VARS` set |
| `src/services/intelligence/*` | Project intelligence: surfaceScan, deepAnalysis, profileCache, understandingReport |
| `src/services/git/gitService.ts` | Clone, branch, commit, push, PR create/merge/close via GitHub API |
| `src/services/git/autoMerge.ts` | Polls CI every 30s, auto-merges low-risk fixes on green |
| `src/services/whatsapp/whatsappService.ts` | All WhatsApp API calls + message templates. `sendMessage()` never throws. |
| `src/services/triage/severityClassifier.ts` | Intent (query vs fix) + Severity classification via Claude |
| `src/services/build/buildService.ts` | Multi-platform build detection & execution (Node, Python, Go, Rust, Gradle, Maven) |
| `src/services/cleanup.ts` | `cleanupJob()` — synchronous `fs.rmSync`, never throws, used in finally blocks |
| `src/agents/reviewerAgent.ts` | Second Claude reviews diffs for bugs/security/logic; triggers up to 2 retry cycles |
| `src/agents/buildHealer.ts` | On build failure: Claude reads errors + applies fix (up to 3 attempts) |
| `src/api/sentryWebhook.ts` | Auto-creates jobs from Sentry production errors (filters by level, routes to `config.adminPhone`) |
| `src/cron/cleanup.ts` | Runs every 30min: removes sessions >6h and temp dirs >6h |
| `src/utils/logger.ts` | Pino JSON structured logger |
| `src/utils/redis.ts` | Redis connection pool (ioredis) |

## Multi-Agent Verification Pipeline

The worker orchestrates three Claude-powered agents:
1. **Fixer** (`runner.ts`) — writes the code fix with full project intelligence context
2. **Reviewer** (`reviewerAgent.ts`) — validates diff for correctness, security, logic errors; can reject up to 2 times with feedback that gets appended to the fixer prompt for retry
3. **Build Healer** (`buildHealer.ts`) — on build failure, reads error output and applies fixes (up to 3 attempts) without reverting the original fix

High/Critical severity always requires reviewer pass. Low severity with ≤3 files changed may auto-push.

## Project Intelligence System

Multi-phase analysis before Claude runs, cached in Redis (7-day TTL):

| Phase | Module | Duration | What it does |
|-------|--------|----------|-------------|
| 1 | `surfaceScan.ts` | ~1s | Filesystem walk + git history + config detection |
| 2 | `projectIntelligence.ts` | ~5s | Dependency analysis, platform/framework/DB/test detection |
| 3-6 | `deepAnalysis.ts` | ~90s | Architecture, entry points, conventions, risk zones (via Claude) |
| Cache | `profileCache.ts` | instant | Smart invalidation: re-analyzes if >3 architectural files changed |

## Non-Negotiable Rules

These rules are enforced across the codebase. Detailed enforcement guidance lives in `.claude/rules/`. Verify after any change:

| Rule | Requirement | Where to verify |
|------|-------------|-----------------|
| RULE-004 | Claude CLI child process inherits full env with secrets **blocked** via `BLOCKED_VARS` set in `env.ts`. Never pass GITHUB_TOKEN, WHATSAPP_TOKEN, REDIS_URL. | `env.ts`, `runner.ts`, `callClaude.ts` |
| RULE-005 | Session persisted to Redis **before AND after** every state change | `jobWorker.ts`, `messageHandler.ts` |
| RULE-006 | `POST /webhook` returns 200 with **zero awaits** before `res.sendStatus(200)` | `messageHandler.ts:handleWebhook()` |
| RULE-007 | No `process.env` outside `src/config/index.ts` (exception: `env.ts` with `// hook-exempt` comment) | `grep -r "process.env\." src/ \| grep -v src/config \| grep -v hook-exempt` |
| RULE-009 | `cleanupJob()` called on ALL exit paths via try/finally; `finally` checks `activeStates` before deleting repo | `jobWorker.ts` |
| RULE-010 | Phone whitelist is THE FIRST CHECK in message processing | `messageHandler.ts:processWebhookAsync()` |
| RULE-012 | Long WhatsApp messages auto-split at 3500 chars with `[1/N]` pagination | `whatsappService.ts:splitMessage()` |
| RULE-013 | Rate limiter counts only job submissions, NOT help/status/cancel messages | `rateLimiter.ts`, `messageHandler.ts:incrementJobCount()` |
| RULE-015 | Webhook signature verified via `crypto.timingSafeEqual` — never `===` | `signatureVerifier.ts` |

## Timeout Reference

| Operation | Timeout | Constant location |
|-----------|---------|-------------------|
| GitHub API calls | 10s | `gitService.ts:GITHUB_API_TIMEOUT_MS` |
| WhatsApp API calls | 8s | `whatsappService.ts:WA_API_TIMEOUT_MS` |
| Claude Code CLI | 600s / 10min (configurable), max 25 turns | `config.jobTimeoutMs`, `config.claudeMaxTurns` |
| Build command | 3min | `buildService.ts:BUILD_TIMEOUT_MS` |
| Git clone | 2min | `gitService.ts:CLONE_TIMEOUT_MS` |
| Session TTL | 6h | `sessionService.ts` |
| Profile cache TTL | 7 days | `profileCache.ts` |

## Claude Code Execution

Claude Code runs directly on host via CLI (`claude --print --output-format json --permission-mode bypassPermissions --max-turns 25`). Child process receives env built by `src/services/claude/env.ts`: full system env inherited (macOS Keychain access for subscription auth) with `BLOCKED_VARS` stripped (GITHUB_TOKEN, WHATSAPP_TOKEN, REDIS_URL, CLAUDECODE session vars, etc.).

**Two auth modes** (configured in `src/config/index.ts`):
1. **Claude Subscription** (recommended): Leave `ANTHROPIC_API_KEY` empty, set `CLAUDE_AUTH_DIR=~/.claude`. Uses OAuth tokens from `claude login`. Requires full system env inheritance for macOS Keychain access.
2. **Anthropic API Key**: Set `ANTHROPIC_API_KEY` — passed directly to child process. `CLAUDE_AUTH_DIR` is ignored.

**Docker sandbox** (`docker/sandbox/Dockerfile`) exists as an alternative execution environment (non-root, `--network none --memory 1g --cpus 1`) but is **not used by the default host-based runner**. The `npm run test:claude` script validates this image.

## GitHub Token Scopes

Fine-grained PAT requires: **Contents** (read/write), **Pull requests** (read/write), **Metadata** (read-only).

## Error Handling Patterns

- `sendMessage()` **never throws** — catches errors, retries once on 5xx, logs failures. Safe to call in catch blocks.
- `cleanupJob()` **never throws** — synchronous `fs.rmSync`, errors swallowed and logged
- Worker uses **try/finally** — `finally` checks `activeStates` (`awaiting_understanding_confirm`, `awaiting_push_confirm`, `pushing`, `pr_created`) before cleanup to preserve repo dirs for pending user actions
- Rate limiter **fails open** — if Redis is down, requests are allowed through
- PR creation handles **422** — looks up existing PR on the same branch
- Push failure keeps state at `awaiting_push_confirm` so user can retry with YES

## Middleware Chain (POST /webhook)

`signatureVerifier` → `rateLimiter` → `handleWebhook`

Rate limiter sends `res.sendStatus(200)` and returns without calling `next()` when limit exceeded — this blocks `handleWebhook` from running while satisfying WhatsApp's response requirement.

## Key Design Decisions

- **Single BullMQ call per job, no queue-level retry** — worker handles all errors internally to prevent duplicate messages and wasted API credits. Retry is per-step, not per-job.
- **Session-based state machine over Redis** — survives server restarts; 6h TTL prevents zombie sessions.
- **Contextual prompts** — Claude receives full project intelligence (architecture, conventions, risk zones) before fixing, reducing hallucination.
- **Auto-merge for low-risk** — LOW severity + ≤3 files + CI green → merged without human intervention.
- **Blocklist env strategy** — `env.ts` inherits full process env and blocks specific secrets, rather than allowlisting. This preserves macOS Keychain access needed for subscription auth. When adding new secret env vars, add them to `BLOCKED_VARS` in `env.ts`.

## Claude Code Tooling (`.claude/`)

Development-time rules, commands, and hooks live in `.claude/`:

**Rules** (`.claude/rules/`) — auto-loaded context files that enforce conventions:
`config.md`, `security.md`, `session.md`, `whatsapp.md`, `worker.md`, `claude-runner.md`, `git.md`

**Slash commands** (`.claude/commands/`) — project-specific workflows invoked via `/command-name`:
`verify-rules`, `typecheck`, `check-env-leak`, `check-security`, `review-worker`, `debug-pipeline`, `simulate`, `add-state`, `add-message-template`

**Hooks** (`.claude/hooks/`) — shell scripts triggered on file edits:
- `check-env-leak.sh` — blocks `process.env` outside `src/config/index.ts`; skips lines with `// hook-exempt` (RULE-007)
- `protect-critical-files.sh` — warns on edits to `signatureVerifier.ts`, `rateLimiter.ts`, `config/index.ts` (warn-only, does not block)
- `typecheck.sh` — runs `npx tsc --noEmit` after `.ts` file edits
