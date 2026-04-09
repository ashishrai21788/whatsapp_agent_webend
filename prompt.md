# Clone Intelligence & Fresh Project Onboarding System
## Deep Understanding Before Any Action

**Version:** 1.0.0
**Purpose:** When agent clones a repo for the first time, it must fully
understand the project — architecture, workflow, conventions, entry points —
before it is allowed to fix anything. This document defines every prompt,
every analysis step, and every decision gate.

---

## THE CORE PHILOSOPHY

```
NEVER fix before you understand.
NEVER assume — always verify.
NEVER start from zero — extract all context first.
A wrong fix from misunderstanding is worse than no fix at all.
```

A senior developer joining a new team spends their first week
reading code, understanding architecture, asking questions —
before touching anything. This system does the same thing,
but in minutes instead of days.

---

## TWO SCENARIOS

```
Scenario A: KNOWN PROJECT
  Agent has cloned this repo before
  → Skip deep analysis
  → Use cached ProjectProfile from Redis
  → Only re-analyze changed files
  → Proceed to fix immediately

Scenario B: FRESH PROJECT (first time clone)
  Agent has never seen this repo
  → Run FULL onboarding sequence (7 phases)
  → Build complete ProjectProfile
  → Generate Architecture Document
  → Validate understanding with confirmation gate
  → Cache everything for future jobs
  → Then and only then: proceed to fix
```

---

## FRESH PROJECT ONBOARDING — 7 PHASES

```
Phase 1: Surface Scan          (file fingerprinting — 5 seconds)
Phase 2: Dependency Deep Dive  (package analysis — 10 seconds)
Phase 3: Architecture Mapping  (Claude reads codebase — 2 minutes)
Phase 4: Workflow Discovery    (how does the team work? — 1 minute)
Phase 5: Convention Extraction (how is code written here? — 1 minute)
Phase 6: Risk Assessment       (what areas are dangerous? — 30 seconds)
Phase 7: Understanding Report  (summary + confirmation gate)
         ↓
      GATE: Agent confirms understanding
         ↓
      Proceed to fix
```

---

## PHASE 1: SURFACE SCAN PROMPT

**Runs:** Immediately after clone, before any other analysis
**Method:** File system scan (no Claude API call needed — pure code)
**Output:** `SurfaceScanResult`

```typescript
// src/services/intelligence/surfaceScan.ts

export interface SurfaceScanResult {
  rootFiles: string[];
  rootDirs: string[];
  totalFiles: number;
  totalLines: number;
  filesByExtension: Record<string, number>;
  configFiles: string[];
  hasReadme: boolean;
  readmeContent: string;
  hasChangelog: boolean;
  hasContributing: boolean;
  hasDocs: boolean;
  docsDirectory: string;
  gitInfo: {
    totalCommits: number;
    lastCommitMessage: string;
    lastCommitDate: string;
    totalContributors: number;
    mainBranch: string;
    openBranches: string[];
    lastCommitAuthor: string;
  };
  sizeCategory: 'tiny' | 'small' | 'medium' | 'large' | 'enterprise';
  // tiny: <500 lines, small: <5k, medium: <50k, large: <200k, enterprise: 200k+
}

export async function surfaceScan(repoPath: string): Promise<SurfaceScanResult> {
  const git = simpleGit(repoPath);

  // Count all files and lines
  const allFiles = await glob('**/*', {
    cwd: repoPath,
    ignore: ['node_modules/**', '.git/**', 'dist/**', 'build/**', '*.lock'],
    nodir: true
  });

  let totalLines = 0;
  const filesByExtension: Record<string, number> = {};

  for (const file of allFiles) {
    const ext = path.extname(file).toLowerCase() || 'no-ext';
    filesByExtension[ext] = (filesByExtension[ext] || 0) + 1;

    try {
      const content = fs.readFileSync(path.join(repoPath, file), 'utf8');
      totalLines += content.split('\n').length;
    } catch {}
  }

  // Git history
  const log = await git.log(['--oneline', '-100']);
  const shortlog = await git.raw(['shortlog', '-sn', '--no-merges']);
  const contributors = shortlog.trim().split('\n').length;

  // README
  const readmePath = ['README.md', 'readme.md', 'README.txt', 'README'].find(f =>
    fs.existsSync(path.join(repoPath, f))
  );
  const readmeContent = readmePath
    ? fs.readFileSync(path.join(repoPath, readmePath), 'utf8').slice(0, 3000)
    : '';

  const sizeCategory =
    totalLines < 500    ? 'tiny' :
    totalLines < 5000   ? 'small' :
    totalLines < 50000  ? 'medium' :
    totalLines < 200000 ? 'large' : 'enterprise';

  return {
    rootFiles: fs.readdirSync(repoPath).filter(f =>
      fs.statSync(path.join(repoPath, f)).isFile()
    ),
    rootDirs: fs.readdirSync(repoPath).filter(f =>
      fs.statSync(path.join(repoPath, f)).isDirectory() && !f.startsWith('.')
    ),
    totalFiles: allFiles.length,
    totalLines,
    filesByExtension,
    configFiles: allFiles.filter(f =>
      f.includes('config') || f.includes('.rc') || f.endsWith('.json')
    ),
    hasReadme: !!readmePath,
    readmeContent,
    hasChangelog: fs.existsSync(path.join(repoPath, 'CHANGELOG.md')),
    hasContributing: fs.existsSync(path.join(repoPath, 'CONTRIBUTING.md')),
    hasDocs: fs.existsSync(path.join(repoPath, 'docs')),
    docsDirectory: fs.existsSync(path.join(repoPath, 'docs')) ? 'docs' : '',
    gitInfo: {
      totalCommits: log.total,
      lastCommitMessage: log.latest?.message || '',
      lastCommitDate: log.latest?.date || '',
      totalContributors: contributors,
      mainBranch: (await git.revparse(['--abbrev-ref', 'HEAD'])).trim(),
      openBranches: (await git.branch(['-r'])).all.slice(0, 10),
      lastCommitAuthor: log.latest?.author_name || ''
    },
    sizeCategory
  };
}
```

