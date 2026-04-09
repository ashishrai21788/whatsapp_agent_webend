// Feature 1.5 — Self-Healing Build Agent
// If build fails, Claude reads the error and fixes it, then retries — up to 3 attempts.

import { buildProject, BuildResult } from '../services/build/buildService';
import { runClaudeCode } from '../services/claude/runner';
import { Logger } from '../utils/logger';

const DEFAULT_MAX_ATTEMPTS = 3;

const HEAL_PROMPT_TEMPLATE = `The build failed after making code changes. Fix the build error WITHOUT changing the core logic of the fix.

BUILD ERROR:
{buildError}

BUILD LOGS (last 1500 chars):
{buildLogs}

This is likely a TypeScript error, missing import, syntax problem, or type mismatch introduced by the recent changes.
Fix ONLY what's needed to make the build pass. Do not revert the bug fix.

Respond ONLY in valid JSON:
{
  "success": true,
  "filesChanged": ["relative/path/to/file.ts"],
  "summary": "What you fixed to resolve the build error",
  "testsRun": false,
  "testsPassed": false
}`;

export async function selfHealingBuild(
  repoPath: string,
  jobId: string,
  log: Logger,
  onHealAttempt?: (attempt: number, error: string) => void,
  maxAttempts: number = DEFAULT_MAX_ATTEMPTS
): Promise<BuildResult & { healAttempts: number }> {

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    log.info({ jobId, attempt, maxAttempts }, 'Build attempt');
    const result = await buildProject(repoPath, jobId, log);

    if (result.success) {
      return { ...result, healAttempts: attempt - 1 };
    }

    if (attempt === maxAttempts) {
      log.warn({ jobId, attempt }, 'Build failed after max heal attempts');
      return {
        ...result,
        error: `Build failed after ${maxAttempts} attempts. Last error: ${result.error}`,
        healAttempts: attempt - 1,
      };
    }

    // Ask Claude to fix the build error
    log.info({ jobId, attempt, error: result.error?.slice(0, 200) }, 'Build failed — invoking heal agent');
    if (onHealAttempt) {
      onHealAttempt(attempt, result.error || 'Unknown build error');
    }

    const healPrompt = HEAL_PROMPT_TEMPLATE
      .replace('{buildError}', (result.error || '').slice(0, 1000))
      .replace('{buildLogs}', (result.logs || '').slice(-1500));

    const healResult = await runClaudeCode(
      repoPath,
      healPrompt,
      `heal-${jobId}-${attempt}`,
      log
    );

    if (!healResult.success) {
      log.warn({ jobId, attempt, error: healResult.error }, 'Heal agent could not fix build');
      // Continue to next attempt anyway — sometimes the fix applies partially
    } else {
      log.info(
        { jobId, attempt, filesFixed: healResult.filesChanged },
        'Heal agent applied fix, retrying build'
      );
    }
  }

  // Should not reach here, but satisfy TypeScript
  return {
    success: false,
    buildUrl: '',
    logs: '',
    durationMs: 0,
    error: 'Build healing exhausted',
    healAttempts: maxAttempts,
  };
}
