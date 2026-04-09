# WhatsApp Claude Agent v3 — Complete Technical Documentation

> Intelligent WhatsApp bot that receives bug reports / feature requests, analyzes your codebase with deep project intelligence, fixes issues with Claude Code, self-heals builds, and creates pull requests — all from a single WhatsApp message.

---

## Table of Contents

1. [System Overview](#1-system-overview)
2. [Architecture](#2-architecture)
3. [7-Step Pipeline](#3-the-7-step-pipeline)
4. [State Machine](#4-state-machine)
5. [Project Intelligence System](#5-project-intelligence-system)
6. [Claude Code Runner](#6-claude-code-runner)
7. [Multi-Agent System](#7-multi-agent-system)
8. [Git & GitHub Operations](#8-git--github-operations)
9. [Build System & Self-Healing](#9-build-system--self-healing)
10. [WhatsApp Service](#10-whatsapp-service)
11. [Session Management](#11-session-management)
12. [Queue System](#12-queue-system)
13. [Middleware Chain](#13-middleware-chain)
14. [Severity Triage](#14-severity-triage)
15. [Auto-Merge on CI Pass](#15-auto-merge-on-ci-pass)
16. [Caching Strategy](#16-caching-strategy)
17. [Cleanup & Cron](#17-cleanup--cron)
18. [Configuration Reference](#18-configuration-reference)
19. [Timeout Reference](#19-timeout-reference)
20. [Error Handling Patterns](#20-error-handling-patterns)
21. [Non-Negotiable Rules](#21-non-negotiable-rules)
22. [Directory Structure](#22-directory-structure)
23. [Build & Run](#23-build--run)
24. [Docker & Sandbox](#24-docker--sandbox)
25. [Environment Variables](#25-environment-variables)
26. [Feature Summary](#26-feature-summary)

---

## 1. System Overview

**Two-process architecture**: Express API server + BullMQ worker, connected via Redis.

```
User sends WhatsApp message
        |
        v
  +-----------+     +--------+     +-----------+
  | Express   | --> | BullMQ | --> | Worker    |
  | API       |     | Queue  |     | Process   |
  | (port 3k) |     | (Redis)|     | (async)   |
  +-----------+     +--------+     +-----------+
        |                               |
        v                               v
  Returns 200               Clone -> Analyze -> Fix
  immediately               -> Build -> PR -> Notify
```

**Key design principle**: WhatsApp requires a 200 response within 5 seconds. The API server returns 200 *immediately* (zero awaits), then processes everything asynchronously through the queue.

**Target repository**: `ashish9001/WAAgent` (Gradle/Kotlin Android project)

---

## 2. Architecture

### Process 1: Express API Server (`src/index.ts`)

Handles incoming webhooks, routes messages by session state, manages user commands.

```
POST /webhook
  -> signatureVerifier (HMAC-SHA256)
  -> rateLimiter (Redis sliding window, per phone)
  -> handleWebhook: res.sendStatus(200) FIRST, then async:
       -> processWebhookAsync()
            -> Phone whitelist check (FIRST CHECK)
            -> Extract message text / button reply
            -> Global commands: help, status, cancel
            -> Route by session state
            -> Enqueue job if new issue
```

### Process 2: Job Worker (`src/workers/jobWorker.ts`)

Picks up jobs from BullMQ, runs the 7-step pipeline, manages state transitions.

```
BullMQ picks up job
  -> Step 1: Severity triage
  -> Step 2: Clone repo + create branch
  -> Step 3: Project intelligence (cached or fresh)
  -> [GATE] Understanding report (fresh projects only)
  -> Step 4: Claude Code fix + multi-agent review
  -> Step 5: Self-healing build
  -> Step 6-7: Preview / auto-merge / PR
```

### Shared Infrastructure

| Component | Purpose |
|-----------|---------|
| **Redis** | Session state, BullMQ queue, rate limiter, profile cache |
| **GitHub API** | Clone, branch, push, PR create/merge/close, CI status |
| **WhatsApp Cloud API** | Send/receive messages, interactive buttons |
| **Claude Code CLI** | AI-powered code fixing, analysis, build healing |

---

## 3. The 7-Step Pipeline

This is the complete journey from "user sends a bug report" to "PR merged":

### Step 1: Severity Triage
- Claude classifies the issue: `CRITICAL` / `HIGH` / `MEDIUM` / `LOW`
- Determines category: crash, data_loss, security, performance, ui, logic, typo, feature
- Sets `autoMergeEligible` flag (LOW + ui/typo/feature only)
- User sees: severity badge + reasoning

### Step 2: Clone Repository
- Shallow clone (`--depth 1`) to `/tmp/claude-jobs/{jobId}`
- Create branch: `fix/agent-{jobId}`
- User sees: clone time

### Step 3: Project Intelligence
Two paths:

**Known project (cached)**:
- Load `ProjectProfile` + `ArchitectureDoc` from Redis cache
- Skip analysis entirely
- User sees: "I know this project! Skipping analysis..."
- Proceeds directly to Step 4

**Fresh project (first time or cache invalidated)**:
- Phase 1/4: Surface scan (files, git history, size)
- Phase 2/4: Dependency analysis (fingerprinting)
- Phase 3/4: Deep architecture mapping (single Claude call)
- Phase 4/4: Generate understanding report
- Cache results for 7 days
- **GATE**: Worker stops. User must reply PROCEED / DETAILS / CANCEL

### Step 4: Claude Code Fix + Review
- Build enriched prompt with full project context
- Run Claude Code CLI with project-aware instructions
- If CRITICAL/HIGH: reviewer agent validates diff
- Up to 2 review retries with feedback loop
- User sees: fix time + file count

### Step 5: Self-Healing Build
- Auto-detect build system (npm/gradle/maven/cargo/go)
- Run build command
- If fails: Claude reads error, fixes code, retries (up to 3x)
- User sees: build status + heal attempts

### Step 6-7: Deploy
**Auto-merge path** (LOW severity + <=3 files):
- Push to GitHub automatically
- Create PR
- Poll CI status every 30s (max 10 min)
- Auto-merge on CI pass

**Manual path** (everything else):
- Send build preview with file list
- User replies YES to push or NO to discard
- On YES: push + create PR
- User replies ACCEPT to merge or IGNORE to close

---

## 4. State Machine

### Session States

```
                    +------+
                    | idle |<-----------------------+
                    +------+                        |
                       |                            |
                  new issue                    clearSession()
                       |                            |
                       v                            |
               +---------------+                    |
               | job_submitted |                    |
               +---------------+                    |
                       |                            |
                  worker picks up                   |
                       |                            |
                       v                            |
             +-------------------+                  |
             | analyzing_project |                  |
             +-------------------+                  |
                    |         |                     |
               cached      fresh                    |
                    |         |                     |
                    |         v                     |
                    |  +---------------------------+|
                    |  | awaiting_understanding    ||
                    |  | _confirm                  ||
                    |  +---------------------------+|
                    |         |                     |
                    |    PROCEED                    |
                    |         |                     |
                    v         v                     |
             +----------------+                     |
             | claude_running |                     |
             +----------------+                     |
                       |                            |
                  fix complete                      |
                       |                            |
                       v                            |
               +-------------+                     |
               | build_ready |                      |
               +-------------+                      |
                    |         |                     |
              auto-merge   manual                   |
                    |         |                     |
                    |         v                     |
                    |  +----------------------+     |
                    |  | awaiting_push_confirm |     |
                    |  +----------------------+     |
                    |         |         |           |
                    |        YES       NO           |
                    |         |         |           |
                    |         v         +-----------+
                    |    +---------+                |
                    +--->| pushing |                |
                         +---------+                |
                              |                     |
                              v                     |
                       +------------+               |
                       | pr_created |               |
                       +------------+               |
                         |        |                 |
                      ACCEPT    IGNORE              |
                         |        |                 |
                         +--------+-----------------+

                       +--------+
                       | failed |---retry--->idle
                       +--------+
```

### State Descriptions

| State | Description | User Actions |
|-------|-------------|--------------|
| `idle` | No active job | Send issue text |
| `job_submitted` | Queued for worker | Wait (status/cancel) |
| `analyzing_project` | Intelligence analysis running | Wait (status/cancel) |
| `awaiting_understanding_confirm` | Report sent, waiting for approval | PROCEED / DETAILS / CANCEL |
| `claude_running` | Claude fixing + review | Wait (status/cancel) |
| `build_ready` | Building project | Wait (status/cancel) |
| `awaiting_push_confirm` | Fix ready for review | YES / NO |
| `pushing` | Git push in progress | Wait |
| `pr_created` | PR created on GitHub | ACCEPT / IGNORE |
| `failed` | Error occurred | retry / new issue |

### Global Commands (work in ANY state)

| Command | Action |
|---------|--------|
| `help` | Show capabilities and commands |
| `status` | Show current step, elapsed time, job details |
| `cancel` | Cancel job (if in cancelable state) |

---

## 5. Project Intelligence System

### Overview

The intelligence system builds a deep understanding of any project before Claude starts fixing. This prevents wrong framework assumptions, respects project conventions, and avoids touching critical files.

### Detection Layers

```
Layer 1: File Fingerprinting
  - Scan root for key files (package.json, build.gradle, Cargo.toml, etc.)
  - Map presence/absence of config files
  - 2-3ms, zero I/O beyond readdir

Layer 2: Dependency Analysis
  - Parse package.json / requirements.txt / go.mod / Cargo.toml
  - Detect frameworks, ORMs, state management, testing libraries
  - Map dependency graph

Layer 3: Config Deep Dive
  - Read tsconfig.json, .eslintrc, babel.config, webpack.config
  - Extract build targets, module systems, compiler options
  - Detect monorepo tools (Turborepo, Nx, Lerna)

Layer 4: Code Pattern Scanning
  - Detect import styles (ESM vs CJS)
  - Identify testing patterns
  - Find CI/CD configs (.github/workflows, .gitlab-ci.yml)

Layer 5: Claude Deep Analysis (single call)
  - Architecture pattern (MVC, layered, feature-based)
  - Entry points and data flow
  - Naming conventions, error handling patterns
  - Risk zones (files to never touch)
  - Project-specific rules
```

### Surface Scan (`src/services/intelligence/surfaceScan.ts`)

Fast filesystem + git scan that produces:

```typescript
interface SurfaceScanResult {
  rootFiles: string[];          // Files in project root
  rootDirs: string[];           // Directories in project root
  totalFiles: number;           // Total file count
  totalLines: number;           // Total line count
  filesByExtension: Record<string, number>;  // .ts: 45, .json: 12
  configFiles: string[];        // package.json, tsconfig.json, etc.
  gitInfo: {
    totalCommits: number;
    totalContributors: number;
    lastCommitMessage: string;
    lastCommitDate: string;
    defaultBranch: string;
  };
  sizeCategory: 'tiny' | 'small' | 'medium' | 'large' | 'enterprise';
}
```

Size categories:
- `tiny`: < 500 lines
- `small`: < 5,000 lines
- `medium`: < 50,000 lines
- `large`: < 200,000 lines
- `enterprise`: 200,000+ lines

### Project Profile (`src/services/intelligence/projectIntelligence.ts`)

```typescript
interface ProjectProfile {
  // Identity
  projectName: string;
  projectDescription: string;

  // Core stack
  platform: Platform;              // web_frontend, web_backend, mobile_react_native, etc.
  language: Language;              // typescript, python, go, rust, java, kotlin, etc.
  primaryFramework: Framework;     // react, nextjs, express, django, spring, etc.
  secondaryFrameworks: Framework[];
  packageManager: PackageManager;  // npm, yarn, pip, cargo, maven, gradle

  // Build & test
  buildCommand: string;
  testCommand: string;
  devCommand: string;
  testFramework: TestFramework;
  hasBuildStep: boolean;

  // Database & ORM
  databases: DatabaseType[];
  hasORM: boolean;
  ormType?: string;

  // Infrastructure
  deploymentTargets: DeploymentTarget[];
  hasDocker: boolean;
  hasCICD: boolean;
  cicdPlatform?: string;
  isMonorepo: boolean;

  // Code quality
  hasLinter: boolean;
  hasFormatter: boolean;
  hasTypeChecking: boolean;
  strictMode: boolean;

  // Confidence
  detectionConfidence: number;     // 0-100
  detectionNotes: string[];
}
```

### Architecture Doc (`src/services/intelligence/deepAnalysis.ts`)

Single Claude CLI call produces comprehensive analysis:

```typescript
interface ArchitectureDoc {
  // Architecture (Phase 3)
  projectSummary: string;
  architecturePattern: string;     // MVC, Layered, Feature-based, Microservices
  entryPoint: string;              // src/index.ts, app/main.py
  dataFlow: string;                // Request -> Controller -> Service -> DB
  directoryMap: Record<string, string>;  // src/api -> "API route handlers"
  criticalFiles: Array<{ path: string; reason: string }>;

  // Workflow (Phase 4)
  branchStrategy: string;          // trunk-based, gitflow, etc.
  commitConvention: string;        // conventional commits, etc.
  ciChecks: string[];              // lint, test, build, deploy
  prTemplate: string;

  // Conventions (Phase 5)
  namingConventions: string;       // camelCase, snake_case
  errorHandlingPattern: string;    // try/catch, Result types
  importStyle: string;             // ESM, CJS, barrel exports
  correctPatterns: string[];       // "Use dependency injection"
  codeSmells: string[];            // "Avoid any type"

  // Risks (Phase 6)
  noTouchZones: Array<{ path: string; reason: string }>;
  highCautionZones: Array<{ path: string; reason: string }>;
  safeZones: Array<{ path: string; reason: string }>;
  projectSpecificRules: string[];

  rawAnalysis: string;
  confidence: number;              // 0-100
}
```

### Understanding Report (`src/services/intelligence/understandingReport.ts`)

WhatsApp-formatted summary sent to user before the confirmation gate:

```
*PROJECT UNDERSTANDING REPORT*
================================

*WAAgent*
Android application for WhatsApp automation...

*Architecture*
  Pattern: Feature-based Android (MVVM)
  Entry: app/src/main/...

*Stack*
  Platform:  *mobile android native*
  Language:  *kotlin*
  Framework: *android*
  Database:  room, sqlite

*Commands*
  Build: `./gradlew assembleDebug`
  Test:  `./gradlew test`

*Codebase Size*
  MEDIUM -- 12,345 lines
  87 files | 3 contributors

*Risk Zones (I will not touch these)*
  [CRITICAL] app/build.gradle -- Build config
  [CRITICAL] proguard-rules.pro -- Obfuscation

*Understanding confidence: 85%*

================================
Reply *PROCEED* to start the fix
Reply *DETAILS* for full architecture report
Reply *CANCEL* to abort
```

### Confirmation Gate Flow

```
Worker completes analysis
  |
  v
Send understanding report to user
  |
  v
Worker STOPS (returns from processJob)
  |                                         Session saved with:
  v                                         - state: awaiting_understanding_confirm
User sees report on WhatsApp              - profileJson, architectureDoc, scanJson
  |                                         - repoPath, branchName (preserved)
  |
  +-- PROCEED --> messageHandler re-enqueues job with continueFrom='fix'
  |                Worker picks up, reads session, builds enriched prompt
  |                Proceeds to Step 4 (Claude fix)
  |
  +-- DETAILS --> Parse stored JSON, send formatFullDetails()
  |               User still at gate, can reply PROCEED or CANCEL
  |
  +-- CANCEL --> cleanupJob(), clearSession()
```

---

## 6. Claude Code Runner

**File**: `src/services/claude/runner.ts`

### Execution

Spawns Claude Code CLI as a child process:

```bash
/Users/ashish/.npm-global/bin/claude \
  --print \
  --output-format json \
  --permission-mode bypassPermissions \
  --max-turns 25 \
  "{enriched prompt with project context}"
```

### Environment Setup

```typescript
const env = { ...process.env };
delete env.CLAUDECODE;          // CRITICAL: prevents nested session error
if (config.anthropicApiKey) {
  env.ANTHROPIC_API_KEY = config.anthropicApiKey;
}
```

### Output Parsing

Claude CLI returns a JSON envelope:
```json
{ "type": "result", "subtype": "success", "result": "..." }
```

The `result` field contains the actual response. Parser handles:
1. JSON envelope extraction
2. Markdown code block stripping (` ```json ... ``` `)
3. Regex fallback for malformed JSON
4. Graceful degradation to raw text

### Retry Logic

```
Attempt 1 -> failure (retryable?) -> wait 5s
Attempt 2 -> failure (retryable?) -> wait 10s
Attempt 3 -> final failure

Retryable patterns:
  - rate limit
  - timeout / ETIMEDOUT
  - ECONNRESET
  - HTTP 503, 504, 529
  - OAuth expired
```

User is notified on each retry attempt.

### Contextual Prompts

When the enriched prompt includes `PROJECT INTELLIGENCE REPORT`, the runner uses it directly instead of wrapping in the default template. This passes architecture knowledge, conventions, and risk zones to Claude.

---

## 7. Multi-Agent System

### Agent 1: Fixer Agent (Claude Code CLI)
- Receives enriched prompt with project context
- Makes code changes in the cloned repo
- Returns: files changed, summary, test results

### Agent 2: Reviewer Agent (`src/agents/reviewerAgent.ts`)
- Activated for CRITICAL/HIGH severity or security issues
- Receives: original issue + git diff + file list
- Checks for: correctness, new bugs, edge cases, security, scope creep
- Returns: approved/rejected + issues list + suggestions

### Agent 3: Build Healer (`src/agents/buildHealer.ts`)
- Activated when build fails after fix
- Reads build error output
- Fixes TypeScript errors, missing imports, type mismatches
- Does NOT revert the original bug fix
- Up to 3 heal attempts

### Review Retry Loop

```
Fixer produces diff
  |
  v
Reviewer checks diff
  |
  +-- Approved --> Continue to build
  |
  +-- Rejected (minor/major) --> Feed issues back to Fixer
  |     |                         Fixer retries (up to 2x)
  |     v
  |   Fixer produces new diff
  |     |
  |     v
  |   Reviewer re-checks
  |
  +-- Rejected (critical) --> Fail immediately
  |
  +-- Max retries reached --> Continue with current fix (fail open)
```

---

## 8. Git & GitHub Operations

**File**: `src/services/git/gitService.ts`

### Operations

| Function | Description | Timeout |
|----------|-------------|---------|
| `cloneRepo(jobId)` | Shallow clone to `/tmp/claude-jobs/{jobId}` | 2 min |
| `createBranch(repoPath, jobId)` | Branch: `fix/agent-{jobId}` | 10s |
| `getGitDiff(repoPath)` | Staged + unstaged changes | 10s |
| `commitAndPush(repoPath, branch, summary)` | Add all, commit, push | 10s |
| `createPullRequest(branch, issue, summary, files)` | GitHub API, handles 422 | 10s |
| `mergePullRequest(prNumber)` | Squash merge | 10s |
| `closePullRequest(prNumber)` | Close without merge | 10s |
| `deleteBranch(branchName)` | Delete remote branch | 10s |

### Commit Format
```
fix: {summary from Claude}

Author: WhatsApp Agent <whatsapp-agent@bot.local>
```

### PR Body Format
```markdown
## Issue
{original issue text}

## Summary
{Claude's summary of changes}

## Files Changed
- `src/api/handler.ts`
- `src/utils/parser.ts`
```

### Error Handling
- PR creation handles HTTP 422 (PR already exists on branch)
- Push failure keeps state at `awaiting_push_confirm` for user retry
- All GitHub API calls have 10s timeout

---

## 9. Build System & Self-Healing

### Auto-Detection (`src/services/build/buildService.ts`)

| Marker File | Project Type | Install Command | Build Command |
|-------------|-------------|-----------------|---------------|
| `package.json` | Node.js | `npm ci` | `npm run build` |
| `build.gradle` / `build.gradle.kts` | Gradle | — | `./gradlew assembleDebug` |
| `pom.xml` | Maven | — | `mvn package -q` |
| `requirements.txt` | Python | `pip install -r requirements.txt` | — |
| `go.mod` | Go | — | `go build ./...` |
| `Cargo.toml` | Rust | — | `cargo build` |

### Self-Healing Flow

```
Build attempt 1
  |
  +-- Success --> Continue
  |
  +-- Failure --> Extract error message
                    |
                    v
                  Claude reads error
                    |
                    v
                  Fixes code (not reverting original fix)
                    |
                    v
                  Build attempt 2
                    |
                    +-- Success --> Report healed
                    |
                    +-- Failure --> Claude reads error again
                                     |
                                     v
                                   Build attempt 3 (final)
                                     |
                                     +-- Success --> Report healed
                                     |
                                     +-- Failure --> Report build failed
```

### Timeouts
- Dependency install: 3 minutes
- Build command: 3 minutes

---

## 10. WhatsApp Service

**File**: `src/services/whatsapp/whatsappService.ts`

### Core Function: `sendMessage()`

```typescript
export async function sendMessage(phone: string, text: string): Promise<void>
```

**Key behaviors**:
- **Never throws** — all errors caught, logged, swallowed
- **Auto-splits** long messages at 3500 chars (WhatsApp limit is 4096)
- Splits at newlines first, then spaces, then hard-break
- Adds `[1/3]` pagination for multi-part messages
- 300ms delay between chunks for delivery order
- Retries once on 5xx errors after 2s delay

### Interactive Messages

```typescript
// Build preview with YES/NO buttons
sendBuildPreview(phone, buildUrl, summary, filesChanged)

// PR card with ACCEPT/IGNORE buttons
sendPRCard(phone, prUrl, issueText, summary)
```

### Message Templates

| Template | When Sent |
|----------|-----------|
| `MSG_HELP()` | User types "help" |
| `MSG_RECEIVED(jobId, remaining)` | New job queued |
| `MSG_TRIAGE(severity, category, reasoning)` | After severity classification |
| `MSG_STILL_WORKING(state)` | User messages during active job |
| `MSG_PUSHING()` | Push started |
| `MSG_DISCARDED()` | User replied NO |
| `MSG_MERGED(prUrl)` | PR merged |
| `MSG_PR_CLOSED()` | PR closed |
| `MSG_ERROR_CLAUDE(err, jobId)` | Claude failed |
| `MSG_ERROR_BUILD(err)` | Build failed |
| `MSG_ERROR_PUSH(err)` | Push failed |
| `MSG_RATE_LIMIT(mins)` | Rate limit exceeded |
| `MSG_TIMEOUT()` | Job timed out |
| `MSG_REVIEW_APPROVED()` | Reviewer approved |
| `MSG_REVIEW_REJECTED(issues, suggestion)` | Reviewer rejected |
| `MSG_BUILD_HEALING(attempt, error)` | Build self-healing |
| `MSG_BUILD_HEALED(attempts)` | Build healed |
| `MSG_CONFIRM_REMINDER()` | Invalid reply at push confirm |
| `MSG_PR_REMINDER()` | Invalid reply at PR action |

---

## 11. Session Management

**File**: `src/services/session/sessionService.ts`

### Redis-Backed Sessions

- **Key**: `session:{phone}`
- **TTL**: 6 hours (auto-expire)
- **Persistence**: Before AND after every state change (RULE-005)

### Session Interface

```typescript
interface Session {
  phone: string;
  state: SessionState;
  jobId: string;
  issueText: string;
  repoPath: string;
  branchName: string;
  summary: string;
  filesChanged: string[];
  buildUrl: string;
  prUrl: string;
  prNumber: number;
  createdAt: number;
  updatedAt: number;

  // v2: Triage + Review
  severity?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  reviewApproved?: boolean;
  reviewIssues?: string[];
  healAttempts?: number;
  autoMergeEligible?: boolean;
  source?: string;

  // v3: Project Intelligence
  profileJson?: string;
  architectureDoc?: string;
  scanJson?: string;
  isKnownProject?: boolean;
}
```

### Operations

```typescript
getSession(phone): Promise<Session | null>
setSession(phone, partial): Promise<void>    // Merges with existing
clearSession(phone): Promise<void>           // Delete from Redis
getAllSessionKeys(): Promise<string[]>        // For cron cleanup
```

---

## 12. Queue System

**File**: `src/queue/queue.ts`

### BullMQ Configuration

```typescript
{
  connection: redis,
  defaultJobOptions: {
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 50 },
    attempts: 2,
    backoff: { type: 'exponential', delay: 10000 },
  }
}
```

### Job Data

```typescript
interface AgentJobData {
  jobId: string;                  // UUID v4
  phone: string;                  // WhatsApp number
  issueText: string;              // Bug report / feature request
  source?: 'whatsapp' | 'sentry' | 'github_issue';
  priority?: number;              // 1-100
  severity?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  githubIssueNumber?: number;
  continueFrom?: 'fix';          // Resume after confirmation gate
}
```

### Worker Configuration

```typescript
{
  concurrency: 2,                 // Process 2 jobs simultaneously
  limiter: { max: 5, duration: 60000 }  // Max 5 jobs per minute
}
```

---

## 13. Middleware Chain

```
POST /webhook
  |
  v
signatureVerifier.ts
  - Reads X-Hub-Signature-256 header
  - Computes HMAC-SHA256 of raw body with WHATSAPP_APP_SECRET
  - Uses crypto.timingSafeEqual (timing-safe comparison)
  - Returns 401 if missing or invalid
  |
  v
rateLimiter.ts
  - Redis sorted set per phone: rate:{phone}
  - Sliding window: MAX_JOBS_PER_HOUR within RATE_LIMIT_WINDOW_MS
  - If exceeded: send 200 (satisfies WhatsApp) + notify user + DO NOT call next()
  - Fails open: if Redis is down, requests allowed through
  |
  v
handleWebhook()
  - res.sendStatus(200) IMMEDIATELY (zero awaits)
  - processWebhookAsync() in background
```

---

## 14. Severity Triage

**File**: `src/services/triage/severityClassifier.ts`

### Classification

Claude evaluates the issue text and returns:

```typescript
interface TriageResult {
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  category: string;            // crash, data_loss, security, performance, ui, logic, typo, feature
  autoMergeEligible: boolean;  // true only for LOW + (ui/typo/feature)
  requiresReview: boolean;     // true for CRITICAL/HIGH or security
  priorityScore: number;       // 1-100
  reasoning: string;           // Why this severity
}
```

### Severity Levels

| Level | Score | Examples |
|-------|-------|---------|
| CRITICAL | 100 | System down, data loss, security breach, payment failure |
| HIGH | 75 | Major feature broken, many users affected |
| MEDIUM | 50 | Feature partially broken, workaround exists |
| LOW | 25 | Cosmetic, typo, minor UX, enhancement |

### Downstream Effects

| Severity | Review Required | Auto-Merge Eligible | Behavior |
|----------|----------------|--------------------:|----------|
| CRITICAL | Yes | No | Fix + review + manual push + manual merge |
| HIGH | Yes | No | Fix + review + manual push + manual merge |
| MEDIUM | No | No | Fix + manual push + manual merge |
| LOW (ui/typo) | No | Yes | Fix + auto-push + CI watch + auto-merge |

---

## 15. Auto-Merge on CI Pass

**File**: `src/services/git/autoMerge.ts`

### Eligibility

Auto-merge triggers when ALL conditions are met:
1. Severity is LOW
2. Category is ui, typo, or feature
3. Files changed <= 3
4. `autoMergeEligible` flag is true

### Flow

```
Auto-push to GitHub
  |
  v
Create PR
  |
  v
Poll CI status (every 30s, max 10 min)
  |
  +-- All checks pass --> Squash merge + notify user
  |
  +-- Any check fails --> Notify user, keep PR open
  |                        (ACCEPT/IGNORE still available)
  |
  +-- Timeout (10 min) --> Notify user, keep PR open
```

### CI Status Check

```
GET /repos/{owner}/{repo}/commits/{sha}/check-runs
  -> check_runs[].status === 'completed'
  -> check_runs[].conclusion === 'success'
```

---

## 16. Caching Strategy

**File**: `src/services/intelligence/profileCache.ts`

### What's Cached

```typescript
interface CachedProjectData {
  profile: ProjectProfile;        // Full detection result
  architectureDoc: string;        // JSON string of ArchitectureDoc
  surfaceScan: SurfaceScanResult; // File/git stats
  cachedAt: number;               // Timestamp
}
```

### Cache Key
- Redis key: `project-profile:{base64(repoUrl)}`
- TTL: 7 days

### Smart Invalidation

Cache is invalidated when `shouldReanalyze()` detects >3 changes in architectural files:

```
Checked files:
  package.json, tsconfig.json, build.gradle, pom.xml,
  Cargo.toml, go.mod, Dockerfile, docker-compose.yml,
  .github/workflows/*, .eslintrc.*, .prettierrc.*
```

Uses `git diff --name-only HEAD~10` to detect recent changes.

### Performance Impact

| Scenario | Analysis Time | Total Pipeline |
|----------|--------------|----------------|
| First time | 2-3 minutes | 5-7 minutes |
| Cached (known project) | 0 seconds | 3-5 minutes |
| Cache invalidated | 2-3 minutes | 5-7 minutes |

---

## 17. Cleanup & Cron

### Job Cleanup (`src/services/cleanup.ts`)

```typescript
export function cleanupJob(jobId: string, log: Logger): void
```

- Removes `/tmp/claude-jobs/{jobId}` recursively
- **Synchronous** `fs.rmSync()` — safe for finally blocks
- **Never throws** — errors logged and swallowed

### Cron Cleanup (`src/cron/cleanup.ts`)

Runs every 30 minutes:

1. **Stale sessions** (>6 hours):
   - Get all session keys from Redis
   - Check `updatedAt` timestamp
   - Notify user of timeout
   - Clear session

2. **Stale directories** (>2 hours):
   - Scan `/tmp/claude-jobs/`
   - Check directory mtime
   - Remove if older than 2 hours

### Active State Protection

These states prevent cleanup of the repo directory in the worker's finally block:
- `awaiting_understanding_confirm`
- `awaiting_push_confirm`
- `pushing`
- `pr_created`

---

## 18. Configuration Reference

**File**: `src/config/index.ts` — Single source of truth for ALL env vars.

**RULE-007**: No other file reads `process.env` directly.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `WHATSAPP_TOKEN` | Yes | — | WhatsApp Cloud API access token |
| `WHATSAPP_PHONE_NUMBER_ID` | Yes | — | WhatsApp business phone number ID |
| `WHATSAPP_VERIFY_TOKEN` | Yes | — | Webhook verification token |
| `WHATSAPP_APP_SECRET` | Yes | — | For HMAC-SHA256 signature verification |
| `ALLOWED_PHONE_NUMBERS` | Yes | — | Comma-separated phone numbers (no +) |
| `GITHUB_TOKEN` | Yes | — | GitHub personal access token |
| `GITHUB_OWNER` | Yes | — | GitHub repo owner |
| `GITHUB_REPO` | Yes | — | GitHub repo name |
| `GITHUB_DEFAULT_BRANCH` | No | `main` | Default branch name |
| `ANTHROPIC_API_KEY` | No | — | Leave empty for subscription auth |
| `CLAUDE_AUTH_DIR` | No | `~/.claude` | OAuth token directory |
| `CLAUDE_BIN` | No | `claude` | Path to Claude CLI binary |
| `REDIS_URL` | No | `redis://localhost:6379` | Redis connection URL |
| `PORT` | No | `3000` | Express server port |
| `NODE_ENV` | No | `development` | Environment |
| `LOG_LEVEL` | No | `info` | Pino log level |
| `JOB_TIMEOUT_MS` | No | `300000` | Claude Code timeout (5 min) |
| `CLAUDE_MAX_TURNS` | No | `25` | Max Claude CLI turns |
| `MAX_JOBS_PER_HOUR` | No | `20` | Rate limit per phone |
| `RATE_LIMIT_WINDOW_MS` | No | `3600000` | Rate limit window (1 hour) |
| `SENTRY_WEBHOOK_SECRET` | No | — | Sentry webhook verification |
| `SENTRY_AUTO_FIX_THRESHOLD` | No | `10` | Min events to auto-fix |
| `ADMIN_PHONE` | No | — | Phone number for admin notifications |

---

## 19. Timeout Reference

| Operation | Timeout | Location |
|-----------|---------|----------|
| GitHub API calls | 10s | `gitService.ts:GITHUB_API_TIMEOUT_MS` |
| WhatsApp API calls | 8s | `whatsappService.ts:WA_API_TIMEOUT_MS` |
| Claude Code execution | 300s (configurable) | `config.jobTimeoutMs` |
| Claude text analysis | 120s | `callClaude.ts` |
| Deep analysis (architecture) | 240s | `deepAnalysis.ts` |
| Build command | 180s | `buildService.ts:BUILD_TIMEOUT_MS` |
| Dependency install | 180s | `buildService.ts:INSTALL_TIMEOUT_MS` |
| Git clone | 120s | `gitService.ts:CLONE_TIMEOUT_MS` |
| Auto-merge CI polling | 600s (30s intervals) | `autoMerge.ts` |
| Session TTL | 6 hours | `sessionService.ts:SESSION_TTL_SECONDS` |
| Profile cache TTL | 7 days | `profileCache.ts` |
| Cron cleanup interval | 30 minutes | `cron/cleanup.ts` |
| Stale directory threshold | 2 hours | `cron/cleanup.ts` |

---

## 20. Error Handling Patterns

### Pattern 1: Never-Throw Functions

```typescript
// sendMessage() — catches all, retries 5xx once, logs failures
await sendMessage(phone, "text");  // Always safe, never throws

// cleanupJob() — synchronous, swallows errors
cleanupJob(jobId, log);  // Always safe, never throws
```

### Pattern 2: Worker try/finally

```typescript
try {
  // All 7 steps of the pipeline
} catch (err) {
  await setSession(phone, { state: 'failed' });
  await sendMessage(phone, MSG_ERROR_CLAUDE(err.message, jobId));
} finally {
  // ALWAYS runs — check if repo should be cleaned up
  const session = await getSession(phone);
  const activeStates = ['awaiting_understanding_confirm', 'awaiting_push_confirm', 'pushing', 'pr_created'];
  if (!session || !activeStates.includes(session.state)) {
    cleanupJob(jobId, log);
  }
}
```

### Pattern 3: Rate Limiter Fails Open

If Redis is down, rate limiter allows requests through rather than blocking all users.

### Pattern 4: PR 422 Recovery

If `createPullRequest()` gets HTTP 422 (PR already exists), it looks up the existing PR on the same branch instead of failing.

### Pattern 5: Push Failure Recovery

Push failure sets state back to `awaiting_push_confirm`, so user can retry with YES.

### Pattern 6: Review Fail-Open

If reviewer rejects after max retries, the fix is still used (fail open) rather than discarding potentially valid work.

---

## 21. Non-Negotiable Rules

| Rule | Requirement | Verification |
|------|-------------|--------------|
| RULE-004 | Claude Code runs only in Docker/sandbox, never direct exec on host | `runner.ts` |
| RULE-005 | Session persisted to Redis before AND after every state change | `jobWorker.ts`, `messageHandler.ts` |
| RULE-006 | POST /webhook returns 200 with zero awaits before `res.sendStatus(200)` | `messageHandler.ts:handleWebhook()` |
| RULE-007 | No `process.env` outside `src/config/index.ts` | `grep -r "process.env\." src/ \| grep -v src/config` |
| RULE-009 | `cleanupJob()` called on ALL exit paths via try/finally | `jobWorker.ts` finally block |
| RULE-010 | Phone whitelist is THE FIRST CHECK in message processing | `messageHandler.ts:processWebhookAsync()` |
| RULE-012 | Long WhatsApp messages auto-split at 3500 chars | `whatsappService.ts:splitMessage()` |
| RULE-013 | Rate limit per phone via Redis sliding window | `rateLimiter.ts` |
| RULE-015 | Webhook signature verified via `crypto.timingSafeEqual` | `signatureVerifier.ts` |

---

## 22. Directory Structure

```
src/
  index.ts                              # Express server entry + endpoints
  config/
    index.ts                            # All env vars (RULE-007)
  middleware/
    signatureVerifier.ts                # HMAC-SHA256 (RULE-015)
    rateLimiter.ts                      # Redis sliding window (RULE-013)
  api/
    messageHandler.ts                   # State machine router + commands
    sentryWebhook.ts                    # Sentry auto-fix integration
  queue/
    queue.ts                            # BullMQ initialization
    jobTypes.ts                         # AgentJobData, QUEUE_NAME
  workers/
    jobWorker.ts                        # 7-step pipeline processor
  services/
    session/
      sessionService.ts                 # Redis CRUD, 6h TTL
    whatsapp/
      whatsappService.ts                # WA API + templates + auto-split
    git/
      gitService.ts                     # Clone, branch, push, PR
      autoMerge.ts                      # CI watch + auto-merge
    claude/
      runner.ts                         # Claude CLI spawning + retry + parsing
      callClaude.ts                     # Lightweight Claude text wrapper
    build/
      buildService.ts                   # Auto-detect + run builds
    triage/
      severityClassifier.ts             # CRITICAL/HIGH/MEDIUM/LOW
    intelligence/
      projectIntelligence.ts            # 5-layer detection engine
      surfaceScan.ts                    # Phase 1: file + git scan
      deepAnalysis.ts                   # Phases 3-6: single Claude call
      profileCache.ts                   # Redis cache (7d TTL)
      understandingReport.ts            # Phase 7: WhatsApp report
    cleanup.ts                          # Synchronous job dir cleanup
  agents/
    reviewerAgent.ts                    # Multi-agent code review
    buildHealer.ts                      # Self-healing build (3 attempts)
  cron/
    cleanup.ts                          # 30min: stale sessions + dirs
  utils/
    logger.ts                           # pino structured logging
    redis.ts                            # Shared ioredis connection
```

---

## 23. Build & Run

### Development

```bash
# Install dependencies
npm install

# Type-check only (no emit)
npx tsc --noEmit

# Build TypeScript to dist/
npm run build

# Start Redis
docker-compose up redis -d

# Start worker (separate process)
npm run worker &

# Start API server
npm run dev &

# Expose via ngrok (for WhatsApp webhooks)
ngrok http 3000
```

### Testing

```bash
npm run simulate                      # Simulate webhook with default issue
npm run simulate "fix the login bug"  # Custom issue text
npm run test:whatsapp                 # Send test WhatsApp message
npm run test:git                      # Test git operations
npm run test:claude                   # Test Claude sandbox
```

### Production

```bash
docker-compose up -d   # Redis + API + Worker
```

### Process Management

```bash
# Check running processes
ps aux | grep "node dist/"

# Kill and restart
kill <server_pid> <worker_pid>
node dist/index.js > /tmp/wa_server.log 2>&1 &
node dist/workers/jobWorker.js > /tmp/wa_worker.log 2>&1 &

# Check logs
tail -f /tmp/wa_server.log
tail -f /tmp/wa_worker.log
```

---

## 24. Docker & Sandbox

### docker-compose.yml

```yaml
services:
  redis:
    image: redis:7-alpine
    ports: ["6379:6379"]

  api:
    build: .
    ports: ["3000:3000"]
    env_file: .env
    depends_on: [redis]

  worker:
    build: .
    command: node dist/workers/jobWorker.js
    env_file: .env
    depends_on: [redis]
```

### Claude Code Sandbox (`docker/sandbox/Dockerfile`)

```dockerfile
FROM node:20-slim
RUN npm install -g @anthropic-ai/claude-code
RUN groupadd -g 1001 agent && useradd -u 1001 -g agent agent
USER agent
WORKDIR /workspace
```

**Runtime constraints**:
- `--network claude-sandbox-net` (bridge, allows outbound HTTPS)
- `--memory 1g`
- `--cpus 1`
- `--user 1001:1001` (non-root)
- `--read-only`
- `--tmpfs /tmp:rw,noexec,nosuid,size=256m`

---

## 25. Environment Variables

```env
# ============================
# REQUIRED
# ============================

# WhatsApp Cloud API
WHATSAPP_TOKEN=EAAxxxxxxxxx
WHATSAPP_PHONE_NUMBER_ID=1234567890
WHATSAPP_VERIFY_TOKEN=my-verify-token
WHATSAPP_APP_SECRET=abcdef123456

# Phone whitelist (comma-separated, no + prefix)
ALLOWED_PHONE_NUMBERS=919457005007

# GitHub
GITHUB_TOKEN=ghp_xxxxxxxxxxxx
GITHUB_OWNER=ashish9001
GITHUB_REPO=WAAgent

# ============================
# AUTHENTICATION (pick one)
# ============================

# Option A: API Key
ANTHROPIC_API_KEY=sk-ant-xxxx

# Option B: Subscription (leave ANTHROPIC_API_KEY empty)
CLAUDE_AUTH_DIR=/Users/ashish/.claude
CLAUDE_BIN=/Users/ashish/.npm-global/bin/claude

# ============================
# OPTIONAL
# ============================

GITHUB_DEFAULT_BRANCH=main
REDIS_URL=redis://localhost:6379
PORT=3000
NODE_ENV=development
LOG_LEVEL=info
JOB_TIMEOUT_MS=300000
CLAUDE_MAX_TURNS=25
MAX_JOBS_PER_HOUR=20
RATE_LIMIT_WINDOW_MS=3600000

# Sentry integration
SENTRY_WEBHOOK_SECRET=
SENTRY_AUTO_FIX_THRESHOLD=10
ADMIN_PHONE=919457005007
```

---

## 26. Feature Summary

| Version | Feature | Description |
|---------|---------|-------------|
| v1 | Core Pipeline | WhatsApp -> Clone -> Claude Fix -> Build -> PR |
| v1 | Interactive Buttons | YES/NO for push, ACCEPT/IGNORE for PR |
| v1 | Help/Status/Cancel | Global commands in any state |
| v2 | Severity Triage | CRITICAL/HIGH/MEDIUM/LOW classification |
| v2 | Multi-Agent Review | Reviewer checks diff for bugs, security, scope |
| v2 | Self-Healing Build | Auto-fix build errors (up to 3 attempts) |
| v2 | Auto-Merge | LOW severity + CI pass = auto-merge |
| v2 | Sentry Integration | Auto-create jobs from production errors |
| v2 | Retry from Failed | User types "retry" to resubmit |
| v3 | Surface Scan | Fast file + git history analysis |
| v3 | Deep Analysis | Architecture, conventions, risks (single Claude call) |
| v3 | Profile Caching | 7-day Redis cache with smart invalidation |
| v3 | Understanding Report | WhatsApp-formatted project summary |
| v3 | Confirmation Gate | PROCEED/DETAILS/CANCEL before fix starts |
| v3 | Known Project Fast Path | Cached projects skip analysis + gate |
| v3 | Enriched Prompts | Full project context passed to Claude |
| v3 | 7-Step Pipeline | Expanded from 6 steps with intelligence phase |

---

*Generated for WhatsApp Claude Agent v3 — Project Intelligence + Auto-Detection + Confirmation Gate*