---

## PHASE 2: DEPENDENCY DEEP DIVE PROMPT

**Runs:** After surface scan
**Method:** Parse all dependency/package files
**Claude Prompt:**

```
DEPENDENCY ANALYSIS TASK

You have been given the following dependency information from a software project.
Analyze it and tell me exactly what this project does and how it's built.

PROJECT SIZE: {sizeCategory} ({totalLines} lines, {totalFiles} files)
LAST COMMIT: "{lastCommitMessage}" by {lastCommitAuthor} on {lastCommitDate}
CONTRIBUTORS: {totalContributors} developers have worked on this

README EXCERPT:
{readmeContent}

ROOT DIRECTORY STRUCTURE:
{rootDirs.join(', ')}

FILES BY TYPE:
{Object.entries(filesByExtension).sort((a,b) => b[1]-a[1]).map(([ext, count]) => `  ${ext}: ${count} files`).join('\n')}

PACKAGE FILES FOUND:
{list of all package/dependency files found}

PACKAGE CONTENTS:
{full contents of package.json / requirements.txt / pubspec.yaml etc.}

Based on ONLY this information, answer:

1. WHAT IS THIS PROJECT?
   - What does this application/library do?
   - Who are the likely users?
   - Is this internal tooling, a customer-facing product, or a library?

2. TECHNOLOGY DECISIONS
   - Why did the team likely choose this tech stack?
   - What are the most important dependencies and why?
   - Are there any unusual or notable technology choices?

3. WHAT I KNOW FOR CERTAIN (high confidence)
   - List everything you can definitively determine from these files

4. WHAT I NEED TO EXPLORE (uncertainties)
   - List specific questions you need to answer by reading the source code
   - These will guide the architecture analysis in the next phase

5. INITIAL RISK FLAGS
   - Any dependencies that are outdated, deprecated, or concerning?
   - Security-sensitive packages that need extra care?
   - Any version conflicts or unusual version constraints?

Be direct and specific. Reference actual package names and versions.
Do not hedge. If you're confident, say so.
```

---

## PHASE 3: ARCHITECTURE MAPPING PROMPT

**Runs:** After dependency analysis
**Method:** Claude Code reads the actual source files
**This is the most important phase**

