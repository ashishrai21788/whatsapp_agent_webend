// ARCH DECISION: Worker runs in a separate process for isolation. try/finally ensures cleanup on all exit paths (RULE-009).
// State transitions persist to Redis before AND after each action (RULE-005).
// v3: Full project intelligence with caching, confirmation gate, and deep analysis.

import dotenv from 'dotenv';
dotenv.config(); // Must run before any config import

import { Worker, Job } from 'bullmq';
import { redis } from '../utils/redis';
import { logger } from '../utils/logger';
import { config } from '../config';
import { AgentJobData, QUEUE_NAME } from '../queue/jobTypes';
import { getSession, setSession, clearSession } from '../services/session/sessionService';
import { cloneRepo, createBranch, getGitDiff, commitAndPush, createPullRequest } from '../services/git/gitService';
import { runClaudeCodeWithRetry, runClaudeQuery } from '../services/claude/runner';
import { classifyBug } from '../services/triage/severityClassifier';
import { reviewFix } from '../agents/reviewerAgent';
import { selfHealingBuild } from '../agents/buildHealer';
import { watchCIAndAutoMerge } from '../services/git/autoMerge';
import {
  analyzeProject,
  buildContextualPrompt,
  ProjectProfile,
} from '../services/intelligence/projectIntelligence';
import { surfaceScan, SurfaceScanResult } from '../services/intelligence/surfaceScan';
import { runDeepAnalysis, ArchitectureDoc } from '../services/intelligence/deepAnalysis';
import { getCachedProfile, cacheProfile, shouldReanalyze, CachedProjectData } from '../services/intelligence/profileCache';
import { generateUnderstandingReport } from '../services/intelligence/understandingReport';
import {
  sendMessage,
  sendBuildPreview,
  MSG_ERROR_CLAUDE,
  MSG_ERROR_BUILD,
  MSG_TRIAGE,
  MSG_REVIEW_APPROVED,
  MSG_REVIEW_REJECTED,
  MSG_BUILD_HEALING,
  MSG_BUILD_HEALED,
} from '../services/whatsapp/whatsappService';
import { cleanupJob } from '../services/cleanup';
import { initJobHistoryDb, closeJobHistoryDb, persistJobToHistory } from '../services/history/jobHistoryService';
import { getJobTokenUsage, getTotalTokens, estimateCostUsd, clearJobTokenUsage } from '../services/cost/tokenEstimator';

const MAX_REVIEW_RETRIES = 2;

/**
 * Flush accumulated token usage from in-memory accumulator to Redis session.
 * Called before terminal states so persistJobToHistory can read the data.
 * Fire-and-forget — never throws.
 */
async function flushTokensToSession(phone: string, jobId: string): Promise<void> {
  try {
    const usage = getJobTokenUsage(jobId);
    if (!usage) return;
    const totals = getTotalTokens(usage);
    if (totals.inputTokens === 0 && totals.outputTokens === 0) return;
    const cost = estimateCostUsd(totals.inputTokens, totals.outputTokens);
    await setSession(phone, {
      tokenInputTotal: totals.inputTokens,
      tokenOutputTotal: totals.outputTokens,
      estimatedCostUsd: cost,
    });
  } catch {
    // Fire-and-forget
  }
}

