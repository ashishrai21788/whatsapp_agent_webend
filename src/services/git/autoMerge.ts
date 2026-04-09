// Feature 3.4 — Auto-Merge on CI Pass
// For low-risk fixes (autoMergeEligible), skip human confirmation — merge after CI passes.

import axios from 'axios';
import { config } from '../../config';
import { logger } from '../../utils/logger';
import { mergePullRequest, deleteBranch } from './gitService';
import { sendMessage } from '../whatsapp/whatsappService';
import { getSession, setSession, clearSession } from '../session/sessionService';
import { cleanupJob } from '../cleanup';
import { persistJobToHistory } from '../history/jobHistoryService';

type CIStatus = 'success' | 'failure' | 'pending';

const MAX_WAIT_MS = 10 * 60 * 1000;  // 10 minutes
const POLL_INTERVAL_MS = 30 * 1000;   // 30 seconds

function githubApi() {
  return axios.create({
    baseURL: `https://api.github.com/repos/${config.githubOwner}/${config.githubRepo}`,
    timeout: 10_000,
    headers: {
      Authorization: `Bearer ${config.githubToken}`,
      Accept: 'application/vnd.github.v3+json',
    },
  });
}

async function getCIStatus(prNumber: number): Promise<CIStatus> {
  try {
    const prResponse = await githubApi().get(`/pulls/${prNumber}`);
    const sha = prResponse.data.head.sha;

    const checksResponse = await githubApi().get(`/commits/${sha}/check-runs`);
    const runs = checksResponse.data.check_runs;

    if (!runs || runs.length === 0) {
      return 'success';
    }

    if (runs.every((r: any) => r.conclusion === 'success')) return 'success';
    if (runs.some((r: any) => r.conclusion === 'failure')) return 'failure';
    return 'pending';
  } catch (err: any) {
    logger.warn({ err: err.message, prNumber }, 'Failed to check CI status');
    return 'pending';
  }
}

// Helper to clean up and reset session on any terminal auto-merge outcome
async function autoMergeCleanup(phone: string, jobId: string, branchName: string): Promise<void> {
  const log = logger.child({ jobId });
  cleanupJob(jobId, log);
  await clearSession(phone);
}

export async function watchCIAndAutoMerge(
  prNumber: number,
  branchName: string,
  jobId: string,
  phone: string
): Promise<void> {
  const log = logger.child({ jobId, prNumber });

  await sendMessage(
    phone,
    '*Low-risk fix detected.* Will auto-merge if CI passes...'
  );

  const startTime = Date.now();

  const poll = async (): Promise<void> => {
    try {
      if (Date.now() - startTime > MAX_WAIT_MS) {
        log.warn('CI timed out, falling back to manual merge');
        // Update session to pr_created so user can manually ACCEPT/IGNORE
        await setSession(phone, { state: 'pr_created' });
        await sendMessage(
          phone,
          [
            `*CI timed out* for PR #${prNumber}.`,
            '',
            'Reply *ACCEPT* to merge or *IGNORE* to close.',
          ].join('\n')
        );
        return;
      }

      const ciStatus = await getCIStatus(prNumber);

      if (ciStatus === 'success') {
        try {
          await mergePullRequest(prNumber, log);
          await deleteBranch(branchName, log);
          const session = await getSession(phone);
          if (session) persistJobToHistory(session, 'auto_merged');
          await autoMergeCleanup(phone, jobId, branchName);
          await sendMessage(
            phone,
            [
              `*PR #${prNumber} auto-merged!*`,
              '',
              'Low-risk fix — CI passed, no manual review needed.',
              '',
              'Send me another issue anytime!',
            ].join('\n')
          );
        } catch (err: any) {
          log.error({ err: err.message }, 'Auto-merge failed');
          // Fall back to manual — let user decide
          await setSession(phone, { state: 'pr_created' });
          await sendMessage(
            phone,
            `*Auto-merge failed.* Reply *ACCEPT* to merge PR #${prNumber} manually or *IGNORE* to close.`
          );
        }
        return;
      }

      if (ciStatus === 'failure') {
        log.info('CI failed, auto-merge cancelled');
        // Fall back to manual — let user decide
        await setSession(phone, { state: 'pr_created' });
        await sendMessage(
          phone,
          [
            `*CI failed* for PR #${prNumber}. Auto-merge cancelled.`,
            '',
            'Reply *ACCEPT* to merge anyway or *IGNORE* to close.',
          ].join('\n')
        );
        return;
      }

      // Still pending — poll again
      setTimeout(() => { poll().catch(handlePollError); }, POLL_INTERVAL_MS);
    } catch (err: any) {
      handlePollError(err);
    }
  };

  const handlePollError = async (err: any) => {
    log.error({ err: err?.message || err }, 'Auto-merge poll error');
    await setSession(phone, { state: 'pr_created' });
    await sendMessage(
      phone,
      `*Auto-merge error.* Reply *ACCEPT* to merge PR #${prNumber} manually or *IGNORE* to close.`
    ).catch(() => {});
  };

  // Start polling after first interval
  setTimeout(() => { poll().catch(handlePollError); }, POLL_INTERVAL_MS);
}
