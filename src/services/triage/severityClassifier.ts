// Feature 3.1 — Automatic Bug Severity Triage + Intent Detection
// Step 1: Classify intent (query vs fix) — queries don't need the full pipeline.
// Step 2: For fixes, classify severity as CRITICAL/HIGH/MEDIUM/LOW.

import { callClaude, parseJsonResponse } from '../claude/callClaude';
import { Logger } from '../../utils/logger';
import { Severity, Intent } from '../../queue/jobTypes';

export type BugCategory = 'crash' | 'data_loss' | 'security' | 'performance' | 'ui' | 'logic' | 'typo' | 'feature';

export interface TriageResult {
  intent: Intent;
  severity: Severity;
  category: BugCategory;
  autoMergeEligible: boolean;
  requiresReview: boolean;
  priorityScore: number; // 1-100
  reasoning: string;
}

const PRIORITY_SCORES: Record<Severity, number> = {
  CRITICAL: 100,
  HIGH: 75,
  MEDIUM: 50,
  LOW: 25,
};

const TRIAGE_PROMPT = `Analyze this user message about a software project and classify it:

"{issueText}"

Respond ONLY in valid JSON — no markdown, no explanation outside the JSON:
{
  "intent": "query|fix",
  "severity": "CRITICAL|HIGH|MEDIUM|LOW",
  "category": "crash|data_loss|security|performance|ui|logic|typo|feature|question",
  "autoMergeEligible": false,
  "requiresReview": false,
  "reasoning": "one sentence"
}

INTENT RULES (most important):
- "query": User is asking a QUESTION about the codebase, requesting information, or wants to understand something.
  Examples: "what color is the login button?", "show me the project structure", "how does auth work?", "list all API endpoints", "what framework is used?"
- "fix": User wants CODE CHANGES — a bug fix, feature addition, refactoring, or any code modification.
  Examples: "fix the login bug", "add dark mode", "change button color to red", "update the README", "refactor auth module"

SEVERITY RULES (only for intent=fix, for query use LOW):
- CRITICAL: system down, data loss, security breach, payment failures
- HIGH: major feature broken, affects many users, blocking issue
- MEDIUM: feature partially broken, workaround exists, non-blocking
- LOW: cosmetic, typo, minor UX issue, small enhancement, questions
- autoMergeEligible: only true for LOW severity + (ui/typo/feature category)
- requiresReview: true for CRITICAL, HIGH, or security category`;

export async function classifyBug(
  issueText: string,
  log: Logger,
  jobId?: string,
): Promise<TriageResult> {
  const prompt = TRIAGE_PROMPT.replace('{issueText}', issueText.slice(0, 1500));

  try {
    const response = await callClaude(prompt, log, { timeoutMs: 60_000, jobId, step: 'triage' });
    const parsed = parseJsonResponse<any>(response);

    const intent: Intent = parsed.intent === 'query' ? 'query' : 'fix';

    const severity: Severity = (['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as Severity[])
      .includes(parsed.severity) ? parsed.severity : (intent === 'query' ? 'LOW' : 'MEDIUM');

    return {
      intent,
      severity,
      category: parsed.category || (intent === 'query' ? 'question' as BugCategory : 'logic'),
      autoMergeEligible: Boolean(parsed.autoMergeEligible) && severity === 'LOW',
      requiresReview: severity === 'CRITICAL' || severity === 'HIGH' || parsed.category === 'security',
      priorityScore: PRIORITY_SCORES[severity],
      reasoning: String(parsed.reasoning || ''),
    };
  } catch (err: any) {
    log.warn({ err: err.message }, 'Severity classification failed, defaulting to MEDIUM fix');
    return {
      intent: 'fix', // Fail safe — treat as fix
      severity: 'MEDIUM',
      category: 'logic',
      autoMergeEligible: false,
      requiresReview: true,
      priorityScore: 50,
      reasoning: 'Classification unavailable — defaulted to MEDIUM fix with mandatory review',
    };
  }
}
