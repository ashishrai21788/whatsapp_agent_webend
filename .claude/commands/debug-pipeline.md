Debug a pipeline failure. Provide a jobId or describe the symptoms.

Context: $ARGUMENTS

## Investigation Steps

### 1. Check session state
- Look for the session in Redis or in log output
- Identify the current state — this tells you which pipeline step failed

### 2. Map state to pipeline step
```
job_submitted        → Step 1: Triage (not yet picked up by worker)
analyzing_project    → Step 3: Project intelligence running
awaiting_understanding_confirm → Gate: waiting for user PROCEED
claude_running       → Step 4: Claude Code fix in progress
build_ready          → Step 5: Build running
awaiting_push_confirm → Step 6: Fix ready, waiting for YES/NO
pushing              → Step 6: Git push in progress
pr_created           → Step 7: PR created, waiting for ACCEPT/IGNORE
failed               → Error — check error message in session
```

### 3. Common failure patterns

| Symptom | Likely Cause | Check |
|---------|-------------|-------|
| Stuck at `job_submitted` | Worker not running or queue issue | Is worker process alive? Redis connected? |
| `claude_running` timeout | Claude CLI took too long | Check JOB_TIMEOUT_MS, Claude API status |
| Build fails repeatedly | Self-healing exhausted 3 attempts | Check build error output, buildService logs |
| Push fails | GitHub token expired or branch conflict | Check GITHUB_TOKEN, existing remote branches |
| PR 422 error | PR already exists on branch | gitService handles this — check if it recovered |
| Rate limit hit | Too many jobs in window | Check MAX_JOBS_PER_HOUR setting |

### 4. Check for cleanup issues
- Does `/tmp/claude-jobs/{jobId}` still exist?
- If state is in `activeStates`, cleanup is intentionally skipped
- If state is `failed` or `idle` and dir exists, cleanup may have failed

### 5. Report findings
- Which step failed and why
- Whether the failure is recoverable (retry) or needs code fix
- Suggested resolution