async function processJob(job: Job<AgentJobData>): Promise<void> {
  const { jobId, phone, issueText, continueFrom } = job.data;
  const log = logger.child({ jobId });
  const jobStart = Date.now();

  function elapsed(): string {
    const secs = Math.round((Date.now() - jobStart) / 1000);
    return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
  }

  log.info({ phone, source: job.data.source || 'whatsapp', continueFrom }, 'Worker picked up job');

  try {
    // ── CONTINUE FROM GATE: Skip to fix step ──
    if (continueFrom === 'fix') {
      await processFixPhase(jobId, phone, issueText, log, elapsed);
      return;
    }

    // ── Step 1: Intent + Severity Triage ──
    await setSession(phone, { state: 'claude_running', jobId });
    await sendMessage(phone, '*[Step 1/7]* Analyzing your request...');

    const triage = await classifyBug(issueText, log, jobId);
    log.info({ intent: triage.intent, severity: triage.severity, category: triage.category }, 'Request triaged');

    await setSession(phone, {
      severity: triage.severity,
      autoMergeEligible: triage.autoMergeEligible,
    });

    // ── QUERY PATH: Answer question without modifying code ──
    if (triage.intent === 'query') {
      await sendMessage(phone, `*Query detected* — I'll look into your codebase and answer.\n\n_${triage.reasoning}_`);
      await processQuery(jobId, phone, issueText, log, elapsed);
      return;
    }

    // ── FIX PATH: Full 7-step pipeline ──
    await sendMessage(phone, MSG_TRIAGE(triage.severity, triage.category, triage.reasoning));

    // ── Step 2: Clone repo ──
    await sendMessage(phone, '*[Step 2/7]* Cloning repository and creating branch...');

    let repoPath: string;
    const cloneStart = Date.now();
    try {
      repoPath = await cloneRepo(jobId, log);
    } catch (err: any) {
      await flushTokensToSession(phone, jobId);
      const session = await getSession(phone);
      if (session) persistJobToHistory(session, 'failed', err.message);
      clearJobTokenUsage(jobId);
      await setSession(phone, { state: 'failed' });
      await sendMessage(phone, MSG_ERROR_CLAUDE(err.message, jobId));
      return;
    }
    const cloneTime = Math.round((Date.now() - cloneStart) / 1000);

    await setSession(phone, { repoPath });

    // ── Create branch ──
    let branchName: string;
    try {
      branchName = await createBranch(repoPath, jobId, log);
    } catch (err: any) {
      await flushTokensToSession(phone, jobId);
      const session = await getSession(phone);
      if (session) persistJobToHistory(session, 'failed', err.message);
      clearJobTokenUsage(jobId);
      await setSession(phone, { state: 'failed' });
      await sendMessage(phone, MSG_ERROR_CLAUDE(err.message, jobId));
      return;
    }

    await setSession(phone, { branchName });

    // ── Step 3: Project Intelligence ──
    await setSession(phone, { state: 'analyzing_project' });
    const repoUrl = `${config.githubOwner}/${config.githubRepo}`;

    // Check cache first
    let cached = await getCachedProfile(repoUrl);
    const isFirstTime = !cached;

    if (cached) {
      const needsReanalysis = await shouldReanalyze(repoPath, cached);
      if (needsReanalysis) {
        log.info('Cache invalidated — re-analyzing project');
        cached = null;
      }
    }

    let profile: ProjectProfile;
    let scan: SurfaceScanResult;
    let archDoc: ArchitectureDoc;

    if (cached) {
      // ── KNOWN PROJECT: use cache ──
      log.info({ confidence: cached.profile.detectionConfidence }, 'Using cached project profile');
      profile = cached.profile;
      scan = cached.surfaceScan;
      archDoc = JSON.parse(cached.architectureDoc);

      await sendMessage(phone, [
        `*[Step 3/7]* Clone done (${cloneTime}s).`,
        '',
        `I know this project!`,
        `*${profile.projectName}* (${profile.primaryFramework} / ${profile.language})`,
        `Skipping analysis, starting fix immediately...`,
      ].join('\n'));

      await setSession(phone, {
        profileJson: JSON.stringify(profile),
        architectureDoc: cached.architectureDoc,
        scanJson: JSON.stringify(scan),
        isKnownProject: true,
      });

      // Known project: go straight to fix (no gate)
      const contextualPrompt = buildEnrichedPrompt(issueText, profile, archDoc);
      await proceedToFix(repoPath, contextualPrompt, jobId, phone, issueText, log, elapsed, triage);
      return;

    } else {
      // ── FRESH PROJECT: full onboarding ──
      if (isFirstTime) {
        await sendMessage(phone, [
          `*[Step 3/7]* Clone done (${cloneTime}s). First time seeing this project!`,
          '',
          'Running deep analysis... This takes 2-3 min but only happens once.',
          'Future jobs will skip this step.',
        ].join('\n'));
      } else {
        await sendMessage(phone, `*[Step 3/7]* Clone done (${cloneTime}s). Project changed — re-analyzing...`);
      }

      // Phase 1: Surface scan
      await sendMessage(phone, '_Phase 1/4: Scanning project structure..._');
      scan = await surfaceScan(repoPath, log);

      // Phase 2: Dependency/fingerprint analysis
      await sendMessage(phone, '_Phase 2/4: Analyzing dependencies..._');
      profile = await analyzeProject(repoPath);

      log.info({
        platform: profile.platform,
        framework: profile.primaryFramework,
        language: profile.language,
        confidence: profile.detectionConfidence,
      }, 'Project fingerprint complete');

      // Phase 3-4: Deep architecture + workflow + conventions + risks
      await sendMessage(phone, '_Phase 3/4: Deep architecture mapping..._');
      archDoc = await runDeepAnalysis(repoPath, scan, profile, log, jobId);

      // Phase 4: Finalize
      await sendMessage(phone, '_Phase 4/4: Generating understanding report..._');

      // Cache for future jobs
      const cacheData: CachedProjectData = {
        profile,
        architectureDoc: JSON.stringify(archDoc),
        surfaceScan: scan,
        cachedAt: Date.now(),
      };
      await cacheProfile(repoUrl, cacheData);
      log.info('Project profile cached for future jobs');

      // Save to session
      await setSession(phone, {
        state: 'awaiting_understanding_confirm',
        profileJson: JSON.stringify(profile),
        architectureDoc: JSON.stringify(archDoc),
        scanJson: JSON.stringify(scan),
        isKnownProject: false,
      });

      // Send understanding report
      const report = generateUnderstandingReport(scan, profile, archDoc);
      await sendMessage(phone, report);

      // ── GATE: Worker stops here. Resumes when user replies PROCEED ──
      log.info({ jobId, analysisTime: elapsed() }, 'Understanding report sent — waiting for user confirmation');
      return;
    }

  } catch (err: any) {
    log.error({ err, jobId }, 'Unexpected worker error');
    await flushTokensToSession(phone, jobId);
    const session = await getSession(phone);
    if (session) persistJobToHistory(session, 'failed', err.message || 'Internal error');
    clearJobTokenUsage(jobId);
    await setSession(phone, { state: 'failed' });
    await sendMessage(phone, MSG_ERROR_CLAUDE('Internal error', jobId));
  } finally {
    try {
      const session = await getSession(phone);
      const activeStates = [
        'awaiting_understanding_confirm',
        'awaiting_push_confirm',
        'pushing',
        'pr_created',
      ];
      if (!session || !activeStates.includes(session.state)) {
        cleanupJob(jobId, log);
      }
    } catch {
      cleanupJob(jobId, log);
    }
  }
}