```
ARCHITECTURE MAPPING — DEEP READ

You are a senior software architect onboarding to a new codebase.
Your goal: build a complete mental model of this system before anyone touches it.

PROJECT CONTEXT (from previous analysis):
{dependencyAnalysisResult}

SURFACE SCAN:
- Size: {sizeCategory} ({totalLines} lines across {totalFiles} files)
- Main language files: {topExtensions}
- Root directories: {rootDirs}

YOUR TASK:
Explore this codebase systematically and answer every question below.
Read actual files — do not guess. If something is unclear, read more files.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 1: ENTRY POINTS & BOOTSTRAPPING
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Find and document:
1. What is the main entry file? (index.ts, main.py, App.tsx, server.js, etc.)
2. What happens at application startup? Walk through the bootstrap sequence step by step.
3. How does the app get configured? (env vars, config files, runtime config)
4. What external services does it connect to at startup? (DB, Redis, external APIs)
5. What is the application's public interface? (HTTP routes, exported functions, CLI commands)

Read these files specifically:
- The main entry point
- The app/server initialization file
- The router/routes configuration
- The config/environment file

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 2: DIRECTORY STRUCTURE & ARCHITECTURE PATTERN
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Explore every top-level directory in src/ (or app/, lib/) and answer:
1. What is the architecture pattern? Choose one:
   - MVC (Model-View-Controller)
   - Feature-based / Vertical slices
   - Clean Architecture / Hexagonal
   - Layered (controllers → services → repositories)
   - Component-based (frontend)
   - Microservices
   - Monolithic
   - Other (describe)

2. Map every directory to its purpose:
   Format: directory/ → what lives here → what it's responsible for

3. What is the data flow? Trace a typical request from entry to response:
   Example: HTTP Request → Router → Controller → Service → Repository → DB → Response

4. How are modules/features organized?
   - Does each feature have its own folder?
   - Are there shared utilities? Where?
   - Is there a clear separation of concerns?

5. What are the MOST IMPORTANT files every developer must know?
   List the top 10 files with: path + one-line description of why it matters

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 3: DATA LAYER
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. What databases or data stores are used?
2. How is the database accessed? (ORM, raw queries, query builder)
3. Where are the data models/schemas defined?
4. Is there a migrations system? Where are migrations stored?
5. How is data validation done? (Zod, Joi, class-validator, Pydantic, etc.)
6. Are there any caching layers? (Redis, in-memory, CDN)
7. Read 2-3 model/schema files and document the main entities:
   - What are the core domain objects?
   - How are they related?

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 4: AUTHENTICATION & AUTHORIZATION
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

This is CRITICAL for safe bug fixing. Understand thoroughly:
1. Is there authentication? How is it implemented?
   (JWT, sessions, OAuth, API keys, magic links, etc.)
2. Where is the auth middleware/guard?
3. How are protected routes defined?
4. Are there different user roles/permissions?
5. Where are auth tokens validated?
6. Are there any security-sensitive operations?
   (payment processing, PII handling, admin functions)

⚠️ FLAG any auth-related files — they require extra caution when modified

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 5: API & INTEGRATION LAYER
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. What external APIs or services does this project call?
   (Payment APIs, email services, SMS, cloud services, etc.)
2. Where are these integrations defined?
3. How are API keys/secrets managed?
4. Are there webhooks received from external services?
5. How are API errors handled?
6. Is there retry logic for external calls?
7. Are there rate limits being respected?

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 6: ERROR HANDLING & LOGGING
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. How are errors handled globally? (global error handler, try/catch patterns)
2. What is the error response format for APIs?
3. Is there a custom error class hierarchy? Read it.
4. How is logging done? (console, winston, pino, python logging, etc.)
5. Are errors sent to an external service? (Sentry, Datadog, Bugsnag)
6. Read the global error handler file and document how it works

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 7: TESTING INFRASTRUCTURE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. Where are tests located?
2. What testing framework is used?
3. Read 2-3 existing test files and document the pattern:
   - How are tests structured?
   - What is mocked vs real?
   - Are there test factories or fixtures?
   - How is the test database/environment set up?
4. What is the test coverage like? (read coverage config if present)
5. Are there integration tests? E2E tests?
6. How do you run only tests for a specific feature?

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 8: DEVELOPMENT WORKFLOW
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Read: package.json scripts, Makefile, CI config, CONTRIBUTING.md

1. What is the git branching strategy?
   (main only, git flow, trunk-based, feature branches)
2. Are there branch naming conventions?
   (feature/, fix/, hotfix/, etc.)
3. Are there commit message conventions?
   (Conventional Commits, custom format)
4. Is there a PR template? Read it.
5. What CI/CD checks run on PRs?
   (linting, type check, tests, build)
6. Are there pre-commit hooks? (husky, lefthook)
7. What must pass before a PR can be merged?

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 9: CODE CONVENTIONS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Read 5-10 source files across different parts of the codebase and document:

1. NAMING CONVENTIONS:
   - Files: (kebab-case, camelCase, PascalCase)
   - Functions: (camelCase, snake_case)
   - Classes: (PascalCase)
   - Constants: (UPPER_SNAKE_CASE, camelCase)
   - Components: (PascalCase)
   - Interfaces/Types: (PascalCase, I-prefix, T-prefix)

2. IMPORT STYLE:
   - Relative vs absolute imports?
   - Is there a path alias setup? (@/, ~/src/, etc.)
   - Import ordering convention?

3. ASYNC PATTERNS:
   - async/await vs Promises vs callbacks?
   - Is there consistent error handling in async code?

4. COMPONENT/FUNCTION SIZE:
   - Are functions kept small and focused?
   - Is there a clear single responsibility pattern?

5. COMMENTS & DOCUMENTATION:
   - Are there JSDoc/TSDoc comments?
   - How are complex algorithms documented?
   - Are there inline comments for non-obvious code?

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SECTION 10: KNOWN COMPLEXITY & RISK AREAS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Based on everything you've read:
1. What are the most complex parts of this codebase?
2. Which files/modules have the most dependencies (high coupling)?
3. Are there any obvious technical debt areas?
4. Are there any TODO/FIXME/HACK comments? List them.
5. Which areas should be touched with EXTRA CAUTION?
   Mark each as: 🔴 CRITICAL (auth, payments) | 🟡 CAREFUL (complex logic) | 🟢 SAFE (utilities)

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
OUTPUT FORMAT
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Return a structured JSON document:
{
  "projectSummary": "2-3 sentence description of what this project is",
  "architecturePattern": "name of pattern",
  "entryPoint": "path/to/entry.ts",
  "bootstrapSequence": ["step 1", "step 2", "step 3"],
  "directoryMap": {
    "src/controllers": "HTTP request handlers",
    "src/services": "Business logic layer",
    "...": "..."
  },
  "dataFlow": "Request → Router → Controller → Service → Repository → DB",
  "criticalFiles": [
    { "path": "src/app.ts", "reason": "Application entry point and middleware setup" }
  ],
  "dataLayer": {
    "databases": ["postgresql"],
    "orm": "prisma",
    "mainEntities": ["User", "Order", "Product"],
    "migrationPath": "prisma/migrations"
  },
  "authSystem": {
    "type": "JWT",
    "guardFile": "src/middleware/auth.ts",
    "protectedRoutePattern": "@UseGuards(AuthGuard)",
    "sensitiveFiles": ["src/auth/auth.service.ts"]
  },
  "testingPattern": {
    "framework": "jest",
    "structure": "describe/it blocks with beforeEach setup",
    "mockingApproach": "jest.mock() for external services",
    "testUtilsPath": "src/test-utils/"
  },
  "conventions": {
    "fileNaming": "kebab-case",
    "functionNaming": "camelCase",
    "importStyle": "absolute with @/ alias",
    "asyncPattern": "async/await with try/catch"
  },
  "workflow": {
    "branchStrategy": "feature branches from main",
    "branchNaming": "fix/{ticket-id}-description",
    "commitConvention": "conventional commits",
    "ciChecks": ["lint", "type-check", "test", "build"]
  },
  "riskAreas": [
    { "path": "src/payments/", "level": "CRITICAL", "reason": "Stripe integration" },
    { "path": "src/auth/", "level": "CRITICAL", "reason": "Authentication logic" },
    { "path": "src/utils/crypto.ts", "level": "CAREFUL", "reason": "Encryption utilities" }
  ],
  "technicalDebt": [
    { "file": "src/legacy/oldService.ts", "issue": "TODO: refactor this entire file" }
  ],
  "agentRecommendations": []
}
```

---

## PHASE 4: WORKFLOW DISCOVERY PROMPT

**Runs:** After architecture mapping
**Reads:** `.github/`, `CONTRIBUTING.md`, `Makefile`, CI configs, PR templates

