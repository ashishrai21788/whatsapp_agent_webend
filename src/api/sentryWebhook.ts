// Feature 2.1 — Sentry Integration
// Auto-detect production errors from Sentry webhooks and create agent jobs.

import { Request, Response } from 'express';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config';
import { logger } from '../utils/logger';
import { enqueueJob } from '../queue/queue';
import { sendMessage } from '../services/whatsapp/whatsappService';

interface SentryEvent {
  title: string;
  culprit?: string;
  level: string;
  event_id?: string;
  url?: string;
}

interface SentryIssue {
  title: string;
  shortId: string;
  count?: string;
  level: string;
}

export function handleSentryWebhook(req: Request, res: Response): void {
  res.sendStatus(200);

  processSentryAsync(req.body, req.headers).catch((err) => {
    logger.error({ err }, 'Sentry webhook processing error');
  });
}

async function processSentryAsync(
  body: any,
  headers: Record<string, any>
): Promise<void> {
  // Verify Sentry webhook HMAC signature if secret is configured
  if (config.sentryWebhookSecret) {
    const sentrySignature = headers['sentry-hook-signature'];
    if (!sentrySignature) {
      logger.warn('Sentry webhook missing signature, rejecting');
      return;
    }
    const rawBody = typeof body === 'string' ? body : JSON.stringify(body);
    const expected = crypto
      .createHmac('sha256', config.sentryWebhookSecret)
      .update(rawBody)
      .digest('hex');
    if (sentrySignature !== expected) {
      logger.warn('Sentry webhook signature mismatch, rejecting');
      return;
    }
  }

  const action = body?.action;
  const data = body?.data;

  if (!data) {
    logger.debug('Sentry webhook with no data, ignoring');
    return;
  }

  // Handle different Sentry webhook types
  const event: SentryEvent | undefined = data.event;
  const issue: SentryIssue | undefined = data.issue;

  // Only process new issues or events with high occurrence
  if (action !== 'created' && action !== 'triggered') {
    logger.debug({ action }, 'Sentry action not actionable, ignoring');
    return;
  }

  const errorTitle = event?.title || issue?.title;
  if (!errorTitle) {
    logger.debug('No error title in Sentry payload');
    return;
  }

  const errorLevel = event?.level || issue?.level || 'error';
  if (errorLevel !== 'error' && errorLevel !== 'fatal') {
    logger.debug({ level: errorLevel }, 'Sentry event level below threshold');
    return;
  }

  const occurrences = parseInt(issue?.count || '1', 10);
  if (occurrences < config.sentryAutoFixThreshold) {
    logger.debug({ occurrences, threshold: config.sentryAutoFixThreshold }, 'Below auto-fix threshold');
    return;
  }

  // Build structured issue description
  const issueText = buildIssueFromSentry(errorTitle, event, issue);

  const jobId = uuidv4();
  const adminPhone = config.adminPhone || config.allowedPhoneNumbers[0];

  if (!adminPhone) {
    logger.error('No admin phone configured for Sentry auto-fix notifications');
    return;
  }

  logger.info({ jobId, errorTitle, occurrences }, 'Auto-creating job from Sentry alert');

  await enqueueJob({
    jobId,
    phone: adminPhone,
    issueText,
    source: 'sentry',
    priority: errorLevel === 'fatal' ? 100 : 75,
  });

  await sendMessage(
    adminPhone,
    [
      '*Sentry Auto-Fix Triggered*',
      '',
      `*Error:* ${errorTitle.slice(0, 200)}`,
      `*Occurrences:* ${occurrences}`,
      `*Level:* ${errorLevel.toUpperCase()}`,
      '',
      `Job \`${jobId.slice(0, 8)}\` created automatically.`,
      'I will notify you when the fix is ready.',
    ].join('\n')
  );
}

function buildIssueFromSentry(
  title: string,
  event?: SentryEvent,
  issue?: SentryIssue
): string {
  const parts = [
    `PRODUCTION ERROR (auto-detected by Sentry):`,
    title,
    '',
  ];

  if (event?.culprit) {
    parts.push(`Culprit: ${event.culprit}`);
  }
  if (issue?.count) {
    parts.push(`Occurrences: ${issue.count}`);
  }
  if (event?.url) {
    parts.push(`Sentry URL: ${event.url}`);
  }

  parts.push('', 'Fix this production error. Focus on the root cause.');

  return parts.join('\n');
}