// ── Query path: Clone, ask Claude, send answer, clean up. No branch/PR/build. ──

async function processQuery(
  jobId: string,
  phone: string,
  issueText: string,
  log: any,
  elapsed: () => string,
): Promise<void> {
  // Clone (shallow, no branch needed)
  await sendMessage(phone, '_Cloning repository to examine the codebase..._');

  let repoPath: string;
  try {
    repoPath = await cloneRepo(jobId, log);
  } catch (err: any) {
    await flushTokensToSession(phone, jobId);
    const session = await getSession(phone);
    if (session) persistJobToHistory(session, 'failed', err.message);
    clearJobTokenUsage(jobId);
    await setSession(phone, { state: 'failed' });
    await sendMessage(phone, `*Could not clone repository.*\n\n${err.message?.slice(0, 200)}`);
    return;
  }

  await setSession(phone, { repoPath });

  // Ask Claude the question in the repo context
  await sendMessage(phone, '_Reading the codebase and preparing your answer..._');

  const queryPrompt = `You are examining this codebase to answer a question from the user.

USER QUESTION:
${issueText}

INSTRUCTIONS:
1. Explore the repository to find the answer
2. Be specific — reference actual file paths, line numbers, values, colors, etc.
3. Keep your answer concise but complete
4. If you can't find the answer, say so clearly and explain what you looked for

Respond in PLAIN TEXT (not JSON). This will be sent directly to the user via WhatsApp.
Use WhatsApp markdown: *bold*, _italic_, \`code\`.
Keep the response under 3000 characters.`;

  try {
    const answer = await runClaudeQuery(repoPath, queryPrompt, jobId, log);

    if (answer && answer.trim().length > 0) {
      await sendMessage(phone, answer.trim());
    } else {
      await sendMessage(phone, '*Could not find an answer.* Try rephrasing your question.');
    }
  } catch (err: any) {
    log.error({ err, jobId }, 'Query Claude call failed');
    await sendMessage(phone, `*Error answering your question:* ${err.message?.slice(0, 200)}`);
  }

  // Persist to history before cleanup
  await flushTokensToSession(phone, jobId);
  const sessionBeforeClear = await getSession(phone);
  if (sessionBeforeClear) persistJobToHistory(sessionBeforeClear, 'query_answered');
  clearJobTokenUsage(jobId);

  // Clean up — session back to idle
  log.info({ jobId, queryTime: elapsed() }, 'Query answered');
  await clearSession(phone);
}