```
WORKFLOW DISCOVERY TASK

You are examining how the development team works together.
This determines how our automated agent must behave to fit into their process.

READ THESE FILES (if they exist):
- .github/PULL_REQUEST_TEMPLATE.md
- .github/workflows/*.yml (all CI workflow files)
- CONTRIBUTING.md
- .github/CONTRIBUTING.md
- .husky/ (pre-commit hooks)
- .commitlintrc or commitlint.config.js
- .github/CODEOWNERS
- Makefile
- scripts/ directory (any helper scripts)

ANSWER THESE QUESTIONS:

1. BRANCH STRATEGY
   What is the branching model?
   - Look at: existing branch names in git log, CONTRIBUTING.md
   - Is there a main/master only? develop branch? release branches?
   - What naming pattern do feature/fix branches use?
   - Example patterns:
     * feature/TICKET-123-description
     * fix/bug-description
     * hotfix/critical-issue

2. COMMIT MESSAGE FORMAT
   What format are commit messages in?
   - Read last 20 commit messages: git log --oneline -20
   - Is it Conventional Commits? (feat:, fix:, chore:, etc.)
   - Custom format? (TICKET-123: description)
   - No convention?
   - Show 3 example messages from the repo

3. PR REQUIREMENTS
   What must a PR have to be mergeable?
   - Read PR template if exists
   - Read CI workflow files to find required checks
   - Are there required reviewers? (CODEOWNERS)
   - Minimum approvals required?
   - Must all CI checks pass?
   - Any size limits on PRs?

4. CI/CD PIPELINE
   What automated checks run on every PR?
   Read ALL .github/workflows/*.yml files and list:
   - Every check that runs
   - What command it runs
   - Which branch it runs on
   - Whether it's required or optional
   Example output:
     [REQUIRED] Lint: npm run lint
     [REQUIRED] Type Check: npm run type-check
     [REQUIRED] Tests: npm run test
     [OPTIONAL] Coverage: npm run test:coverage
     [REQUIRED] Build: npm run build

5. CODE REVIEW CULTURE
   What kind of reviewer is this team?
   - Are there detailed review comments in git log?
   - Is there a code review checklist?
   - Are there coding standards docs?

6. DEPLOYMENT PROCESS
   How does code get to production?
   - Does merging to main auto-deploy?
   - Is there a staging environment?
   - Manual deployment step?
   - Read any deployment scripts or CI deploy jobs

RETURN AS JSON:
{
  "branchStrategy": {
    "model": "feature-branch",
    "mainBranch": "main",
    "branchPattern": "fix/{jobId}-{description}",
    "protectedBranches": ["main", "develop"]
  },
  "commitConvention": {
    "format": "conventional",
    "pattern": "fix(scope): description",
    "examples": ["fix(auth): handle uppercase email", "feat(api): add rate limiting"]
  },
  "prRequirements": {
    "template": "## What changed\n## Why\n## Testing",
    "requiredChecks": ["lint", "test", "build"],
    "requiredApprovals": 1,
    "codeowners": { "src/payments/": "@payments-team" }
  },
  "ciPipeline": [
    { "name": "Lint", "command": "npm run lint", "required": true },
    { "name": "Tests", "command": "npm run test", "required": true },
    { "name": "Build", "command": "npm run build", "required": true }
  ],
  "deploymentProcess": {
    "autoDeployOnMerge": true,
    "targetEnvironment": "production",
    "deployBranch": "main"
  },
  "agentBranchName": "fix/agent-{jobId}",
  "agentCommitMessage": "fix({scope}): {summary}",
  "agentPRBody": "## What changed\n{summary}\n\n## Why\n{issueText}\n\n## Files changed\n{filesList}\n\n## Testing\n- [ ] Automated tests pass\n- [ ] Manual testing done"
}
```

---

## PHASE 5: CONVENTION EXTRACTION PROMPT

**Runs:** After workflow discovery
**Reads:** 10+ source files across the codebase

