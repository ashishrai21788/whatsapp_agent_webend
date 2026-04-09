// ARCH DECISION: All WhatsApp message logic goes through this handler.
// RULE-010: Phone whitelist is THE FIRST CHECK. RULE-006: No awaits before res.sendStatus(200).

import { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config';
import { logger } from '../utils/logger';
import {
  getSession,
  setSession,
  clearSession,
  Session,
} from '../services/session/sessionService';
import { enqueueJob } from '../queue/queue';
import { getRemainingQuota, incrementJobCount } from '../middleware/rateLimiter';
import {
  commitAndPush,
  createPullRequest,
  mergePullRequest,
  closePullRequest,
  deleteBranch,
} from '../services/git/gitService';
import {
  sendMessage,
  sendPRCard,
  MSG_HELP,
  MSG_RECEIVED,
  MSG_PUSHING,
  MSG_DISCARDED,
  MSG_MERGED,
  MSG_PR_CLOSED,
  MSG_STILL_WORKING,
  MSG_ERROR_PUSH,
  MSG_CONFIRM_REMINDER,
  MSG_PR_REMINDER,
} from '../services/whatsapp/whatsappService';
import { cleanupJob } from '../services/cleanup';
import { formatFullDetails } from '../services/intelligence/understandingReport';
import { persistJobToHistory } from '../services/history/jobHistoryService';
import { getRecentJobs, getStats, getCostSummary } from '../services/history/jobHistoryService';
import { formatHistoryMessage, formatStatsMessage, formatCostMessage } from '../services/history/formatters';

// WhatsApp webhook verification (GET)
export function verifyWebhook(req: Request, res: Response): void {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === config.whatsappVerifyToken) {
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
}

// WhatsApp webhook handler (POST)
// RULE-006: Return 200 immediately, process async
export function handleWebhook(req: Request, res: Response): void {
  res.sendStatus(200);

  processWebhookAsync(req.body).catch((err) => {
    logger.error({ err }, 'Unhandled error in webhook processing');
  });
}

async function processWebhookAsync(body: any): Promise<void> {
  const entry = body?.entry?.[0];
  const changes = entry?.changes?.[0];
  const value = changes?.value;

  if (!value?.messages?.[0]) return; // Not a message event

  const message = value.messages[0];
  const phone = message.from;

  // RULE-010: Phone whitelist is THE FIRST CHECK
  if (!config.allowedPhoneNumbers.includes(phone)) {
    logger.warn({ phone }, 'Blocked message from non-whitelisted phone');
    return;
  }

  // Extract message text — handle text messages and interactive button replies
  let text = '';
  let buttonId = '';

  if (message.type === 'text') {
    text = message.text?.body?.trim() || '';
  } else if (message.type === 'interactive') {
    buttonId = message.interactive?.button_reply?.id || '';
    text = message.interactive?.button_reply?.title || '';
  } else {
    const typeLabel = message.type || 'unknown';
    await sendMessage(
      phone,
      `I can only process text messages right now (received: _${typeLabel}_).\n\n` +
      'Please describe your request as text.\n\nType *help* to see what I can do.'
    );
    return;
  }

  if (!text && !buttonId) return;

  const log = logger.child({ phone });
  const session = await getSession(phone);
  const state = session?.state || 'idle';

  log.info({ state, text: text.slice(0, 100), buttonId }, 'Processing message');

  // ── Global commands — work in ANY state ──
  const command = text.toLowerCase().trim();

  if (command === 'help' || command === '/help') {
    await sendMessage(phone, MSG_HELP());
    return;
  }

  if (command === 'status' || command === '/status') {
    await handleStatusCommand(phone, session);
    return;
  }

  if (command === 'cancel' || command === '/cancel') {
    await handleCancelCommand(phone, session, log);
    return;
  }

  if (command === 'history' || command === '/history') {
    const jobs = getRecentJobs(phone, 10);
    await sendMessage(phone, formatHistoryMessage(jobs));
    return;
  }

  if (command === 'stats' || command === '/stats') {
    const stats = getStats(phone, 7);
    await sendMessage(phone, formatStatsMessage(stats, 7));
    return;
  }

  if (command === 'cost' || command === '/cost') {
    const summary = getCostSummary(phone, 7);
    await sendMessage(phone, formatCostMessage(summary, 7));
    return;
  }

  try {
    await routeByState(state, phone, text, buttonId, session, log);
  } catch (err: any) {
    log.error({ err }, 'Error routing message');
    await clearSession(phone);
    const errMsg = err?.message?.slice(0, 150) || 'Internal error';
    await sendMessage(phone, [
      '*Something went wrong.*',
      '',
      `Error: ${errMsg}`,
      '',
      'Session has been reset. You can:',
      '  - Send your issue again',
      '  - Type *help* for commands',
    ].join('\n'));
  }
}

// ── Global command handlers ──

async function handleStatusCommand(phone: string, session: Session | null): Promise<void> {
  if (!session || session.state === 'idle') {
    await sendMessage(phone, 'No active job. Send me an issue to get started!\n\nType *help* for commands.');
    return;
  }

  const elapsed = Math.round((Date.now() - session.createdAt) / 1000);
  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;

  const STATE_LABELS: Record<string, string> = {
    job_submitted: '1/7 — Queued, waiting for worker',
    analyzing_project: '3/7 — Analyzing project architecture',
    awaiting_understanding_confirm: '3/7 — Report ready! Reply *PROCEED* to start fix',
    claude_running: '4/7 — Claude Code fixing + review',
    build_ready: '5/7 — Building with self-healing',
    awaiting_push_confirm: '6/7 — Ready! Reply *YES* to push or *NO* to discard',
    pushing: '7/7 — Pushing to GitHub...',
    pr_created: '7/7 — PR created! Reply *ACCEPT* or *IGNORE*',
    failed: 'Failed — Type *retry* to try again or send a new issue',
  };

  const stateLabel = STATE_LABELS[session.state] || session.state;

  const parts = [
    '*Job Status*',
    '',
    `*Step:* ${stateLabel}`,
    `*Elapsed:* ${mins}m ${secs}s`,
    `*Job ID:* \`${session.jobId.slice(0, 8)}\``,
  ];

  if (session.severity) {
    parts.push(`*Severity:* ${session.severity}`);
  }
  if (session.summary) {
    parts.push('', `*Summary:* ${session.summary.slice(0, 200)}`);
  }
  if (session.prUrl) {
    parts.push(`*PR:* ${session.prUrl}`);
  }
  if (session.filesChanged.length > 0) {
    parts.push(`*Files:* ${session.filesChanged.length} modified`);
  }
  if (session.reviewApproved !== undefined) {
    parts.push(`*Review:* ${session.reviewApproved ? 'Approved' : 'Issues found'}`);
  }
  if (session.healAttempts && session.healAttempts > 0) {
    parts.push(`*Build heals:* ${session.healAttempts}`);
  }

  await sendMessage(phone, parts.join('\n'));
}

async function handleCancelCommand(phone: string, session: Session | null, log: any): Promise<void> {
  if (!session || session.state === 'idle') {
    await sendMessage(phone, 'No active job to cancel.');
    return;
  }

  const cancelableStates = ['job_submitted', 'analyzing_project', 'awaiting_understanding_confirm', 'claude_running', 'build_ready', 'failed'];

  if (cancelableStates.includes(session.state)) {
    log.info({ jobId: session.jobId, state: session.state }, 'User cancelled job');

    persistJobToHistory(session, 'cancelled');

    if (session.jobId) {
      cleanupJob(session.jobId, logger.child({ jobId: session.jobId }));
    }

    await clearSession(phone);
    await sendMessage(phone, '*Job cancelled.*\n\nSend me a new issue anytime.');
    return;
  }

  if (session.state === 'awaiting_push_confirm') {
    await sendMessage(phone, 'Reply *NO* to discard the fix, or *YES* to push it.');
    return;
  }

  if (session.state === 'pr_created') {
    await sendMessage(phone, 'PR already created. Reply *IGNORE* to close it.');
    return;
  }

  // pushing state
  await sendMessage(phone, 'Push is in progress, cannot cancel now. Please wait.');
}

// ── State-based routing ──

async function routeByState(
  state: string,
  phone: string,
  text: string,
  buttonId: string,
  session: Session | null,
  log: any
): Promise<void> {
  switch (state) {
    case 'idle':
      await handleNewIssue(phone, text, log);
      break;

    case 'failed':
      // Support "retry" to resubmit the same issue
      if (text.toLowerCase().trim() === 'retry' && session?.issueText) {
        log.info({ jobId: session.jobId }, 'User retrying failed job');
        await handleNewIssue(phone, session.issueText, log);
      } else {
        await handleNewIssue(phone, text, log);
      }
      break;

    case 'job_submitted':
    case 'analyzing_project':
    case 'claude_running':
    case 'build_ready':
      await sendMessage(phone, MSG_STILL_WORKING(state));
      break;

    case 'awaiting_understanding_confirm':
      if (!session) {
        await clearSession(phone);
        await sendMessage(phone, '*Session expired.* Please send your issue again.');
        break;
      }
      await handleUnderstandingConfirm(phone, text, session, log);
      break;

    case 'awaiting_push_confirm':
      if (!session) {
        await clearSession(phone);
        await sendMessage(phone, '*Session expired.* Please send your issue again.');
        break;
      }
      await handlePushConfirm(phone, text, session, log);
      break;

    case 'pushing':
      await sendMessage(phone, MSG_STILL_WORKING('pushing'));
      break;

    case 'pr_created':
      if (!session) {
        await clearSession(phone);
        await sendMessage(phone, '*Session expired.* Please send your issue again.');
        break;
      }
      await handlePRAction(phone, text, buttonId, session, log);
      break;

    default:
      log.warn({ state }, 'Unknown session state, resetting');
      await clearSession(phone);
      await sendMessage(phone, '*Unknown state.* Session reset.\n\nSend me a new issue or type *help*.');
      break;
  }
}

async function handleUnderstandingConfirm(
  phone: string,
  text: string,
  session: Session,
  log: any
): Promise<void> {
  const normalized = text.toUpperCase().trim();

  if (normalized === 'PROCEED') {
    log.info({ jobId: session.jobId }, 'User confirmed understanding — proceeding to fix');
    await setSession(phone, { state: 'claude_running' });
    await sendMessage(phone, '*Starting the fix now with full project understanding...*');

    // Re-enqueue with continueFrom='fix' so worker skips analysis.
    // Use a new jobId for BullMQ (original jobId is in "completed" state and would be deduped).
    // The session still tracks the original jobId for repo path and branch.
    const fixJobId = `${session.jobId}-fix`;
    await enqueueJob({
      jobId: fixJobId,
      phone,
      issueText: session.issueText,
      continueFrom: 'fix',
    });

  } else if (normalized === 'DETAILS') {
    // Send full architecture details
    try {
      const scan = session.scanJson ? JSON.parse(session.scanJson) : {};
      const profile = session.profileJson ? JSON.parse(session.profileJson) : {};
      const archDoc = session.architectureDoc ? JSON.parse(session.architectureDoc) : {};

      const details = formatFullDetails(scan, profile, archDoc);
      await sendMessage(phone, details);
    } catch (err: any) {
      log.error({ err }, 'Failed to parse stored analysis for DETAILS');
      await sendMessage(phone, '*Could not load details.* Reply *PROCEED* to start the fix or *CANCEL* to abort.');
    }

  } else if (normalized === 'CANCEL') {
    log.info({ jobId: session.jobId }, 'User cancelled after understanding report');
    persistJobToHistory(session, 'cancelled');
    cleanupJob(session.jobId, logger.child({ jobId: session.jobId }));
    await clearSession(phone);
    await sendMessage(phone, '*Cancelled.* Send a new issue anytime.');

  } else {
    await sendMessage(phone, 'Reply *PROCEED* to start the fix, *DETAILS* for full report, or *CANCEL* to abort.');
  }
}

async function handleNewIssue(phone: string, issueText: string, log: any): Promise<void> {
  if (!issueText || issueText.length < 5) {
    await sendMessage(phone, 'Please describe the bug or feature request in detail.\n\nType *help* to see what I can do.');
    return;
  }

  const jobId = uuidv4();
  log.info({ jobId }, 'Creating new job');

  await setSession(phone, {
    state: 'job_submitted',
    jobId,
    issueText,
    repoPath: '',
    branchName: '',
    summary: '',
    filesChanged: [],
    buildUrl: '',
    prUrl: '',
    prNumber: 0,
  });

  await enqueueJob({ jobId, phone, issueText });
  await incrementJobCount(phone);

  const remaining = await getRemainingQuota(phone);
  await sendMessage(phone, MSG_RECEIVED(jobId, remaining));
}

async function handlePushConfirm(
  phone: string,
  text: string,
  session: Session,
  log: any
): Promise<void> {
  const normalized = text.toUpperCase().trim();

  if (normalized === 'YES') {
    await setSession(phone, { state: 'pushing' });
    await sendMessage(phone, MSG_PUSHING());

    const jobLog = logger.child({ jobId: session.jobId });

    try {
      await commitAndPush(session.repoPath, session.branchName, session.summary, jobLog, session.filesChanged);

      const pr = await createPullRequest(
        session.branchName,
        session.issueText,
        session.summary,
        session.filesChanged,
        jobLog
      );

      await setSession(phone, {
        state: 'pr_created',
        prUrl: pr.url,
        prNumber: pr.number,
      });

      await sendPRCard(phone, pr.url, session.issueText, session.summary);
    } catch (err: any) {
      jobLog.error({ err }, 'Push/PR creation failed');
      await setSession(phone, { state: 'awaiting_push_confirm' });
      await sendMessage(phone, MSG_ERROR_PUSH(err.message));
    }
  } else if (normalized === 'NO') {
    persistJobToHistory(session, 'discarded');
    cleanupJob(session.jobId, logger.child({ jobId: session.jobId }));
    await clearSession(phone);
    await sendMessage(phone, MSG_DISCARDED());
  } else {
    await sendMessage(phone, MSG_CONFIRM_REMINDER());
  }
}

async function handlePRAction(
  phone: string,
  text: string,
  buttonId: string,
  session: Session,
  log: any
): Promise<void> {
  const normalized = text.toUpperCase().trim();
  const isAccept = buttonId === 'accept_pr' || normalized === 'ACCEPT';
  const isIgnore = buttonId === 'ignore_pr' || normalized === 'IGNORE';

  const jobLog = logger.child({ jobId: session.jobId });

  if (isAccept) {
    try {
      await mergePullRequest(session.prNumber, jobLog);
    } catch (err: any) {
      // Merge failed — do NOT delete branch or clear session, user can retry
      await sendMessage(
        phone,
        `*Merge failed.* The branch and PR are preserved.\n\nMerge manually: ${session.prUrl}\n\nOr reply *ACCEPT* to retry, *IGNORE* to close.`
      );
      return;
    }

    // Only clean up after successful merge
    await deleteBranch(session.branchName, jobLog);
    persistJobToHistory(session, 'merged');
    cleanupJob(session.jobId, jobLog);
    await clearSession(phone);
    await sendMessage(phone, MSG_MERGED(session.prUrl));
  } else if (isIgnore) {
    await closePullRequest(session.prNumber, jobLog);
    await deleteBranch(session.branchName, jobLog);
    persistJobToHistory(session, 'closed');
    cleanupJob(session.jobId, jobLog);
    await clearSession(phone);
    await sendMessage(phone, MSG_PR_CLOSED());
  } else {
    await sendMessage(phone, MSG_PR_REMINDER());
  }
}