// ── Fix phase: runs after user confirms understanding (or for known projects) ──

async function processFixPhase(
  jobId: string,
  phone: string,
  issueText: string,
  log: any,
  elapsed: () => string,
): Promise<void> {
  const session = await getSession(phone);
  if (!session) {
    await sendMessage(phone, '*Session expired.* Please send your issue again.');
    return;
  }

  const repoPath = session.repoPath;
  const branchName = session.branchName;

  if (!repoPath || !branchName) {
    await setSession(phone, { state: 'failed' });
    await sendMessage(phone, '*Session missing repo data.* Please send your issue again.');
    return;
  }

  // Guard: verify cloned repo still exists on disk (cron cleanup may have removed it)
  const fs = await import('fs');
  if (!fs.existsSync(repoPath)) {
    log.warn({ jobId, repoPath }, 'Cloned repo directory no longer exists');
    await setSession(phone, { state: 'failed' });
    await sendMessage(phone, '*Cloned repo expired.* Please send your issue again — I will re-clone.');
    return;
  }

  // Reconstruct profile and archDoc from session
  let profile: ProjectProfile;
  let archDoc: ArchitectureDoc | null = null;
  try {
    profile = JSON.parse(session.profileJson || '{}');
  } catch {
    profile = {} as ProjectProfile;
  }
  try {
    archDoc = session.architectureDoc ? JSON.parse(session.architectureDoc) : null;
  } catch {
    archDoc = null;
  }

  const triage = {
    severity: session.severity || 'MEDIUM' as const,
    autoMergeEligible: session.autoMergeEligible || false,
    requiresReview: session.severity === 'CRITICAL' || session.severity === 'HIGH',
  };

  // Build contextual prompt
  const contextualPrompt = buildEnrichedPrompt(issueText, profile, archDoc);

  await proceedToFix(repoPath, contextualPrompt, jobId, phone, issueText, log, elapsed, triage);
}

// ── Core fix + build + PR pipeline ──

