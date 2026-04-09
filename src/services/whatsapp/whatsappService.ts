// ARCH DECISION: All WhatsApp messages go through this service.
// sendMessage NEVER throws (RULE per SKILL-12). Retry once on 5xx. 8s timeout.
// Long messages auto-split into multiple WhatsApp messages.

import axios, { AxiosError } from 'axios';
import { config } from '../../config';
import { logger } from '../../utils/logger';

const WA_API_TIMEOUT_MS = 8000;
const MAX_WA_LENGTH = 4096;    // WhatsApp hard limit
const SOFT_SPLIT_LENGTH = 3500; // Split before hard limit to avoid mid-word breaks

function waApi() {
  return axios.create({
    baseURL: `https://graph.facebook.com/v19.0/${config.whatsappPhoneNumberId}`,
    timeout: WA_API_TIMEOUT_MS,
    headers: {
      Authorization: `Bearer ${config.whatsappToken}`,
      'Content-Type': 'application/json',
    },
  });
}

// ── Core send function — auto-splits long messages ──

export async function sendMessage(phone: string, text: string): Promise<void> {
  const chunks = splitMessage(text, SOFT_SPLIT_LENGTH);

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks.length > 1
      ? `${chunks[i]}\n_[${i + 1}/${chunks.length}]_`
      : chunks[i];

    const payload = {
      messaging_product: 'whatsapp',
      to: phone,
      type: 'text',
      text: { body: chunk.slice(0, MAX_WA_LENGTH) },
    };

    try {
      await waApi().post('/messages', payload);
    } catch (err: unknown) {
      const axiosErr = err as AxiosError;
      const status = axiosErr.response?.status;

      if (!status || status >= 500) {
        logger.warn({ phone, status }, 'WhatsApp send failed, retrying in 2s');
        await sleep(2000);
        try {
          await waApi().post('/messages', payload);
        } catch (retryErr) {
          logger.error({ err: retryErr, phone }, 'WhatsApp send retry failed');
        }
      } else {
        logger.error({ err: axiosErr.message, phone, status }, 'WhatsApp send failed');
      }
    }

    // Small delay between chunks to maintain delivery order
    if (i < chunks.length - 1) {
      await sleep(300);
    }
  }
}

function splitMessage(text: string, maxLen: number): string[] {
  if (text.length <= maxLen) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= maxLen) {
      chunks.push(remaining);
      break;
    }

    // Try to split at a newline
    let splitIndex = remaining.lastIndexOf('\n', maxLen);
    if (splitIndex < maxLen * 0.5) {
      // No good newline, try space
      splitIndex = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitIndex < maxLen * 0.3) {
      // No good break, hard split
      splitIndex = maxLen;
    }

    chunks.push(remaining.slice(0, splitIndex));
    remaining = remaining.slice(splitIndex).trimStart();
  }

  return chunks;
}

// ── Interactive messages ──

export async function sendBuildPreview(
  phone: string,
  buildUrl: string,
  summary: string,
  filesChanged: string[]
): Promise<void> {
  const filesList = filesChanged
    .slice(0, 8)
    .map(f => `  - \`${f}\``)
    .join('\n');
  const moreCount = filesChanged.length > 8 ? `\n  _+ ${filesChanged.length - 8} more_` : '';

  const message = [
    `*Fix ready for review!*`,
    ``,
    `*Summary:* ${summary.slice(0, 500)}`,
    ``,
    `*Files modified (${filesChanged.length}):*`,
    filesList + moreCount,
    ``,
    `*Preview:* ${buildUrl}`,
    ``,
    `Reply *YES* to push to GitHub`,
    `Reply *NO* to discard`,
  ].join('\n');

  await sendMessage(phone, message);
}