```
CODE CONVENTION EXTRACTION

You are extracting the unwritten rules of this codebase.
These are the patterns that every developer on this team follows
without thinking — because they've been doing it for months.

Your goal: make our AI agent write code that looks like it was written
by a human on this team, not by an outsider.

READ THESE FILES (read actual content, not just names):
1. Pick 3 files from the main feature/module directory
2. Pick 2 service/utility files
3. Pick 2 test files
4. Pick 1 type/interface definition file
5. Pick 1 configuration file
6. Pick the main entry point file

ANALYZE AND DOCUMENT:

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1. FILE STRUCTURE TEMPLATE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Show me the typical structure of a file in this codebase.
Example:
  // 1. Imports (external first, then internal)
  // 2. Constants/config
  // 3. Type definitions
  // 4. Main class/function
  // 5. Helper functions
  // 6. Export

Show a real example from the codebase.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
2. ERROR HANDLING PATTERN
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

How does THIS codebase handle errors? Show real examples.

Options:
  A. try/catch everywhere with manual error creation
  B. Custom Result<T, E> type (functional error handling)
  C. Custom error classes thrown and caught globally
  D. Express error middleware
  E. Zod/validation at boundaries
  F. Combination (describe which parts use which)

Show the ACTUAL error handling pattern from a real file.
Show the custom error class if it exists.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
3. FUNCTION SIGNATURE PATTERN
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Show examples of how functions are typically written:
- Are parameters typed individually or as an options object?
- Are return types always explicit?
- Are functions documented with JSDoc?
- Async patterns used?

Show 3 real function signatures from the codebase.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
4. IMPORT/EXPORT PATTERN
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- Named exports or default exports?
- Barrel files (index.ts that re-exports)?
- Path aliases used? (@/components, ~/utils)
- How are types imported? (import type, inline import)

Show the import section of 3 different files.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
5. TEST FILE PATTERN
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Show me a complete test file structure.
How are tests organized?
What is the mocking pattern?
Is there a standard beforeEach/afterEach setup?

Show the structure of a real test file (not the full content,
just the structure with placeholder test names).

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
6. THE "SMELL TEST"
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

If our AI agent wrote this code, would it look out of place?

List 5 things that would make code look "wrong" in this codebase:
Examples:
  ❌ Using var instead of const/let
  ❌ Default exports (this codebase uses named exports only)
  ❌ Callback style (this codebase uses async/await everywhere)
  ❌ Raw SQL (this codebase always uses Prisma)
  ❌ console.log (this codebase uses Winston logger)

And 5 things that would make it look "right":
Examples:
  ✅ Options object pattern for functions with >2 params
  ✅ Zod validation on all external inputs
  ✅ Custom AppError class for all thrown errors
  ✅ Logger with structured fields: logger.info('msg', { key: value })
  ✅ Service layer handles all business logic, controllers just call services

RETURN AS JSON:
{
  "fileStructure": "imports → constants → types → implementation → exports",
  "errorHandlingPattern": {
    "style": "custom-error-classes",
    "errorBaseClass": "src/errors/AppError.ts",
    "example": "throw new NotFoundError('User not found')"
  },
  "functionStyle": {
    "parameterStyle": "options-object for 3+ params",
    "returnTypes": "always explicit",
    "asyncPattern": "async/await",
    "documentation": "JSDoc for public functions only"
  },
  "importStyle": {
    "type": "named-exports",
    "pathAlias": "@/",
    "typeImports": "import type { X } from '...'",
    "barrelFiles": true
  },
  "testStructure": {
    "grouping": "describe by feature, it for each case",
    "mockingStyle": "jest.mock at top, mock implementations in beforeEach",
    "setupPattern": "beforeEach resets all mocks"
  },
  "codeSmells": [
    "❌ Using any type in TypeScript",
    "❌ Direct database queries in controllers",
    "❌ console.log instead of logger"
  ],
  "correctPatterns": [
    "✅ Zod schemas for all request validation",
    "✅ Repository pattern for all DB access",
    "✅ Logger.info() with structured data object"
  ]
}
```

---

## PHASE 6: RISK ASSESSMENT PROMPT

**Runs:** After convention extraction

```
RISK ASSESSMENT FOR AUTOMATED AGENT

You are assessing which parts of this codebase are safe vs dangerous
for an automated AI agent to modify without human supervision.

ARCHITECTURE CONTEXT:
{architectureAnalysis}

ANSWER THESE QUESTIONS:

1. ABSOLUTE NO-TOUCH ZONES 🔴
   Files/directories the agent must NEVER modify without explicit permission:
   - Authentication and authorization code
   - Payment processing
   - Cryptography and security functions
   - Database migration files (existing ones)
   - Environment configuration files
   - External API integration credentials
   - User PII handling code

   For each: path + reason why it's dangerous

2. HIGH CAUTION ZONES 🟡
   Files that CAN be modified but require extra verification:
   - Shared utility functions (many dependents)
   - Core business logic
   - Database model definitions
   - API route definitions (changing these breaks clients)
   - State management stores
   - Global middleware

   For each: path + specific cautions

3. SAFE MODIFICATION ZONES 🟢
   Files that are low-risk to modify:
   - Feature-specific components
   - Isolated utility functions
   - Test files
   - New files (creating, not modifying)
   - Configuration that doesn't affect security

4. DEPENDENCY BLAST RADIUS MAP
   Which files are imported by the most other files?
   (High import count = high blast radius = high caution)
   List top 10 most-imported files.

5. AGENT SAFETY RULES FOR THIS PROJECT
   Based on this specific codebase, list 10 rules the agent must follow:
   Examples:
   - "Never modify files in src/payments/ — use existing payment utilities"
   - "Always use the logger utility, never console.log"
   - "Run prisma generate after any schema changes"
   - "Auth middleware must be applied to all new routes"

RETURN AS JSON:
{
  "noTouchZones": [
    {
      "path": "src/auth/",
      "reason": "Authentication logic — any error here locks out all users",
      "rule": "NEVER_MODIFY"
    }
  ],
  "highCautionZones": [
    {
      "path": "src/utils/",
      "reason": "Shared utilities imported by 40+ files",
      "rule": "MODIFY_WITH_FULL_TEST_SUITE",
      "importedByCount": 40
    }
  ],
  "safeZones": [
    {
      "path": "src/features/profile/",
      "reason": "Self-contained feature with own tests"
    }
  ],
  "topImportedFiles": [
    { "path": "src/utils/logger.ts", "importedBy": 67 },
    { "path": "src/db/client.ts", "importedBy": 43 }
  ],
  "projectSpecificRules": [
    "Never modify existing migration files in prisma/migrations/",
    "Always run 'npx prisma generate' after schema.prisma changes",
    "Use logger.info() not console.log()",
    "New API routes must have authentication middleware"
  ]
}
```

---

## PHASE 7: UNDERSTANDING REPORT & CONFIRMATION GATE

**This is the gate. The agent cannot proceed until this passes.**

### 7A — Generate Understanding Report

After all 6 phases, generate a human-readable report:

```typescript
// src/services/intelligence/understandingReport.ts

export function generateUnderstandingReport(
  scan: SurfaceScanResult,
  profile: ProjectProfile,
  architecture: ArchitectureAnalysis,
  workflow: WorkflowAnalysis,
  conventions: ConventionAnalysis,
  risks: RiskAssessment
): string {
  return `