async function proceedToFix(
  repoPath: string,
  contextualPrompt: string,
  jobId: string,
  phone: string,
  issueText: string,
  log: any,
  elapsed: () => string,
  triage: { severity: string; autoMergeEligible: boolean; requiresReview: boolean },
): Promise<void> {
  try {
    const session = await getSession(phone);
    const branchName = session?.branchName || '';

    // ── Step 4/7: Run Claude Code (Fixer Agent) ──
    await setSession(phone, { state: 'claude_running' });
    await sendMessage(phone, '*[Step 4/7]* Claude Code is fixing the issue with full project context...\n\nThis usually takes 1-3 minutes.');

    let claudeResult = await runFixerWithReview(
      repoPath, contextualPrompt, jobId, phone, log, triage.requiresReview, triage.severity
    );

    if (!claudeResult.success) {
      await flushTokensToSession(phone, jobId);
      const sessionSnap = await getSession(phone);
      if (sessionSnap) persistJobToHistory(sessionSnap, 'failed', claudeResult.error || 'Unknown error');
      clearJobTokenUsage(jobId);
      await setSession(phone, { state: 'failed' });
      await sendMessage(phone, MSG_ERROR_CLAUDE(claudeResult.error || 'Unknown error', jobId));
      return;
    }

    await setSession(phone, {
      summary: claudeResult.summary,
      filesChanged: claudeResult.filesChanged,
      reviewApproved: claudeResult.reviewApproved,
    });

    // ── Step 5/7: Self-Healing Build ──
    await setSession(phone, { state: 'build_ready' });
    const filesCount = claudeResult.filesChanged.length;
    await sendMessage(phone, `*[Step 5/7]* Claude done (${filesCount} file${filesCount !== 1 ? 's' : ''} changed). Building with self-healing...`);

    const buildResult = await selfHealingBuild(
      repoPath, jobId, log,
      (attempt, error) => {
        sendMessage(phone, MSG_BUILD_HEALING(attempt, error));
      }
    );

    if (!buildResult.success) {
      await flushTokensToSession(phone, jobId);
      const sessionSnap = await getSession(phone);
      if (sessionSnap) persistJobToHistory(sessionSnap, 'failed', buildResult.error || 'Unknown build error');
      clearJobTokenUsage(jobId);
      await setSession(phone, { state: 'failed' });
      await sendMessage(phone, MSG_ERROR_BUILD(buildResult.error || 'Unknown build error'));
      return;
    }

    if (buildResult.healAttempts > 0) {
      await sendMessage(phone, MSG_BUILD_HEALED(buildResult.healAttempts));
    }

    await setSession(phone, { healAttempts: buildResult.healAttempts });

    // Flush accumulated token data to session before handoff to messageHandler
    await flushTokensToSession(phone, jobId);
    clearJobTokenUsage(jobId);

    // ── Step 6/7: Preview / Auto-merge decision ──
    if (triage.autoMergeEligible && claudeResult.filesChanged.length <= 3) {
      await setSession(phone, { state: 'pushing', buildUrl: buildResult.buildUrl });
      await sendMessage(phone, '*[Step 6/7]* Low-risk fix — auto-pushing and waiting for CI...');

      const jobLog = logger.child({ jobId });

      try {
        await commitAndPush(repoPath, branchName, claudeResult.summary, jobLog, claudeResult.filesChanged);
        const pr = await createPullRequest(
          branchName, issueText, claudeResult.summary, claudeResult.filesChanged, jobLog
        );
        await setSession(phone, {
          state: 'pr_created',
          prUrl: pr.url,
          prNumber: pr.number,
        });

        watchCIAndAutoMerge(pr.number, branchName, jobId, phone).catch((err) => {
          log.error({ err: err?.message }, 'watchCIAndAutoMerge crashed');
        });
      } catch (err: any) {
        jobLog.error({ err }, 'Auto-push failed');
        await setSession(phone, {
          state: 'awaiting_push_confirm',
          buildUrl: buildResult.buildUrl,
        });
        await sendBuildPreview(phone, buildResult.buildUrl, claudeResult.summary, claudeResult.filesChanged);
      }
    } else {
      await setSession(phone, {
        state: 'awaiting_push_confirm',
        buildUrl: buildResult.buildUrl,
      });

      await sendBuildPreview(
        phone,
        buildResult.buildUrl,
        claudeResult.summary,
        claudeResult.filesChanged
      );
    }

    log.info({ jobId, totalTime: elapsed(), severity: triage.severity }, 'Job completed');
  } catch (err: any) {
    log.error({ err, jobId }, 'Unexpected error in fix phase');
    await flushTokensToSession(phone, jobId);
    const sessionSnap = await getSession(phone);
    if (sessionSnap) persistJobToHistory(sessionSnap, 'failed', err.message || 'Internal error during fix');
    clearJobTokenUsage(jobId);
    await setSession(phone, { state: 'failed' });
    await sendMessage(phone, MSG_ERROR_CLAUDE('Internal error during fix', jobId));
  }
}

// ── Build enriched prompt from project intelligence + architecture doc ──

function buildEnrichedPrompt(
  issueText: string,
  profile: ProjectProfile,
  archDoc: ArchitectureDoc | null,
): string {
  let deepAnalysis = '';
  if (archDoc) {
    const parts: string[] = [];
    if (archDoc.projectSummary) parts.push(`Project: ${archDoc.projectSummary}`);
    if (archDoc.architecturePattern) parts.push(`Architecture: ${archDoc.architecturePattern}`);
    if (archDoc.dataFlow) parts.push(`Data Flow: ${archDoc.dataFlow}`);
    if (archDoc.entryPoint) parts.push(`Entry Point: ${archDoc.entryPoint}`);

    if (archDoc.criticalFiles.length > 0) {
      parts.push('\nCritical Files:');
      archDoc.criticalFiles.forEach(f => parts.push(`  - ${f.path}: ${f.reason}`));
    }

    if (archDoc.namingConventions) parts.push(`\nNaming: ${archDoc.namingConventions}`);
    if (archDoc.errorHandlingPattern) parts.push(`Error Handling: ${archDoc.errorHandlingPattern}`);

    if (archDoc.noTouchZones.length > 0) {
      parts.push('\nDO NOT MODIFY these files:');
      archDoc.noTouchZones.forEach(z => parts.push(`  - ${z.path}: ${z.reason}`));
    }

    if (archDoc.projectSpecificRules.length > 0) {
      parts.push('\nProject-specific rules:');
      archDoc.projectSpecificRules.forEach(r => parts.push(`  - ${r}`));
    }

    if (archDoc.correctPatterns.length > 0) {
      parts.push('\nFollow these patterns:');
      archDoc.correctPatterns.forEach(p => parts.push(`  - ${p}`));
    }

    deepAnalysis = parts.join('\n');
  }

  return buildContextualPrompt(issueText, profile, deepAnalysis);
}