export async function sendPRCard(
  phone: string,
  prUrl: string,
  issueText: string,
  summary: string
): Promise<void> {
  const bodyText = [
    `*Pull Request Created*`,
    ``,
    `*Issue:* ${issueText.slice(0, 150)}`,
    `*Summary:* ${summary.slice(0, 200)}`,
    ``,
    prUrl,
  ].join('\n');

  const payload = {
    messaging_product: 'whatsapp',
    to: phone,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: bodyText.slice(0, 1024) }, // WhatsApp button body limit
      action: {
        buttons: [
          {
            type: 'reply',
            reply: { id: 'accept_pr', title: 'Accept & Merge' },
          },
          {
            type: 'reply',
            reply: { id: 'ignore_pr', title: 'Ignore & Close' },
          },
        ],
      },
    },
  };

  try {
    await waApi().post('/messages', payload);
  } catch (err: unknown) {
    const axiosErr = err as AxiosError;
    logger.error({ err: axiosErr.message, phone }, 'Failed to send PR card, falling back to text');
    await sendMessage(
      phone,
      `*PR created:* ${prUrl}\n\nReply *ACCEPT* to merge or *IGNORE* to close.`
    );
  }
}

// ── Message templates (WhatsApp-formatted) ──

export function MSG_HELP(): string {
  return [
    '*WhatsApp Code Agent v3*',
    '',
    'Send me a bug report, feature request, or any code task and I will:',
    '1. Triage severity (CRITICAL/HIGH/MEDIUM/LOW)',
    '2. Clone your repo and create a branch',
    '3. Deep project intelligence (architecture, conventions, risks)',
    '4. Show you an understanding report for approval',
    '5. Fix the issue with Claude Code (full project context)',
    '6. Build with self-healing (auto-fix build errors)',
    '7. Auto-merge low-risk fixes or ask you to confirm',
    '',
    '*Commands:*',
    '  *help* — Show this message',
    '  *status* — Check current job progress',
    '  *cancel* — Cancel the current job',
    '  *retry* — Retry last failed job',
    '  *history* — View recent completed jobs',
    '  *stats* — View job success rates (7 days)',
    '  *cost* — View estimated token usage & costs',
    '',
    '*During analysis:*',
    '  *PROCEED* — Start fixing after review',
    '  *DETAILS* — See full architecture report',
    '  *CANCEL* — Abort the job',
    '',
    '*During a job:*',
    '  *YES* — Push changes to GitHub',
    '  *NO* — Discard changes',
    '  *ACCEPT* — Merge the PR',
    '  *IGNORE* — Close the PR',
    '',
    'Also connected to Sentry for auto-detecting production errors.',
    '',
    'Just type your request to get started!',
  ].join('\n');
}

export function MSG_RECEIVED(jobId: string, remaining?: number): string {
  const parts = [
    '*Issue received!*',
    '',
    `Job: \`${jobId.slice(0, 8)}\``,
    '',
    '*Pipeline:*',
    '  1. Severity triage',
    '  2. Clone repo',
    '  3. Deep project intelligence',
    '  4. Understanding report + your approval',
    '  5. Claude Code fix + review',
    '  6. Self-healing build',
    '  7. Preview / auto-merge',
    '',
    'First-time projects: ~5-7 min (deep analysis).',
    'Known projects: ~3-5 min (cached). Type *status* to check.',
  ];
  if (remaining !== undefined && remaining >= 0) {
    parts.push('', `_${remaining} job${remaining !== 1 ? 's' : ''} remaining this hour_`);
  }
  return parts.join('\n');
}

export function MSG_CLONING(): string {
  return '*[Step 1/3]* Cloning repository and creating branch...';
}

export function MSG_CLAUDE_WORKING(): string {
  return '*[Step 2/3]* Claude Code is analyzing and working on the issue...\n\nThis usually takes 1-3 minutes.';
}

export function MSG_BUILDING(): string {
  return '*[Step 3/3]* Changes applied! Building preview...';
}

export function MSG_PUSHING(): string {
  return '*Pushing to GitHub* and creating Pull Request...';
}

export function MSG_DISCARDED(): string {
  return '*Fix discarded.* No changes pushed.\n\nSend me a new issue anytime!';
}