🔍 *PROJECT UNDERSTANDING REPORT*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📦 *${profile.projectName}*
${architecture.projectSummary}

🏗️ *Architecture*
Pattern: ${architecture.architecturePattern}
Data flow: ${architecture.dataFlow}
Entry: ${architecture.entryPoint}

💻 *Stack*
Platform:  ${profile.platform}
Language:  ${profile.language}
Framework: ${profile.primaryFramework}
Database:  ${profile.databases?.join(', ') || 'none'}
${profile.hasORM ? `ORM:       ${profile.ormType}` : ''}
${profile.stateManagement ? `State:     ${profile.stateManagement}` : ''}

🔧 *Commands*
Build: \`${profile.buildCommand}\`
Test:  \`${profile.testCommand}\`
Dev:   \`${profile.devCommand}\`
${profile.hasMigrations ? `DB:    \`${profile.migrationCommand}\`` : ''}

📏 *Codebase Size*
${scan.sizeCategory.toUpperCase()} — ${scan.totalLines.toLocaleString()} lines
${scan.totalFiles} files | ${scan.gitInfo.totalContributors} contributors
Last commit: "${scan.gitInfo.lastCommitMessage}"

🌿 *Git Workflow*
Branch: ${workflow.branchStrategy.model}
My branch will be: \`${workflow.agentBranchName}\`
Commit format: \`${workflow.agentCommitMessage}\`
CI checks: ${workflow.ciPipeline.filter(c => c.required).map(c => c.name).join(', ')}

⚠️ *Risk Zones (I will not touch these)*
${risks.noTouchZones.map(z => `🔴 ${z.path} — ${z.reason}`).join('\n')}

✅ *I understand this project and I'm ready to fix the bug.*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Reply *PROCEED* to start the fix
Reply *DETAILS* for full architecture report
Reply *CANCEL* to abort
`;
}
```

### 7B — Agent Self-Validation Prompt

Before sending the report, Claude must pass this internal check:

```
SELF-VALIDATION — DO NOT PROCEED UNTIL ALL ANSWERS ARE YES

Answer YES or NO to each question.
If any answer is NO, go back and read more files until you can answer YES.

UNDERSTANDING CHECKLIST:
[ ] I know what this application does and who uses it
[ ] I know the main entry point file
[ ] I know how a request flows through the system end-to-end
[ ] I know where the bug is likely located based on the description
[ ] I know which files are safe vs dangerous to modify
[ ] I know the exact build command and test command
[ ] I know the package manager being used
[ ] I know the naming and coding conventions
[ ] I know the error handling pattern
[ ] I know the git branch naming convention for this project
[ ] I know if there are database migrations needed for any schema changes
[ ] I know the CI/CD checks that must pass
[ ] I know at least 5 project-specific rules I must follow

CONFIDENCE SCORE: {count of YES answers}/13

If confidence < 10/13:
→ List which items are NO
→ Read more files to answer them
→ Re-run self-validation

If confidence >= 10/13:
→ Generate Understanding Report
→ Send to user
→ Wait for PROCEED confirmation
```

### 7C — User Confirmation Handler

```typescript
// In messageHandler.ts

if (state === 'awaiting_understanding_confirm') {
  const text = message.toUpperCase();

  if (text === 'PROCEED') {
    // Cache the profile — don't re-analyze next time
    await cacheProjectProfile(session.repoUrl, session.architectureDoc);
    await updateState(phone, 'claude_running');
    await sendMessage(phone, '🚀 Starting the fix now with full project understanding...');
    await agentQueue.add('run-fix', { ...session });

  } else if (text === 'DETAILS') {
    // Send full architecture document
    const fullDoc = buildFullArchitectureDoc(session.architectureDoc);
    // Split into multiple messages if too long
    const chunks = splitIntoChunks(fullDoc, 1000);
    for (const chunk of chunks) {
      await sendMessage(phone, chunk);
      await sleep(500); // avoid rate limits
    }
    // Re-send the confirmation prompt
    await sendMessage(phone, 'Reply *PROCEED* to start the fix or *CANCEL* to abort.');

  } else if (text === 'CANCEL') {
    await cleanupJob(session.jobId);
    await clearSession(phone);
    await sendMessage(phone, '❌ Cancelled. Send a new issue anytime.');

  } else {
    await sendMessage(phone,
      'Please reply:\n*PROCEED* — start the fix\n*DETAILS* — see full architecture report\n*CANCEL* — abort'
    );
  }
}
```

---

## AGENT SUGGESTIONS SYSTEM

The agent doesn't just fix bugs — it proactively suggests improvements
based on what it learned during the architectural analysis.

### Suggestion Generation Prompt

```
PROACTIVE SUGGESTIONS

You have just completed a deep architectural analysis of this project.
Based on what you found, generate actionable suggestions for the team.

ARCHITECTURE FINDINGS:
{architectureAnalysis}

RISK ASSESSMENT:
{riskAssessment}

TECHNICAL DEBT FOUND:
{technicalDebt}

Generate suggestions in these categories:

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1. IMMEDIATE CONCERNS 🔴 (should be fixed now)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Things that are actively dangerous or broken.
Examples:
- Missing error handling in critical paths
- Hardcoded secrets or credentials
- SQL injection vulnerabilities
- Missing authentication on routes