// ── Fixer + Reviewer integration ──

interface FixerResult {
  success: boolean;
  filesChanged: string[];
  summary: string;
  error?: string;
  reviewApproved?: boolean;
}

async function runFixerWithReview(
  repoPath: string,
  issueText: string,
  jobId: string,
  phone: string,
  log: any,
  requiresReview: boolean,
  bugSeverity?: string
): Promise<FixerResult> {
  let lastIssueText = issueText;

  for (let attempt = 0; attempt <= MAX_REVIEW_RETRIES; attempt++) {
    const claudeStart = Date.now();
    const claudeResult = await runClaudeCodeWithRetry(
      repoPath, lastIssueText, jobId, log,
      (retryAttempt, error) => {
        sendMessage(phone, `_Claude attempt ${retryAttempt} failed (${error.slice(0, 100)}). Retrying..._`);
      }
    );
    const claudeTime = Math.round((Date.now() - claudeStart) / 1000);

    if (!claudeResult.success) {
      return { ...claudeResult, reviewApproved: false };
    }

    log.info({ claudeTime, filesChanged: claudeResult.filesChanged.length }, 'Fixer agent completed');

    if (!requiresReview || claudeResult.filesChanged.length === 0) {
      return { ...claudeResult, reviewApproved: true };
    }

    await sendMessage(phone, `*[Review]* Claude fixed in ${claudeTime}s. Reviewer agent is checking the diff...`);

    const diff = await getGitDiff(repoPath, log);

    if (!diff) {
      log.warn('No diff found — Claude claimed changes but git shows none');
      if (claudeResult.filesChanged.length > 0) {
        return { ...claudeResult, filesChanged: [], reviewApproved: false };
      }
      return { ...claudeResult, reviewApproved: true };
    }

    const review = await reviewFix(
      issueText, diff, claudeResult.filesChanged, repoPath, log,
      { bugSeverity, jobId }
    );

    if (review.approved) {
      await sendMessage(phone, MSG_REVIEW_APPROVED());
      log.info('Reviewer approved the fix');
      return { ...claudeResult, reviewApproved: true };
    }

    log.warn({ issues: review.issues, severity: review.severity }, 'Reviewer rejected fix');

    if (review.severity === 'critical' || attempt >= MAX_REVIEW_RETRIES) {
      await sendMessage(phone, [
        `*Reviewer Agent rejected the fix* (${review.severity}):`,
        '',
        ...review.issues.slice(0, 5).map(i => `  - ${i}`),
        '',
        attempt >= MAX_REVIEW_RETRIES
          ? '_Max review retries reached. Proceeding with current fix._'
          : '_Fix discarded due to critical issues._',
      ].join('\n'));

      if (review.severity === 'critical') {
        return {
          success: false,
          filesChanged: [],
          summary: '',
          error: `Reviewer rejected (${review.severity}): ${review.issues.join('; ')}`,
          reviewApproved: false,
        };
      }
      return { ...claudeResult, reviewApproved: false };
    }

    await sendMessage(phone, MSG_REVIEW_REJECTED(review.issues, review.suggestion));

    lastIssueText = [
      issueText,
      '',
      'PREVIOUS FIX WAS REJECTED BY REVIEWER. Feedback:',
      ...review.issues.map(i => `- ${i}`),
      review.suggestion ? `\nSuggestion: ${review.suggestion}` : '',
      '',
      'Please fix these issues while still solving the original problem.',
    ].join('\n');
  }

  return { success: false, filesChanged: [], summary: '', error: 'Review loop exhausted' };
}

const worker = new Worker<AgentJobData>(QUEUE_NAME, processJob, {
  connection: redis,
  concurrency: 2,
  limiter: {
    max: 5,
    duration: 60000,
  },
});

worker.on('completed', (job) => {
  logger.info({ jobId: job?.data.jobId }, 'Job completed in worker');
});

worker.on('failed', (job, err) => {
  logger.error({ jobId: job?.data.jobId, err }, 'Job failed in worker');
});

worker.on('error', (err) => {
  logger.error({ err }, 'Worker error');
});

// Graceful shutdown
async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Worker shutting down');
  closeJobHistoryDb();
  await worker.close();
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

initJobHistoryDb();
logger.info('Job worker started (v3: intelligence + triage + review + heal + auto-merge)');
