// Feature 1.3 — Multi-Agent Fix Verification
// A second Claude instance reviews the diff for bugs, security issues, and logic errors.
// If rejected, fixer retries with reviewer feedback (up to 2 retries).

import { callClaude, parseJsonResponse } from '../services/claude/callClaude';
import { Logger } from '../utils/logger';

export interface ReviewResult {
  approved: boolean;
  issues: string[];
  severity: 'none' | 'minor' | 'major' | 'critical';
  suggestion?: string;
}

const REVIEW_PROMPT_TEMPLATE = `You are a senior code reviewer. A developer just fixed a bug.
Your job is to review ONLY their fix — not the original code.

ORIGINAL BUG REPORT:
{issueText}

THE DIFF (what was changed):
{diff}

FILES CHANGED: {filesChanged}

Review this fix for:
1. Does it actually solve the reported bug?
2. Does it introduce any new bugs?
3. Are there any edge cases not handled?
4. Any security issues introduced?
5. Does it break any obvious contracts or interfaces?
6. Is the fix minimal (not changing unnecessary things)?

Respond ONLY in valid JSON — no markdown, no explanation outside the JSON:
{
  "approved": true,
  "issues": [],
  "severity": "none",
  "suggestion": null
}

OR if problems found:
{
  "approved": false,
  "issues": ["Issue 1 description", "Issue 2 description"],
  "severity": "major",
  "suggestion": "Specific guidance on how to fix these issues"
}`;

export async function reviewFix(
  issueText: string,
  diff: string,
  filesChanged: string[],
  repoPath: string,
  log: Logger,
  options?: { bugSeverity?: string; jobId?: string }
): Promise<ReviewResult> {
  const prompt = REVIEW_PROMPT_TEMPLATE
    .replace('{issueText}', issueText.slice(0, 1000))
    .replace('{diff}', diff.slice(0, 8000))
    .replace('{filesChanged}', filesChanged.join(', '));

  log.info({ filesChanged: filesChanged.length }, 'Reviewer agent analyzing diff');

  try {
    const response = await callClaude(prompt, log, { cwd: repoPath, jobId: options?.jobId, step: 'reviewer' });
    const result = parseJsonResponse<ReviewResult>(response);

    return {
      approved: Boolean(result.approved),
      issues: Array.isArray(result.issues) ? result.issues : [],
      severity: result.severity || 'none',
      suggestion: result.suggestion || undefined,
    };
  } catch (err: any) {
    const sev = options?.bugSeverity;
    // For HIGH/CRITICAL fixes, don't auto-approve — require review
    if (sev === 'HIGH' || sev === 'CRITICAL') {
      log.error({ err: err.message, bugSeverity: sev }, 'Reviewer failed on high-severity fix — rejecting');
      return {
        approved: false,
        issues: [`Review could not complete (${err.message?.slice(0, 100)}). Manual review required for ${sev} fix.`],
        severity: 'major',
        suggestion: 'Retry or review the diff manually before pushing.',
      };
    }
    log.warn({ err: err.message }, 'Reviewer agent failed, auto-approving (LOW/MEDIUM severity)');
    return { approved: true, issues: [], severity: 'none' };
  }
}