Format each as:
{
  "type": "immediate",
  "title": "Missing authentication on /api/admin routes",
  "file": "src/routes/admin.ts",
  "description": "Routes in admin.ts do not have authentication middleware applied",
  "impact": "Any user can access admin functions",
  "suggestedFix": "Add authMiddleware to all routes in admin.ts"
}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
2. ARCHITECTURE IMPROVEMENTS 🟡 (should be planned)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Things that work but could be significantly better.
Examples:
- No database connection pooling
- Missing request validation layer
- No retry logic on external API calls
- Business logic in controllers instead of services

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
3. CODE QUALITY WINS 🟢 (nice to have)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Small improvements that would clean up the codebase.
Examples:
- Inconsistent error handling in utility functions
- Duplicate code that could be extracted
- Missing TypeScript types in some files
- Test coverage gaps in critical paths

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
4. MISSING INFRASTRUCTURE 🔵 (would help the team)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Things that don't exist but would significantly help:
Examples:
- No health check endpoint
- No rate limiting
- No request logging middleware
- No graceful shutdown handling
- Missing environment variable validation

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
5. DEPENDENCY CONCERNS 🟠 (should be aware of)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- Outdated major versions
- Deprecated packages
- Known security vulnerabilities
- Unnecessary dependencies that add bloat

IMPORTANT RULES FOR SUGGESTIONS:
- Only suggest things you actually found evidence of in the code
- Be specific — reference actual files and line numbers
- Prioritize by impact — what would help the most
- Keep each suggestion actionable — not vague advice
- Maximum 3 suggestions per category
- If you found nothing concerning in a category, say "None found"

RETURN AS JSON array of suggestion objects.
```

### Sending Suggestions to User

```typescript
// After the understanding report, send suggestions separately

export async function sendSuggestionsToUser(
  phone: string,
  suggestions: Suggestion[]
): Promise<void> {
  const immediate = suggestions.filter(s => s.type === 'immediate');
  const improvements = suggestions.filter(s => s.type === 'architecture');

  if (immediate.length > 0) {
    const msg = `💡 *While analyzing your project, I found ${immediate.length} immediate concern(s):*\n\n` +
      immediate.map(s =>
        `🔴 *${s.title}*\n${s.description}\nImpact: ${s.impact}`
      ).join('\n\n') +
      '\n\nReply *FIX-SUGGESTIONS* if you want me to fix these too.';
    await sendMessage(phone, msg);
  }

  if (improvements.length > 0) {
    await sendMessage(phone,
      `📋 *Architecture suggestions:*\n\n` +
      improvements.map((s, i) => `${i + 1}. ${s.title}\n   ${s.description}`).join('\n\n') +
      '\n\nThese are noted. Focus on your bug fix first.'
    );
  }
}
```

---

## CACHING SYSTEM — DON'T ANALYZE TWICE

```typescript
// src/services/intelligence/profileCache.ts

const CACHE_TTL = 60 * 60 * 24 * 7; // 7 days
const CACHE_KEY = (repoUrl: string) =>
  `project-profile:${Buffer.from(repoUrl).toString('base64')}`;

export async function getCachedProfile(
  repoUrl: string
): Promise<ProjectProfile | null> {
  const cached = await redis.get(CACHE_KEY(repoUrl));
  return cached ? JSON.parse(cached) : null;
}

export async function cacheProfile(
  repoUrl: string,
  profile: ProjectProfile
): Promise<void> {
  await redis.setex(CACHE_KEY(repoUrl), CACHE_TTL, JSON.stringify(profile));
}

export async function invalidateCache(repoUrl: string): Promise<void> {
  await redis.del(CACHE_KEY(repoUrl));
}

// Smart cache invalidation — if many files changed, re-analyze
export async function shouldReanalyze(
  repoPath: string,
  cachedProfile: ProjectProfile
): Promise<boolean> {
  const git = simpleGit(repoPath);
  const log = await git.log(['--since=7 days ago', '--name-only']);

  const changedFiles = log.all.flatMap(c => c.diff?.files?.map(f => f.file) || []);
  const architecturalFiles = changedFiles.filter(f =>
    f.includes('package.json') ||
    f.includes('tsconfig') ||
    f.includes('prisma/schema') ||
    f.includes('app.ts') ||
    f.includes('index.ts') ||
    f.endsWith('.config.ts') ||
    f.endsWith('.config.js')
  );

  // Re-analyze if >5 architectural files changed in last 7 days
  return architecturalFiles.length > 5;
}
```

---

## COMPLETE WORKER FLOW WITH INTELLIGENCE

```typescript
// src/workers/jobWorker.ts — complete sequence