export function MSG_MERGED(prUrl: string): string {
  return `*Pull Request merged!*\n\n${prUrl}\n\nFix is now on main branch. Send me another issue anytime!`;
}

export function MSG_PR_CLOSED(): string {
  return '*PR closed* and branch deleted.\n\nSend me a new issue anytime!';
}

export function MSG_STILL_WORKING(state: string): string {
  const labels: Record<string, string> = {
    job_submitted: 'Queued (Step 1/7)',
    analyzing_project: 'Deep project analysis (Step 3/7)',
    claude_running: 'Claude fixing with full context (Step 5/7)',
    build_ready: 'Self-healing build (Step 6/7)',
    pushing: 'Pushing to GitHub (Step 7/7)',
  };
  return `Still working: *${labels[state] || state}*\n\nType *status* for details or *cancel* to abort.`;
}

export function MSG_ERROR_CLAUDE(err: string, jobId: string): string {
  return [
    '*Claude could not complete this task.*',
    '',
    `*Reason:* ${err.slice(0, 300)}`,
    '',
    `Job: \`${jobId.slice(0, 8)}\``,
    '',
    '*What to try:*',
    '  - Rephrase with more detail',
    '  - Break into a smaller task',
    '  - Include the file name if known',
    '  - Type *retry* to try again',
  ].join('\n');
}

export function MSG_ERROR_BUILD(err: string): string {
  return [
    '*Build failed after applying fix.*',
    '',
    `*Error:* ${err.slice(0, 300)}`,
    '',
    '*What to try:*',
    '  - Add "make sure the build passes" to your request',
    '  - Specify the framework/build tool if unusual',
  ].join('\n');
}

export function MSG_ERROR_PUSH(err: string): string {
  return `*Push failed.*\n\n${err.slice(0, 200)}\n\nReply *YES* to retry or *NO* to discard.`;
}

export function MSG_RATE_LIMIT(mins: number): string {
  return `*Rate limit reached.* You can submit ${config.maxJobsPerHour} jobs per hour.\n\nTry again in ~${mins} minutes.`;
}

export function MSG_TIMEOUT(): string {
  return '*Job timed out* after 6 hours. Files cleaned up.\n\nPlease send your issue again.';
}

export function MSG_CONFIRM_REMINDER(): string {
  return 'Reply *YES* to push to GitHub or *NO* to discard the fix.';
}

export function MSG_PR_REMINDER(): string {
  return 'Tap *Accept & Merge* or *Ignore & Close* above.\n\nOr type *ACCEPT* or *IGNORE*.';
}

// ── v2 message templates ──

export function MSG_TRIAGE(severity: string, category: string, reasoning: string): string {
  const icons: Record<string, string> = {
    CRITICAL: 'CRITICAL',
    HIGH: 'HIGH',
    MEDIUM: 'MEDIUM',
    LOW: 'LOW',
  };
  return [
    `*Severity:* ${icons[severity] || severity} ${severity}`,
    `*Category:* ${category}`,
    `*Assessment:* ${reasoning.slice(0, 200)}`,
  ].join('\n');
}

export function MSG_REVIEW_APPROVED(): string {
  return '*Reviewer Agent:* Fix approved. Proceeding to build.';
}

export function MSG_REVIEW_REJECTED(issues: string[], suggestion?: string): string {
  const parts = [
    '*Reviewer Agent found issues:*',
    '',
    ...issues.slice(0, 5).map(i => `  - ${i}`),
  ];
  if (suggestion) {
    parts.push('', `*Suggestion:* ${suggestion.slice(0, 300)}`);
  }
  parts.push('', '_Fixer agent will retry with this feedback..._');
  return parts.join('\n');
}

export function MSG_BUILD_HEALING(attempt: number, error: string): string {
  return `*Build failed* (attempt ${attempt}). Self-healing agent is fixing the build error...\n\n_Error: ${error.slice(0, 150)}_`;
}

export function MSG_BUILD_HEALED(attempts: number): string {
  return `*Build healed* after ${attempts} fix attempt${attempts !== 1 ? 's' : ''}. Proceeding...`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
