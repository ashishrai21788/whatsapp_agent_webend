# WhatsApp Claude Agent -- Roadmap & Improvements

> Living document covering planned features, architectural improvements, and the product vision for the WhatsApp Claude Agent platform.
>
> Last updated: 2026-04-09

---

## Table of Contents

1. [Current State Summary](#1-current-state-summary)
2. [Phase 1 -- Quick Wins (1-2 Weeks)](#2-phase-1----quick-wins-1-2-weeks)
3. [Phase 2 -- Core Upgrades (2-4 Weeks)](#3-phase-2----core-upgrades-2-4-weeks)
4. [Phase 3 -- Platform Features (1-2 Months)](#4-phase-3----platform-features-1-2-months)
5. [Phase 4 -- Scale & Enterprise (2-4 Months)](#5-phase-4----scale--enterprise-2-4-months)
6. [Tech Stack Additions Required](#6-tech-stack-additions-required)
7. [Architecture Evolution](#7-architecture-evolution)
8. [Known Gaps & Limitations](#8-known-gaps--limitations)
9. [Priority Matrix](#9-priority-matrix)
10. [Success Metrics](#10-success-metrics)

---

## 1. Current State Summary

### What Works Today

| Capability | Status |
|------------|--------|
| WhatsApp webhook reception with HMAC verification | Done |
| Intent classification (query vs fix) | Done |
| Severity classification (CRITICAL/HIGH/MEDIUM/LOW) | Done |
| Repo cloning, branching, committing, pushing | Done |
| Project intelligence (surface scan + deep analysis + caching) | Done |
| Understanding confirmation gate for new projects | Done |
| Claude Code fix with contextual prompts | Done |
| Reviewer agent (diff validation) | Done |
| Build healer agent (auto-fix build errors) | Done |
| Self-healing build pipeline (up to 3 attempts) | Done |
| Auto-merge for low-risk fixes (LOW + <=3 files + CI green) | Done |
| Manual push confirmation for high-risk fixes | Done |
| PR creation with accept/ignore buttons | Done |
| Sentry integration (auto-create jobs from production errors) | Done |
| Rate limiting per phone (sliding window) | Done |
| Session state machine with Redis persistence | Done |
| Structured logging with Pino | Done |
| Docker Compose deployment | Done |

### What's Missing

- No test execution after fixes
- No persistent job history (Redis-only, lost after 6h)
- No cost/token tracking
- No multi-repo support
- No follow-up conversations on same job
- No image/screenshot input
- No Slack/email notifications
- No web dashboard
- No team/RBAC support
- No rollback capability
- No security scanning (SAST)
- No metrics/observability beyond logs

---

## 2. Phase 1 -- Quick Wins (1-2 Weeks)

These features are low-effort, high-impact improvements that build on existing infrastructure.

### 2.1 Automated Test Execution

**Problem**: The pipeline builds code but never runs tests. A fix that breaks existing tests will be merged.

**Solution**: Add a test runner step between build and push.

**Implementation**:
- Detect test framework (already partially done in `buildService.ts`)
- Run tests after successful build
- Parse test output: pass count, fail count, coverage %
- If tests fail after Claude's fix, feed failures back to fixer agent (like build healer)
- Up to 2 test-heal attempts before failing the job
- Report test results to user via WhatsApp

**New Module**: `src/services/test/testRunner.ts`

**Pipeline Change**:
```
Step 5: Build
Step 5.5: Test (NEW)
  -> detect framework -> run tests
  -> fail? -> test healer agent (up to 2 attempts)
  -> still failing? -> report to user, stop pipeline
Step 6: Push decision
```

**Supported Frameworks**:
| Framework | Detect By | Run Command |
|-----------|-----------|-------------|
| Jest | `jest` in devDependencies | `npx jest --ci --json` |
| Vitest | `vitest` in devDependencies | `npx vitest run --reporter=json` |
| Mocha | `mocha` in devDependencies | `npx mocha --reporter json` |
| Pytest | `pytest` in requirements | `python -m pytest --tb=short -q` |
| Go test | `go.mod` exists | `go test ./... -json` |
| Cargo test | `Cargo.toml` exists | `cargo test --message-format json` |

**Estimated Effort**: 3-4 days

---

### 2.2 Token & Cost Tracking

**Problem**: Each fix uses 3-6 Claude API calls with zero visibility into spend.

**Solution**: Track tokens per step, per job, per user.

**Implementation**:
- Parse Claude CLI JSON output for token counts (input, output, cache tokens)
- Track per step: triage, deep analysis, fixer, reviewer, healer
- Store in Redis hash: `cost:{phone}:{date}` with daily TTL
- Send cost summary with each completed job
- Add `/cost` command: "Your spend today: $2.40 (6 jobs)"

**Data Model**:
```typescript
interface JobCostRecord {
  jobId: string;
  phone: string;
  timestamp: string;
  steps: {
    triage:       { inputTokens: number; outputTokens: number; };
    intelligence: { inputTokens: number; outputTokens: number; };
    fixer:        { inputTokens: number; outputTokens: number; };
    reviewer:     { inputTokens: number; outputTokens: number; };
    healer:       { inputTokens: number; outputTokens: number; };
  };
  totalCostUsd: number;
}
```

**Estimated Effort**: 2 days

---

### 2.3 Follow-Up Conversations

**Problem**: Once a job completes, the session resets. Users can't say "also change the font size" without starting a fresh job.

**Solution**: Add a follow-up window after PR creation.

**Implementation**:
- After `pr_created` state, don't immediately return to `idle`
- New state: `follow_up` with 30-minute inactivity timeout
- User sends additional instructions -> Claude amends the same branch
- Push update to existing PR (no new PR)
- After timeout or user says "done" -> return to `idle`

**State Machine Change**:
```
pr_created -> follow_up (NEW, 30min timeout)
  -> user sends text -> amend branch -> update PR -> stay in follow_up
  -> user says "done" OR timeout -> idle
```

**Estimated Effort**: 2-3 days

---

### 2.4 Screenshot / Image Input

**Problem**: Users can't send screenshots of bugs. They have to describe visual issues in text.

**Solution**: Accept WhatsApp image messages, pass to Claude Vision.

**Implementation**:
- Detect image messages in webhook payload (`message.type === 'image'`)
- Download image via WhatsApp Media API
- Pass image to Claude with the text prompt: "Analyze this screenshot and describe the bug"
- Use extracted description as issue text for the fix pipeline
- Support: screenshots, error dialogs, stack traces in images, UI bugs

**WhatsApp Media Flow**:
```
1. Receive image message -> extract media_id
2. GET https://graph.facebook.com/v19.0/{media_id} -> get download URL
3. Download image bytes
4. Pass to Claude API (vision) for description
5. Use description as issueText in normal pipeline
```

**Estimated Effort**: 2 days

---

### 2.5 GitHub Issue Linking

**Problem**: PRs are created but not linked to GitHub issues. No way to trigger a fix from a GitHub issue number.

**Solution**: Bi-directional GitHub issue integration.

**Implementation**:
- `/fix #42` command: fetch issue title + body from GitHub, use as issueText
- When creating PR, add `Fixes #42` to PR body (GitHub auto-closes issue on merge)
- After merge, post a comment on the issue: "Fixed by #{prNumber}"
- Parse issue references in user's WhatsApp message automatically

**Estimated Effort**: 1-2 days

---

## 3. Phase 2 -- Core Upgrades (2-4 Weeks)

### 3.1 Persistent Job History (Database)

**Problem**: All job data lives in Redis with 6h TTL. No history, no analytics, no audit trail.

**Solution**: Add PostgreSQL for persistent storage.

**Implementation**:
- Add Postgres container to docker-compose
- New tables: `jobs`, `users`, `cost_records`, `pr_records`
- Write job record at each pipeline step (not just completion)
- Add `/history` command: list last N jobs with status + PR links
- Add `/history #jobId` command: full detail of a specific job

**Schema**:
```sql
CREATE TABLE jobs (
  id            UUID PRIMARY KEY,
  phone         VARCHAR(20) NOT NULL,
  issue_text    TEXT NOT NULL,
  intent        VARCHAR(10),       -- 'query' | 'fix'
  severity      VARCHAR(10),       -- 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'
  status        VARCHAR(20),       -- 'queued' | 'running' | 'success' | 'failed'
  pr_url        TEXT,
  pr_merged     BOOLEAN DEFAULT FALSE,
  files_changed TEXT[],
  summary       TEXT,
  cost_usd      DECIMAL(10,4),
  tokens_input  INTEGER,
  tokens_output INTEGER,
  duration_ms   INTEGER,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  completed_at  TIMESTAMPTZ
);

CREATE TABLE users (
  phone         VARCHAR(20) PRIMARY KEY,
  name          VARCHAR(100),
  role          VARCHAR(20) DEFAULT 'developer',
  jobs_total    INTEGER DEFAULT 0,
  cost_total    DECIMAL(10,4) DEFAULT 0,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
```

**Estimated Effort**: 4-5 days

---

### 3.2 Multi-Repo Support

**Problem**: Single repo configured globally. Can't switch between projects.

**Solution**: Per-user repo selection with project-level config.

**Implementation**:
- New table `repos` in Postgres: repo URL, owner, name, custom build cmd, custom test cmd, Claude system prompt
- `/repos` command: list all configured repos
- `/use {repo-name}` command: set active repo for next job
- Per-repo Claude instructions (e.g., "use Tailwind, follow Airbnb style guide")
- Per-repo auto-merge rules (e.g., "never auto-merge on repo X")

**Data Model**:
```typescript
interface RepoConfig {
  id: string;
  name: string;
  url: string;
  owner: string;
  repo: string;
  defaultBranch: string;
  buildCommand?: string;      // Override auto-detection
  testCommand?: string;       // Override auto-detection
  claudePrompt?: string;      // Project-specific instructions
  autoMergeEnabled: boolean;
  autoMergeMaxFiles: number;
  autoMergeSeverities: Severity[];
}
```

**Estimated Effort**: 5-7 days

---

### 3.3 Slack Integration

**Problem**: WhatsApp-only limits team adoption. Not everyone monitors WhatsApp for work.

**Solution**: Add Slack as a parallel notification and command channel.

**Implementation**:
- Slack bot with slash commands: `/claude-fix`, `/claude-query`, `/claude-status`
- Post job updates to a configured Slack channel
- Interactive buttons in Slack (same as WhatsApp: PROCEED, YES/NO, ACCEPT/IGNORE)
- Thread-based conversations (one thread per job)
- User can start via WhatsApp, receive updates on Slack (or vice versa)

**Architecture**:
```
src/services/notifications/
  ├── notificationService.ts    # Abstract interface
  ├── whatsappNotifier.ts       # Existing WhatsApp logic
  └── slackNotifier.ts          # New Slack logic

// Worker calls notificationService, which routes to correct channel
```

**Estimated Effort**: 7-10 days

---

### 3.4 Rollback Capability

**Problem**: If a merged PR breaks production, there's no way to undo it.

**Solution**: One-command rollback with optional Sentry-triggered auto-revert.

**Implementation**:
- `/rollback` command: revert the last merged PR for the active repo
- Creates a revert PR (not force-push) for safety
- Auto-rollback mode: if Sentry detects new errors within 15 minutes of a merge, auto-create revert PR
- Track merge timestamps in Postgres to correlate with Sentry spikes

**Flow**:
```
User: /rollback
  -> Find last merged PR from Postgres
  -> git revert {merge_commit}
  -> Create revert PR
  -> Send PR link to user
  -> Optional: auto-merge revert PR if CI passes

Auto-rollback:
  Sentry error (new, post-merge) -> correlate with recent PR
  -> auto-create revert PR -> notify user -> await confirmation
```

**Estimated Effort**: 4-5 days

---

### 3.5 Security Scanning (SAST)

**Problem**: The reviewer agent checks logic but doesn't scan for security vulnerabilities.

**Solution**: Add a security scan step after Claude's fix.

**Implementation**:
- Run lightweight SAST after fixer, before push
- Option A: Semgrep (open-source, supports 20+ languages)
- Option B: Security-focused Claude prompt (cheaper, no new dependency)
- Option C: Both (Semgrep for known patterns, Claude for logic-level issues)
- Block PR if critical security issue found (hardcoded secrets, SQL injection, XSS)
- Report findings to user with severity + remediation

**New Module**: `src/agents/securityScanner.ts`

**Pipeline Change**:
```
Step 4: Claude Fix + Review
Step 4.5: Security Scan (NEW)
  -> run Semgrep OR security-focused Claude prompt
  -> critical finding? -> block PR, notify user
  -> warning? -> include in PR description
Step 5: Build
```

**Estimated Effort**: 3-4 days

---

## 4. Phase 3 -- Platform Features (1-2 Months)

### 4.1 Web Dashboard

**Problem**: WhatsApp is great for quick interactions but terrible for reviewing diffs, browsing history, or analyzing metrics.

**Solution**: Companion web UI.

**Features**:
- Real-time job progress with step-by-step timeline
- Diff viewer with syntax highlighting (what WhatsApp can't show)
- Job history with filtering (by repo, severity, status, date)
- Cost analytics: charts by day/week/month, per-repo, per-user
- Repo configuration UI (add repos, set custom commands, Claude prompts)
- Team management (add/remove users, set roles)

**Tech Stack**:
- Frontend: Next.js or React + Vite
- API: Extend existing Express server with `/api/*` routes
- Auth: GitHub OAuth (users already have GitHub accounts)
- Real-time: Server-Sent Events (SSE) for live job updates

**Pages**:
```
/                       # Dashboard: active jobs, recent activity
/jobs                   # Job history list with filters
/jobs/:id               # Single job detail: timeline, diff, cost
/repos                  # Repo management
/repos/:id/settings     # Per-repo config
/analytics              # Cost charts, success rates, timing
/team                   # User management (admin only)
```

**Estimated Effort**: 3-4 weeks

---

### 4.2 Scheduled & Recurring Jobs

**Problem**: Some maintenance tasks should run automatically on a schedule.

**Solution**: Cron-based job scheduling.

**Implementation**:
- `/schedule "update dependencies" every monday 9am` command
- `/schedule "run linter and fix" daily` command
- `/schedule list` and `/schedule remove {id}` commands
- Store schedules in Postgres
- Cron runner evaluates schedules, enqueues jobs at the right time
- Results sent via WhatsApp/Slack as usual

**Use Cases**:
| Schedule | What It Does |
|----------|-------------|
| `every monday` | Dependency update PR (like Dependabot) |
| `daily` | Lint fix + format PR |
| `every friday` | Security scan report |
| `on sentry alert` | Already supported via Sentry webhook |

**Estimated Effort**: 5-7 days

---

### 4.3 Advanced CI Integration

**Problem**: Current CI integration only watches GitHub check-runs. Doesn't handle complex workflows.

**Solution**: Deep CI pipeline integration.

**Improvements**:
- Support matrix builds (wait for ALL checks, not just one)
- Parse CI failure logs and send actionable summary to user
- Support GitHub Actions, CircleCI, Travis CI, GitLab CI
- Download and inspect build artifacts
- Detect flaky tests (pass on retry) vs real failures
- Post CI status updates to WhatsApp as they happen

**Estimated Effort**: 7-10 days

---

### 4.4 Conversation Memory

**Problem**: Each job is stateless. Claude doesn't remember previous fixes for the same repo.

**Solution**: Per-repo conversation memory.

**Implementation**:
- Store summaries of past fixes per repo in Postgres
- Include last 5 fix summaries in Claude's prompt context
- "Remember that we fixed the auth middleware last week" becomes automatic
- Track patterns: "This repo frequently has TypeScript type errors in src/api/"
- Use patterns to improve triage accuracy

**Estimated Effort**: 3-4 days

---

### 4.5 Email Notifications & Digest

**Problem**: Not all stakeholders are on WhatsApp or Slack.

**Solution**: Email integration for summaries and digests.

**Implementation**:
- Daily/weekly digest email: all jobs, success rate, cost, PRs created
- Per-job email notification (configurable)
- Email on critical failures (build broken, security issue found)
- Use SendGrid or AWS SES for delivery

**Estimated Effort**: 3-4 days

---

## 5. Phase 4 -- Scale & Enterprise (2-4 Months)

### 5.1 Team & RBAC Support

**Problem**: Currently single-user with phone whitelist. No role separation.

**Solution**: Multi-user system with role-based access.

**Roles**:
| Role | Capabilities |
|------|-------------|
| **Admin** | Configure repos, manage users, set budgets, view all jobs |
| **Developer** | Submit jobs, approve/reject PRs, view own jobs |
| **Viewer** | View job status, receive notifications (read-only) |

**Implementation**:
- User table in Postgres with role field
- Approval chains: CRITICAL fixes require 2 approvals
- Per-user rate limits and cost budgets
- Audit log: who submitted, who approved, when merged

**Estimated Effort**: 2-3 weeks

---

### 5.2 Multi-Provider Git Support

**Problem**: GitHub-only. Teams using GitLab or Bitbucket are excluded.

**Solution**: Abstract git provider behind an interface.

**Implementation**:
```typescript
interface GitProvider {
  cloneRepo(url: string, path: string): Promise<void>;
  createPR(title: string, body: string, branch: string): Promise<PRResult>;
  mergePR(prId: string): Promise<void>;
  closePR(prId: string): Promise<void>;
  getCIStatus(ref: string): Promise<CIStatus>;
}

class GitHubProvider implements GitProvider { ... }  // Existing
class GitLabProvider implements GitProvider { ... }  // New
class BitbucketProvider implements GitProvider { ... } // New
```

**Supported Providers**:
- GitHub (existing)
- GitHub Enterprise (self-hosted)
- GitLab (SaaS + self-hosted)
- Bitbucket Cloud
- Azure DevOps

**Estimated Effort**: 2-3 weeks

---

### 5.3 Metrics, Monitoring & Alerting

**Problem**: No visibility into system health, performance, or reliability beyond logs.

**Solution**: Prometheus metrics + Grafana dashboards + alerting.

**Metrics to Track**:
```
# Job metrics
agent_jobs_total{status, severity, intent}          # Counter
agent_job_duration_seconds{step}                    # Histogram
agent_job_queue_depth                               # Gauge

# Agent metrics
agent_fix_success_rate                              # Gauge
agent_review_rejection_rate                         # Gauge
agent_build_heal_attempts_total                     # Counter
agent_build_heal_success_rate                       # Gauge

# Cost metrics
agent_tokens_used_total{model, step}                # Counter
agent_cost_usd_total{phone, repo}                   # Counter

# System metrics
agent_redis_connections_active                      # Gauge
agent_whatsapp_api_latency_seconds                  # Histogram
agent_github_api_latency_seconds                    # Histogram
agent_claude_api_latency_seconds                    # Histogram

# Error metrics
agent_errors_total{type, step}                      # Counter
agent_whatsapp_send_failures_total                  # Counter
```

**Alerts**:
| Alert | Condition | Severity |
|-------|-----------|----------|
| Worker down | No job processed in 30 min | Critical |
| Redis disconnected | Connection lost > 1 min | Critical |
| High failure rate | >50% jobs failing in 1h | High |
| Queue backlog | >10 jobs waiting > 5 min | Medium |
| Cost spike | Daily cost > 2x average | Medium |
| WhatsApp API errors | >5 send failures in 10 min | High |

**Tech**: `prom-client` (Node.js Prometheus client) + Grafana + Alertmanager

**Estimated Effort**: 1-2 weeks

---

### 5.4 Horizontal Scaling

**Problem**: Single worker with concurrency=2. Large teams will hit throughput limits.

**Solution**: Multi-worker architecture with auto-scaling.

**Implementation**:
- Worker discovers jobs via BullMQ (already supports multiple workers)
- Add Kubernetes manifests for worker auto-scaling (HPA on queue depth)
- Distribute clone directories via shared NFS or S3-backed storage
- Worker health endpoint for liveness/readiness probes
- Graceful shutdown: drain current job before scaling down

**Estimated Effort**: 2 weeks

---

### 5.5 Plugin / Extension System

**Problem**: Every new integration requires code changes to the core pipeline.

**Solution**: Plugin architecture for custom steps.

**Implementation**:
```typescript
interface PipelinePlugin {
  name: string;
  stage: 'pre-fix' | 'post-fix' | 'pre-build' | 'post-build' | 'pre-push' | 'post-merge';
  execute(context: JobContext): Promise<PluginResult>;
}

// Examples:
// - Notify Jira on PR creation
// - Run custom lint rules post-fix
// - Deploy to staging after merge
// - Post to Discord on completion
```

**Estimated Effort**: 2-3 weeks

---

## 6. Tech Stack Additions Required

### Phase 1 (No new dependencies)
All quick wins use existing tech (Redis, child_process, axios).

### Phase 2
| Technology | Purpose | Why This Choice |
|------------|---------|-----------------|
| **PostgreSQL** | Persistent job history, user profiles, repo config | Battle-tested relational DB; complex queries for analytics |
| **pg** (npm) | Postgres client | Lightweight, no ORM overhead |
| **Semgrep** | Security scanning (SAST) | Open-source, 20+ languages, fast |
| **@slack/bolt** | Slack bot framework | Official SDK, handles events + interactions |

### Phase 3
| Technology | Purpose | Why This Choice |
|------------|---------|-----------------|
| **Next.js** or **Vite + React** | Web dashboard | SSR for SEO (Next.js) or pure SPA (Vite) |
| **SendGrid** or **AWS SES** | Email notifications | Reliable delivery, templates |
| **node-cron** | Scheduled jobs | Lightweight, no external scheduler needed |

### Phase 4
| Technology | Purpose | Why This Choice |
|------------|---------|-----------------|
| **prom-client** | Prometheus metrics export | Standard Node.js metrics library |
| **Grafana** | Dashboards & visualization | Industry standard, free tier |
| **Kubernetes** | Container orchestration | Auto-scaling workers based on queue depth |
| **Helm** | K8s package management | Reproducible deployments |

---

## 7. Architecture Evolution

### Current Architecture (v3)
```
WhatsApp -> Express API -> BullMQ/Redis -> Worker -> Claude CLI
                                                  -> GitHub API
                                                  -> WhatsApp API
```

### Target Architecture (v4)
```
                    ┌─────────────┐
                    │ Web Dashboard│
                    │ (Next.js)   │
                    └──────┬──────┘
                           │
WhatsApp ─┐                │
Slack ─────┤    ┌──────────▼──────────┐     ┌─────────────┐
Sentry ────┤───>│   Express API        │────>│  PostgreSQL  │
GitHub ────┤    │   + REST API         │     │  (history)   │
Email ─────┘    └──────────┬──────────┘     └─────────────┘
                           │
                    ┌──────▼──────┐
                    │  BullMQ     │
                    │  (Redis)    │
                    └──────┬──────┘
                           │
              ┌────────────┼────────────┐
              │            │            │
        ┌─────▼────┐ ┌────▼─────┐ ┌────▼─────┐
        │ Worker 1 │ │ Worker 2 │ │ Worker N │   <- Auto-scaled
        │          │ │          │ │          │
        │ Claude   │ │ Claude   │ │ Claude   │
        │ Semgrep  │ │ Semgrep  │ │ Semgrep  │
        │ Tests    │ │ Tests    │ │ Tests    │
        └──────────┘ └──────────┘ └──────────┘
                           │
                    ┌──────▼──────┐
                    │ Prometheus  │───> Grafana
                    │ Metrics     │───> Alertmanager
                    └─────────────┘
```

### Pipeline Evolution

**Current Pipeline (7 steps)**:
```
triage -> clone -> intelligence -> [gate] -> fix+review -> build -> push+PR
```

**Target Pipeline (11 steps)**:
```
triage -> clone -> intelligence -> [gate] -> fix+review
  -> security scan -> build -> test -> [push gate] -> push+PR -> [CI watch + auto-rollback]
```

---

## 8. Known Gaps & Limitations

### Architectural Debt

| Gap | Impact | Effort to Fix |
|-----|--------|---------------|
| No persistent storage beyond Redis | Job history lost after 6h | Medium (add Postgres) |
| Single-repo hardcoded | Can't switch projects | Medium (add repo config) |
| No test execution | Broken tests merged silently | Medium (add test runner) |
| WhatsApp-only notifications | Limited team adoption | High (add Slack, email) |
| No cost visibility | Budget overruns undetected | Low (parse CLI output) |
| No security scanning | Vulnerabilities may be introduced | Medium (add Semgrep) |
| No metrics/alerting | Blind to system health | Medium (add Prometheus) |

### Hardcoded Values That Should Be Configurable

| Setting | Current Value | Config Location |
|---------|--------------|-----------------|
| Session TTL | 6 hours | `sessionService.ts` |
| Clone timeout | 2 minutes | `gitService.ts` |
| Build timeout | 3 minutes | `buildService.ts` |
| Build healer max attempts | 3 | `buildHealer.ts` |
| Reviewer max retries | 2 | `reviewerAgent.ts` |
| Auto-merge threshold | LOW + <=3 files | `jobWorker.ts` |
| Message split length | 3500 chars | `whatsappService.ts` |
| CI poll interval | 30 seconds | `autoMerge.ts` |
| CI poll timeout | 10 minutes | `autoMerge.ts` |
| Worker concurrency | 2 | `jobWorker.ts` |
| Deep analysis timeout | 4 minutes | `deepAnalysis.ts` |
| Profile cache TTL | 7 days | `profileCache.ts` |

### WhatsApp UX Limitations

| Limitation | Workaround |
|------------|-----------|
| No syntax highlighting | Link to GitHub PR for code review |
| No rich diffs | Summary + file list in text |
| 3500-char message limit | Auto-split with `[1/N]` pagination |
| Buttons disappear after reply | Resend options on invalid input |
| No threaded conversations | Session state tracks context |
| No file attachments | Screenshot via image message (Phase 1) |

---

## 9. Priority Matrix

| # | Feature | Impact | Effort | Phase | Priority |
|---|---------|--------|--------|-------|----------|
| 1 | Test execution | Very High | 3-4 days | 1 | P0 |
| 2 | Token/cost tracking | High | 2 days | 1 | P0 |
| 3 | Follow-up conversations | High | 2-3 days | 1 | P0 |
| 4 | Screenshot input | High | 2 days | 1 | P1 |
| 5 | GitHub issue linking | Medium | 1-2 days | 1 | P1 |
| 6 | Persistent job history | High | 4-5 days | 2 | P0 |
| 7 | Multi-repo support | High | 5-7 days | 2 | P0 |
| 8 | Slack integration | Medium | 7-10 days | 2 | P1 |
| 9 | Rollback capability | High | 4-5 days | 2 | P1 |
| 10 | Security scanning | Medium | 3-4 days | 2 | P1 |
| 11 | Web dashboard | High | 3-4 weeks | 3 | P1 |
| 12 | Scheduled jobs | Medium | 5-7 days | 3 | P2 |
| 13 | Advanced CI integration | Medium | 7-10 days | 3 | P2 |
| 14 | Conversation memory | Medium | 3-4 days | 3 | P2 |
| 15 | Email notifications | Low | 3-4 days | 3 | P2 |
| 16 | Team / RBAC | Medium | 2-3 weeks | 4 | P1 |
| 17 | Multi-provider git | Medium | 2-3 weeks | 4 | P2 |
| 18 | Metrics & monitoring | Medium | 1-2 weeks | 4 | P1 |
| 19 | Horizontal scaling | Medium | 2 weeks | 4 | P2 |
| 20 | Plugin system | Low | 2-3 weeks | 4 | P3 |

**Priority Legend**: P0 = Must have, P1 = Should have, P2 = Nice to have, P3 = Future

---

## 10. Success Metrics

### Reliability Metrics (Track from Day 1)
| Metric | Target | How to Measure |
|--------|--------|----------------|
| Fix success rate | >70% | Jobs resulting in merged PR / total fix jobs |
| Build pass rate (first attempt) | >80% | Builds passing without healer / total builds |
| Review approval rate (first attempt) | >60% | Reviews approved first try / total reviews |
| Mean time to PR | <10 min | Timestamp(pr_created) - Timestamp(job_submitted) |
| Auto-merge success rate | >90% | Auto-merged PRs / auto-merge eligible PRs |

### Cost Metrics (After Phase 1)
| Metric | Target | How to Measure |
|--------|--------|----------------|
| Average cost per fix | <$1.00 | Total API cost / number of fix jobs |
| Average cost per query | <$0.20 | Total API cost / number of query jobs |
| Cost per merged PR | <$1.50 | Total API cost / merged PRs |

### Adoption Metrics (After Phase 2)
| Metric | Target | How to Measure |
|--------|--------|----------------|
| Jobs per user per week | >5 | Job count grouped by phone, averaged weekly |
| Repeat usage rate | >80% | Users with >1 job in a week / total active users |
| Time saved per fix | >30 min | Estimated manual time vs agent time |

### Quality Metrics (After Phase 2)
| Metric | Target | How to Measure |
|--------|--------|----------------|
| Post-merge revert rate | <5% | Reverted PRs / total merged PRs |
| Test regression rate | <10% | Fixes that break existing tests / total fixes |
| Security issues introduced | 0 | SAST findings in agent-created PRs |

---

## Appendix: Feature Dependency Graph

```
Phase 1 (no dependencies)
  ├── Test Execution
  ├── Cost Tracking
  ├── Follow-up Conversations
  ├── Screenshot Input
  └── GitHub Issue Linking

Phase 2
  ├── Job History (requires: Postgres)
  ├── Multi-Repo (requires: Postgres, Job History)
  ├── Slack Integration (independent)
  ├── Rollback (requires: Job History)
  └── Security Scanning (independent)

Phase 3
  ├── Web Dashboard (requires: Postgres, Job History)
  ├── Scheduled Jobs (requires: Postgres, Multi-Repo)
  ├── Advanced CI (requires: Multi-Repo)
  ├── Conversation Memory (requires: Postgres)
  └── Email Notifications (independent)

Phase 4
  ├── Team/RBAC (requires: Postgres, Web Dashboard)
  ├── Multi-Provider Git (requires: Multi-Repo)
  ├── Metrics (independent)
  ├── Horizontal Scaling (requires: Metrics)
  └── Plugin System (requires: Multi-Repo, Team/RBAC)
```

---

*This roadmap is a living document. Update it as priorities shift, features ship, or new requirements emerge.*