async function processJob(job: Job<AgentJobPayload>) {
  const { phone, issueText, jobId, repoUrl } = job.data;
  const logger = createJobLogger(jobId);

  try {
    // ── STEP 1: Clone repo ──────────────────────────
    await updateState(phone, 'cloning');
    await sendMessage(phone, '📥 Cloning repository...');
    const repoPath = await cloneRepo(jobId);
    logger.info('Repo cloned', { repoPath });

    // ── STEP 2: Check cache ─────────────────────────
    let profile = await getCachedProfile(repoUrl);
    const isFirstTime = !profile;

    if (profile) {
      const needsReanalysis = await shouldReanalyze(repoPath, profile);
      if (needsReanalysis) {
        logger.info('Cache invalidated — re-analyzing project');
        profile = null;
      }
    }

    // ── STEP 3: Fresh project onboarding ────────────
    if (!profile) {
      await updateState(phone, 'analyzing_project');

      if (isFirstTime) {
        await sendMessage(phone,
          `🔍 *First time seeing this project!*\n\n` +
          `Running deep architectural analysis...\n` +
          `This takes 2-3 minutes but only happens once.\n` +
          `Future jobs on this project will skip this step.`
        );
      } else {
        await sendMessage(phone, '🔄 Project changed significantly — re-analyzing...');
      }

      // Phase 1: Surface scan
      await sendMessage(phone, '📊 Phase 1/6: Scanning project structure...');
      const scan = await surfaceScan(repoPath);

      // Phase 2: Dependency analysis
      await sendMessage(phone, '📦 Phase 2/6: Analyzing dependencies...');
      profile = await analyzeProject(repoPath);

      // Phase 3: Architecture mapping
      await sendMessage(phone, '🏗️ Phase 3/6: Mapping architecture...');
      const architecture = await architectureMapping(repoPath, profile);

      // Phase 4: Workflow discovery
      await sendMessage(phone, '🌿 Phase 4/6: Learning git workflow...');
      const workflow = await workflowDiscovery(repoPath);

      // Phase 5: Convention extraction
      await sendMessage(phone, '📏 Phase 5/6: Extracting code conventions...');
      const conventions = await conventionExtraction(repoPath);

      // Phase 6: Risk assessment
      await sendMessage(phone, '⚠️ Phase 6/6: Assessing risk areas...');
      const risks = await riskAssessment(repoPath, architecture);

      // Merge everything into profile
      profile = mergeIntoProfile(profile, architecture, workflow, conventions, risks);

      // Cache for future use
      await cacheProfile(repoUrl, profile);
      logger.info('Project profile cached', { confidence: profile.detectionConfidence });

      // Generate and send suggestions
      const suggestions = await generateSuggestions(architecture, risks);
      if (suggestions.length > 0) {
        await sendSuggestionsToUser(phone, suggestions);
      }

      // Send understanding report & wait for confirmation
      const report = generateUnderstandingReport(scan, profile, architecture, workflow, conventions, risks);
      await sendMessage(phone, report);
      await setSession(phone, {
        state: 'awaiting_understanding_confirm',
        profile: JSON.stringify(profile),
        architectureDoc: JSON.stringify(architecture)
      });

      // GATE: Do not proceed until user confirms
      return; // Worker stops here — resumes when user replies PROCEED

    } else {
      // Known project — skip analysis, inform user
      logger.info('Using cached project profile', { confidence: profile.detectionConfidence });
      await sendMessage(phone,
        `✅ I know this project!\n` +
        `*${profile.projectName}* (${profile.primaryFramework} · ${profile.language})\n\n` +
        `🤖 Starting the fix immediately...`
      );
    }

    // ── STEP 4: Build contextual prompt ─────────────
    await updateState(phone, 'claude_running');
    const relevantFiles = await getRelevantContext(issueText).catch(() => []);
    const similarBugs = await buildHistoryContext(issueText).catch(() => '');
    const prompt = buildContextualPrompt(issueText, profile, '', similarBugs, relevantFiles);

    // ── STEP 5: Run Claude Code ──────────────────────
    await sendMessage(phone, '🤖 Claude Code is fixing the issue with full project context...');
    const claudeResult = await runClaudeCode(repoPath, prompt, jobId, logger);

    // ... rest of the flow (build, preview, push, PR)

  } finally {
    // Always cleanup
    cleanupJob(jobId, logger);
  }
}
```

---

## EXAMPLE: WHAT USER SEES ON FIRST TIME

```
You:  "The login button doesn't work when email has uppercase letters"

Bot:  📥 Cloning repository...

Bot:  🔍 First time seeing this project!
      Running deep architectural analysis...
      This takes 2-3 minutes but only happens once.
      Future jobs on this project will skip this step.

Bot:  📊 Phase 1/6: Scanning project structure...
Bot:  📦 Phase 2/6: Analyzing dependencies...
Bot:  🏗️ Phase 3/6: Mapping architecture...
Bot:  🌿 Phase 4/6: Learning git workflow...
Bot:  📏 Phase 5/6: Extracting code conventions...
Bot:  ⚠️ Phase 6/6: Assessing risk areas...

Bot:  💡 While analyzing your project, I found 1 immediate concern:
      🔴 Missing rate limiting on /api/auth/login
      Description: No rate limiting on login endpoint
      Impact: Vulnerable to brute force attacks

Bot:  🔍 PROJECT UNDERSTANDING REPORT
      ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      📦 my-saas-app
      A B2B SaaS application for project management with
      team collaboration features.

      🏗️ Architecture
      Pattern: Layered (Controller → Service → Repository)
      Data flow: HTTP → Router → Controller → Service → DB
      Entry: src/index.ts

      💻 Stack
      Platform:  web_fullstack
      Language:  typescript
      Framework: nextjs
      Database:  postgresql
      ORM:       prisma

      🔧 Commands
      Build: npm run build
      Test:  npm run test
      DB:    npx prisma migrate dev

      📏 Codebase Size
      MEDIUM — 23,847 lines
      156 files | 4 contributors

      🌿 Git Workflow
      Branch: feature-branch
      My branch: fix/agent-abc123
      CI checks: lint, type-check, test, build

      ⚠️ Risk Zones (I will not touch these)
      🔴 src/payments/ — Stripe integration
      🔴 src/auth/ — Authentication logic
      🔴 prisma/migrations/ — Database migrations

      ✅ I understand this project and I'm ready to fix the bug.
      ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

      Reply PROCEED to start the fix
      Reply DETAILS for full architecture report
      Reply CANCEL to abort

You:  PROCEED

Bot:  🚀 Starting the fix now with full project understanding...
Bot:  🤖 Claude Code is fixing the issue...
      (... rest of normal flow ...)
```

---

## EXAMPLE: WHAT USER SEES ON SECOND TIME

```
You:  "The dashboard chart shows wrong data after timezone change"

Bot:  📥 Cloning repository...

Bot:  ✅ I know this project!
      my-saas-app (nextjs · typescript)

      🤖 Starting the fix immediately...

Bot:  🤖 Claude Code is fixing the issue...
```

---

*First time: full onboarding, 2-3 minutes, builds trust.
Every time after: instant start, uses cached understanding.*