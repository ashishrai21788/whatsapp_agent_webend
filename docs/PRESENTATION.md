# WhatsApp Claude Agent — Comprehensive Overview

> An AI-powered code automation system that accepts bug reports and feature requests via WhatsApp, autonomously fixes code using Claude AI, and delivers production-ready Pull Requests — all through a conversational interface.

---

## Table of Contents

1. [System Overview](#1-system-overview)
2. [Architecture](#2-architecture)
3. [The 7-Step Pipeline](#3-the-7-step-pipeline)
4. [State Machine & User Interaction](#4-state-machine--user-interaction)
5. [Project Intelligence System](#5-project-intelligence-system)
6. [Multi-Agent Verification](#6-multi-agent-verification)
7. [Self-Healing Build System](#7-self-healing-build-system)
8. [Auto-Merge & CI Monitoring](#8-auto-merge--ci-monitoring)
9. [Triage & Intent Detection](#9-triage--intent-detection)
10. [Token & Cost Tracking](#10-token--cost-tracking)
11. [Job History & Analytics](#11-job-history--analytics)
12. [Security & Safety](#12-security--safety)
13. [External Integrations](#13-external-integrations)
14. [WhatsApp Commands Reference](#14-whatsapp-commands-reference)
15. [Configuration Reference](#15-configuration-reference)
16. [Technology Stack](#16-technology-stack)
17. [Deployment Modes](#17-deployment-modes)

---

## 1. System Overview

### What It Does

A developer sends a message to a WhatsApp number:

> *"The login button on the dashboard is showing the wrong color — it should be blue (#0066FF) not green"*

The system then:
1. **Triages** the request (severity: LOW, intent: fix)
2. **Clones** the repository and creates a feature branch
3. **Analyzes** the entire project (architecture, conventions, risk zones)
4. **Shows an understanding report** and waits for developer approval
5. **Fixes** the code using Claude AI with full project context
6. **Reviews** the fix with a second Claude instance (catches bugs, security issues)
7. **Builds** the project with self-healing (auto-fixes build errors up to 3 times)
8. **Creates a Pull Request** or auto-merges low-risk fixes

The developer can review, approve, or reject — all from WhatsApp.

### Two Intent Paths

| Path | Trigger | Flow | Example |
|------|---------|------|---------|
| **Fix** | Code change needed | Full 7-step pipeline → PR | "Fix the login bug" |
| **Query** | Information request | Clone → Claude reads code → plain text answer | "What color is the login button?" |

---

## 2. Architecture

### Two-Process Design

```
┌──────────────────────────────────────────────────────────┐
│                     API SERVER                            │
│                   (src/index.ts)                          │
│                                                          │
│  POST /webhook ──→ Signature Verify ──→ Rate Limiter     │
│       │                                                   │
│       └──→ Message Handler (state machine routing)        │
│             │                                             │
│             ├── /help, /status, /cancel, /history, etc.   │
│             ├── PROCEED / CANCEL / YES / NO / ACCEPT      │
│             └── New issue → enqueueJob()                  │
│                              │                            │
│  POST /sentry-webhook ───────┤                            │
│                              ▼                            │
│                     ┌──────────────┐                      │
│                     │  BullMQ Queue │                     │
│                     │   (Redis)     │                     │
│                     └──────┬───────┘                      │
└────────────────────────────┼──────────────────────────────┘
                             │
┌────────────────────────────┼──────────────────────────────┐
│                     WORKER PROCESS                         │
│              (src/workers/jobWorker.ts)                    │
│                            │                              │
│    ┌───────────────────────▼──────────────────────────┐   │
│    │              7-STEP PIPELINE                      │   │
│    │                                                   │   │
│    │  1. Triage (intent + severity)                    │   │
│    │  2. Clone repo + create branch                    │   │
│    │  3. Project Intelligence (4-phase analysis)       │   │
│    │  4. Understanding Gate (user approval)            │   │
│    │  5. Claude Code Fix + Reviewer Agent              │   │
│    │  6. Self-Healing Build                            │   │
│    │  7. Push + PR / Auto-merge                        │   │
│    └──────────────────────────────────────────────────┘   │
│                                                           │
│    Concurrency: 2 jobs │ Rate: 5 jobs/min                 │
└───────────────────────────────────────────────────────────┘
```

### Data Stores

| Store | Purpose | TTL |
|-------|---------|-----|
| **Redis** | Session state, job queue, rate limits, profile cache | Sessions: 6h, Profiles: 7 days |
| **SQLite** | Permanent job history, token usage, analytics | Permanent |

---

## 3. The 7-Step Pipeline

### Step 1: Triage & Intent Detection
```
User message → Claude classifies:
  ├── Intent: "query" or "fix"
  ├── Severity: CRITICAL / HIGH / MEDIUM / LOW
  ├── Category: crash / data_loss / security / performance / ui / logic / typo / feature
  ├── Auto-merge eligible? (LOW + ui/typo/feature only)
  └── Requires review? (CRITICAL/HIGH/security always yes)
```

### Step 2: Clone & Branch
```
git clone (shallow, depth=1) → git fetch --unshallow → git checkout -b fix/agent-{jobId}
```

### Step 3: Project Intelligence (4 Phases)
```
Phase 1: Surface Scan (~1s)     → File tree, git history, config detection
Phase 2: Fingerprinting (~5s)   → Language, framework, DB, test runner, package manager
Phase 3: Deep Analysis (~90s)   → Architecture, conventions, risk zones (via Claude)
Phase 4: Understanding Report   → Human-readable summary sent to WhatsApp
```
*Results cached in Redis (7-day TTL). Known projects skip directly to fix.*

### Step 4: Understanding Gate
```
Bot sends understanding report → User chooses:
  ├── PROCEED → Continue to fix
  ├── DETAILS → Send full architecture report
  └── CANCEL  → Abort job
```
*Known/cached projects skip this gate entirely.*

### Step 5: Claude Code Fix + Review
```
Claude Code (with full project context) → writes fix
  │
  ├── Reviewer Agent validates diff
  │     ├── Approved → proceed
  │     └── Rejected → Claude retries with feedback (up to 2 retries)
  │
  └── Final result: files changed, summary, test results
```

### Step 6: Self-Healing Build
```
Run build command →
  ├── Success → proceed
  └── Failure → Build Healer reads errors → Claude fixes → rebuild
                (up to 3 heal attempts)
```

### Step 7: Push & PR
```
Severity check:
  ├── LOW + ≤3 files + auto-merge eligible → Auto-push + CI monitor + auto-merge
  └── All others → Show preview → User replies YES/NO
       ├── YES → commit + push + create PR
       │    └── User replies ACCEPT (merge) or IGNORE (close PR)
       └── NO → discard changes, cleanup
```

---

## 4. State Machine & User Interaction

### Session States

```
idle ──→ job_submitted ──→ analyzing_project ──→ awaiting_understanding_confirm
                                                         │
                          ┌──────────────────────────────┘
                          ▼
                   claude_running ──→ build_ready ──→ awaiting_push_confirm
                                                            │
                          ┌─────────────────────────────────┘
                          ▼
                       pushing ──→ pr_created ──→ idle

                   (any state) ──→ failed ──→ (retry or new issue) ──→ idle
```

### User Actions Per State

| State | User Can Do | What Happens |
|-------|-------------|-------------|
| `idle` | Send any message | New job created, enters pipeline |
| `awaiting_understanding_confirm` | PROCEED / DETAILS / CANCEL | Continue fix / show report / abort |
| `awaiting_push_confirm` | YES / NO | Push to GitHub / discard |
| `pr_created` | ACCEPT / IGNORE | Merge PR / close PR |
| `failed` | retry / new message | Retry last job / start new |
| *any state* | help / status / cancel / history / stats / cost | Command executed immediately |

---

## 5. Project Intelligence System

### Why It Matters

Without context, Claude AI might:
- Use wrong naming conventions
- Modify protected files
- Miss project-specific patterns
- Generate code that doesn't fit the architecture

The intelligence system builds a **complete mental model** before any fix attempt.

### 4-Phase Analysis Pipeline

```
┌─────────────────────────────────────────────────────────┐
│ Phase 1: Surface Scan (surfaceScan.ts)           ~1s    │
│                                                         │
│  • File tree walk (respects .gitignore)                 │
│  • File count by extension                              │
│  • Total lines of code                                  │
│  • Git info: last commit, contributors, branch          │
│  • README extraction                                    │
│  • Root directory listing                               │
│  • Size classification: TINY / SMALL / MEDIUM / LARGE   │
└─────────────────────────────┬───────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────┐
│ Phase 2: Fingerprinting (projectIntelligence.ts)  ~5s   │
│                                                         │
│  • Language detection (TS, JS, Python, Go, Rust, Java)  │
│  • Framework detection (React, Next, Express, Django..) │
│  • Package manager (npm, yarn, pnpm, pip, cargo, go)    │
│  • Database detection (Postgres, MySQL, MongoDB, Redis) │
│  • Test framework (Jest, Pytest, Go test, JUnit...)     │
│  • Build system (webpack, vite, tsc, gradle, maven)     │
│  • Entry point identification                           │
│  • Platform classification (web, mobile, api, cli, lib) │
└─────────────────────────────┬───────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────┐
│ Phase 3-4: Deep Analysis (deepAnalysis.ts)       ~90s   │
│                                                         │
│  Claude reads 10+ source files and produces:            │
│                                                         │
│  • Architecture pattern (MVC, Layered, Clean, etc.)     │
│  • Data flow description                                │
│  • Directory purpose map                                │
│  • Critical files list                                  │
│  • Branch strategy & commit conventions                 │
│  • CI/CD checks                                         │
│  • Naming & import conventions                          │
│  • Error handling patterns                              │
│  • Code smells & correct patterns                       │
│  • NO-TOUCH zones (must not modify)                     │
│  • High-caution zones                                   │
│  • Safe zones                                           │
│  • Project-specific rules                               │
└─────────────────────────────────────────────────────────┘
```

### Caching Strategy

```
First job on a project:  ~2-3 minutes (full analysis)
Subsequent jobs:         ~5 seconds (cache hit)

Cache invalidation: Re-analyzes if >3 architectural files changed since last analysis
Cache TTL: 7 days in Redis
```

---

## 6. Multi-Agent Verification

Three independent Claude instances work together:

```
┌─────────────┐     ┌─────────────────┐     ┌──────────────┐
│   FIXER     │────→│    REVIEWER     │────→│ BUILD HEALER │
│             │     │                 │     │              │
│ Writes the  │     │ Reviews diff    │     │ Fixes build  │
│ code fix    │     │ for bugs,       │     │ errors from  │
│ with full   │     │ security,       │     │ compiler     │
│ project     │     │ logic errors    │     │ output       │
│ context     │     │                 │     │              │
│             │     │ Can reject up   │     │ Up to 3      │
│ 1 attempt   │     │ to 2 times with │     │ attempts     │
│             │     │ feedback        │     │              │
└─────────────┘     └─────────────────┘     └──────────────┘
```

### Review Rules

| Severity | Review Required | Auto-Merge Eligible |
|----------|----------------|---------------------|
| CRITICAL | Always | Never |
| HIGH | Always | Never |
| MEDIUM | Optional | Never |
| LOW | Optional | Yes (if ≤3 files + ui/typo/feature) |

---

## 7. Self-Healing Build System

```
Build attempt 1 ──→ Failed?
  │                    │
  │                    ▼
  │              Build Healer:
  │              Claude reads error output
  │              → identifies root cause
  │              → applies fix
  │              → rebuild
  │                    │
  │              Build attempt 2 ──→ Failed?
  │                                    │
  │                                    ▼
  │                              (repeat up to 3 attempts)
  │
  ▼
Success → proceed to push
```

**Supported build systems:** npm/yarn/pnpm (Node.js), pip/poetry (Python), go build, cargo (Rust), gradle/maven (Java/Android)

---

## 8. Auto-Merge & CI Monitoring

For low-risk fixes (LOW severity + ≤3 files changed + auto-merge eligible):

```
Auto-push to GitHub
       │
       ▼
Poll CI status every 30 seconds (up to 10 minutes)
       │
       ├── CI Green → Auto-merge (squash) → Notify user → Delete branch
       ├── CI Red   → Notify user → Leave PR open for manual review
       └── Timeout  → Notify user → Leave PR open
```

---

## 9. Triage & Intent Detection

Claude classifies every incoming message:

```json
{
  "intent": "fix",           // "query" or "fix"
  "severity": "MEDIUM",      // CRITICAL / HIGH / MEDIUM / LOW
  "category": "logic",       // crash / data_loss / security / performance / ui / logic / typo / feature
  "autoMergeEligible": false,
  "requiresReview": false,
  "priorityScore": 50,       // 1-100
  "reasoning": "Logic error in authentication flow"
}
```

**Intent examples:**
- *Query:* "What framework does this project use?" → Clone, read, answer in plain text
- *Fix:* "The signup form doesn't validate email" → Full 7-step pipeline

---

## 10. Token & Cost Tracking

### How It Works

Every Claude CLI call is tracked across 7 steps:

```
Triage → Intelligence → Deep Analysis → Fixer → Reviewer → Healer → Query
```

**Estimation method:** ~4 characters per token (standard approximation for English + code)

**Reference pricing:** Claude Sonnet — $3/M input tokens, $15/M output tokens

### Data Flow

```
Claude call completes → estimate tokens → accumulate in memory (per jobId)
       │
       ▼ (at terminal state)
Flush to Redis session → persist to SQLite history
       │
       ▼
Available via /cost command and in /history output
```

### Visibility

- **Per-job cost** shown in `/history` output
- **Aggregate cost** shown via `/cost` command (7-day summary)
- Stored permanently in SQLite for long-term analytics

---

## 11. Job History & Analytics

### Permanent Storage (SQLite)

Every completed job is persisted with:
- Job ID, phone, issue text, source, intent, severity
- Outcome (merged / auto_merged / query_answered / closed / discarded / cancelled / failed)
- Duration, files changed, PR URL, branch name
- Review status, heal attempts, error message
- Token usage and estimated cost

### Design: Single INSERT at Terminal State

Instead of writing to the DB at every step, the system inserts **once** when the job reaches a terminal state. The session accumulates all data through the pipeline, then a single `INSERT OR IGNORE` captures everything.

**13 terminal state hooks** across the codebase ensure no job outcome is missed.

---

## 12. Security & Safety

### Webhook Security
- **HMAC-SHA256 signature verification** on every incoming webhook (`crypto.timingSafeEqual`)
- **Phone number whitelist** — first check in message processing (RULE-010)
- **Rate limiting** — Redis sliding window, counts only job submissions (not commands)

### Claude Code Isolation
- Claude CLI runs with **minimal environment** — secrets stripped:
  - Blocked: `GITHUB_TOKEN`, `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, `REDIS_URL`
  - Allowed: `PATH`, `HOME`, `LANG`, `CLAUDE_CONFIG_DIR`, `ANTHROPIC_API_KEY`
- Runs in cloned repo directory (not the agent's own codebase)
- `--permission-mode bypassPermissions` for non-interactive execution

### Git Safety
- Only files reported by Claude + verified on disk are committed
- Untracked files filtered against `knownChangedFiles` to prevent artifact leaks
- Branch naming sanitized (no user input in branch names)

### Data Safety
- Sessions expire after 6 hours (Redis TTL)
- Temp directories cleaned every 30 minutes (cron)
- SQLite operations are fire-and-forget (never block the pipeline)
- `sendMessage()` never throws (safe in catch blocks)
- `cleanupJob()` never throws (safe in finally blocks)

---

## 13. External Integrations

### WhatsApp Cloud API
- Receives webhooks (user messages, button clicks)
- Sends text messages with WhatsApp markdown
- Sends interactive button messages (ACCEPT/IGNORE for PRs)
- Auto-splits long messages at 3500 chars with `[1/N]` pagination
- 8-second timeout, retry once on 5xx

### GitHub API
- Clone repositories (shallow + unshallow)
- Create branches, commit, push
- Create/merge/close Pull Requests
- Handle 422 (duplicate PR) gracefully
- Fine-grained PAT: Contents (rw), Pull requests (rw), Metadata (r)

### Sentry (Optional)
- Receives production error webhooks
- Auto-creates fix jobs for errors exceeding threshold
- Filters by severity and occurrence count
- Notifies admin phone on auto-created jobs

---

## 14. WhatsApp Commands Reference

### Global Commands (work in any state)

| Command | Description |
|---------|-------------|
| `help` | Show available commands and pipeline overview |
| `status` | Check current job progress (maps state to step number) |
| `cancel` | Cancel the current job and cleanup |
| `retry` | Retry the last failed job |
| `history` | View last 10 completed jobs with outcomes |
| `stats` | View 7-day success rates and breakdown |
| `cost` | View estimated token usage and costs (7 days) |

### State-Specific Actions

| State | Actions | Description |
|-------|---------|-------------|
| Understanding Gate | `PROCEED` | Approve analysis, start fixing |
| | `DETAILS` | See full architecture report |
| | `CANCEL` | Abort the job |
| Push Confirm | `YES` | Push to GitHub and create PR |
| | `NO` | Discard all changes |
| PR Created | `ACCEPT` (button) | Merge the Pull Request |
| | `IGNORE` (button) | Close the PR and delete branch |
| Failed | `retry` | Retry with same issue text |
| | *any text* | Start a new job |

---

## 15. Configuration Reference

### Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `WHATSAPP_TOKEN` | Yes | — | WhatsApp Cloud API bearer token |
| `WHATSAPP_PHONE_NUMBER_ID` | Yes | — | WhatsApp Business phone number ID |
| `WHATSAPP_VERIFY_TOKEN` | Yes | — | Webhook verification token |
| `WHATSAPP_APP_SECRET` | Yes | — | HMAC signature verification secret |
| `ALLOWED_PHONE_NUMBERS` | Yes | — | Comma-separated phone numbers (no + sign) |
| `GITHUB_TOKEN` | Yes | — | GitHub fine-grained PAT |
| `GITHUB_OWNER` | Yes | — | GitHub repo owner |
| `GITHUB_REPO` | Yes | — | GitHub repo name |
| `GITHUB_DEFAULT_BRANCH` | Yes | — | Default branch (main/master) |
| `ANTHROPIC_API_KEY` | No | — | API key (leave blank for subscription mode) |
| `CLAUDE_AUTH_DIR` | No | `~/.claude` | OAuth token directory |
| `CLAUDE_BIN` | No | `claude` | Path to Claude CLI binary |
| `REDIS_URL` | No | `redis://localhost:6379` | Redis connection URL |
| `SQLITE_DB_PATH` | No | `/tmp/claude-agent-history.db` | SQLite database path |
| `BUILD_COMMAND` | No | `npm run build` | Build command for the target project |
| `JOB_TIMEOUT_MS` | No | `600000` | Claude CLI timeout (10 minutes) |
| `CLAUDE_MAX_TURNS` | No | `25` | Max Claude conversation turns per job |
| `MAX_JOBS_PER_HOUR` | No | `20` | Rate limit per phone number |
| `PORT` | No | `3000` | API server port |

### Timeouts

| Operation | Timeout | Notes |
|-----------|---------|-------|
| Claude Code CLI | 10 min | Configurable via `JOB_TIMEOUT_MS` |
| Build command | 3 min | Fixed |
| Git clone | 2 min | Fixed |
| GitHub API | 10s | Fixed |
| WhatsApp API | 8s | Fixed |

---

## 16. Technology Stack

### Runtime & Language
- **Node.js** with **TypeScript** (strict mode)
- Express.js for HTTP server
- BullMQ for job queue

### AI
- **Claude Code CLI** — autonomous code agent
- Subscription auth (OAuth) or API key auth

### Data
- **Redis** (ioredis) — sessions, queue, cache, rate limits
- **SQLite** (better-sqlite3) — permanent job history & analytics

### Git
- **simple-git** — local git operations
- **GitHub REST API** (axios) — PR management

### Tooling
- **Pino** — structured JSON logging
- **dotenv** — environment configuration
- **uuid** — job ID generation

### Infrastructure
- Runs on any Node.js host (macOS, Linux)
- Redis required (local or managed)
- ngrok for development webhooks

---

## 17. Deployment Modes

### Development (Current)
```
Local machine → ngrok → WhatsApp webhooks
Claude CLI with subscription auth (~/.claude OAuth)
Redis via Docker (docker-compose up redis -d)
SQLite in /tmp/
```

### Production (Server)
```
VPS/Cloud server → domain + SSL → WhatsApp webhooks
Claude CLI with Anthropic API key ($3-15/M tokens)
Managed Redis (ElastiCache, Railway, etc.)
SQLite on persistent disk
PM2 or systemd for process management
```

### Cost Estimate (Production with API Key)

| Usage Level | Jobs/Day | Est. Monthly Cost |
|-------------|----------|-------------------|
| Light | 3-5 | $10-30 |
| Medium | 10-15 | $30-100 |
| Heavy | 30+ | $100-300 |

*Costs are for Claude API only. WhatsApp Cloud API, GitHub, and Redis have separate free/paid tiers.*

---

## Flow Summary Diagram

```
 Developer                WhatsApp               API Server              Worker                Claude AI
    │                        │                       │                      │                      │
    │── "Fix login bug" ────→│                       │                      │                      │
    │                        │── POST /webhook ─────→│                      │                      │
    │                        │                       │── enqueue job ──────→│                      │
    │                        │                       │                      │── classify ──────────→│
    │                        │                       │                      │←── severity: LOW ─────│
    │                        │                       │                      │                      │
    │                        │                       │                      │── clone repo          │
    │                        │                       │                      │── analyze project ───→│
    │                        │                       │                      │←── architecture doc ──│
    │                        │                       │                      │                      │
    │←─ "Understanding       │←─ send message ──────│←─ update session ────│                      │
    │    report: ..."        │                       │                      │                      │
    │                        │                       │                      │                      │
    │── "PROCEED" ──────────→│── POST /webhook ─────→│── re-enqueue ──────→│                      │
    │                        │                       │                      │── fix code ──────────→│
    │                        │                       │                      │←── files changed ─────│
    │                        │                       │                      │── review diff ───────→│
    │                        │                       │                      │←── approved ──────────│
    │                        │                       │                      │── build project       │
    │                        │                       │                      │                      │
    │←─ "Preview ready.      │←─ send message ──────│←─ update session ────│                      │
    │    Reply YES/NO"       │                       │                      │                      │
    │                        │                       │                      │                      │
    │── "YES" ──────────────→│── POST /webhook ─────→│── commit + push     │                      │
    │                        │                       │── create PR          │                      │
    │←─ "PR created:         │←─ send PR card ──────│                      │                      │
    │    github.com/..."     │                       │                      │                      │
    │                        │                       │                      │                      │
    │── [ACCEPT] ───────────→│── POST /webhook ─────→│── merge PR          │                      │
    │←─ "Merged!" ──────────│←─ send message ──────│                      │                      │
    │                        │                       │                      │                      │
```

---

*Built with Claude Code, Express.js, BullMQ, Redis, and the WhatsApp Cloud API.*
