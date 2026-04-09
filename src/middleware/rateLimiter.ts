// RULE-013: MAX_JOBS_PER_HOUR per phone number. Redis-backed sliding window.
// IMPORTANT: Only counts actual job submissions, NOT help/status/cancel/YES/NO messages.
// The middleware does a read-only check; incrementJobCount() is called from messageHandler on job creation.

import { Request, Response, NextFunction } from 'express';
import { config } from '../config';
import { redis } from '../utils/redis';
import { logger } from '../utils/logger';
import { sendMessage, MSG_RATE_LIMIT } from '../services/whatsapp/whatsappService';

const RATE_LIMIT_PREFIX = 'ratelimit:';

// Query remaining quota for a phone number
export async function getRemainingQuota(phone: string): Promise<number> {
  try {
    const key = `${RATE_LIMIT_PREFIX}${phone}`;
    const now = Date.now();
    const windowStart = now - config.rateLimitWindowMs;
    await redis.zremrangebyscore(key, 0, windowStart);
    const count = await redis.zcard(key);
    return Math.max(0, config.maxJobsPerHour - count);
  } catch {
    return -1; // Unknown
  }
}

// Called from messageHandler when a job is actually enqueued (not on every message)
export async function incrementJobCount(phone: string): Promise<void> {
  try {
    const key = `${RATE_LIMIT_PREFIX}${phone}`;
    const now = Date.now();
    await redis.zadd(key, now, `${now}`);
    await redis.expire(key, Math.ceil(config.rateLimitWindowMs / 1000));
  } catch (err) {
    logger.error({ err, phone }, 'Failed to increment job count');
  }
}

export async function rateLimiter(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const body = req.body;
    const message = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];

    if (!message) {
      next();
      return;
    }

    const phone = message.from;
    if (!phone) {
      next();
      return;
    }

    const key = `${RATE_LIMIT_PREFIX}${phone}`;
    const now = Date.now();
    const windowStart = now - config.rateLimitWindowMs;

    // Read-only check: clean expired + count current window (no increment)
    await redis.zremrangebyscore(key, 0, windowStart);
    const count = await redis.zcard(key);

    if (count >= config.maxJobsPerHour) {
      const minutesRemaining = Math.ceil(config.rateLimitWindowMs / 60000);
      logger.warn({ phone, count, limit: config.maxJobsPerHour }, 'Rate limit exceeded');

      // RULE-006: Return 200 immediately so WhatsApp doesn't retry
      res.sendStatus(200);

      // Notify user asynchronously — no job queued (RULE-013)
      sendMessage(phone, MSG_RATE_LIMIT(minutesRemaining)).catch(() => {});
      return; // Do NOT call next() — blocks handleWebhook from running
    }

    next();
  } catch (err) {
    logger.error({ err }, 'Rate limiter error, allowing request');
    next(); // Fail open — don't block on rate limiter failures
  }
}
