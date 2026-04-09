// ARCH DECISION: Cron runs every 30 minutes. Cleans stale sessions (6h+) and stale directories (2h+).

import fs from 'fs';
import path from 'path';
import { config } from '../config';
import { logger } from '../utils/logger';
import {
  getAllSessionKeys,
  clearSession,
} from '../services/session/sessionService';
import { redis } from '../utils/redis';
import { sendMessage, MSG_TIMEOUT } from '../services/whatsapp/whatsappService';

const CRON_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes
const SESSION_STALE_MS = 6 * 60 * 60 * 1000; // 6 hours
const DIR_STALE_MS = 6 * 60 * 60 * 1000; // 6 hours — matches session TTL to protect gate repos

let cronTimer: NodeJS.Timeout | null = null;

export function startCleanupCron(): void {
  logger.info('Starting cleanup cron (every 30 minutes)');
  cronTimer = setInterval(() => {
    runCleanup().catch((err) => {
      logger.error({ err }, 'Cleanup cron error');
    });
  }, CRON_INTERVAL_MS);
}

export function stopCleanupCron(): void {
  if (cronTimer) {
    clearInterval(cronTimer);
    cronTimer = null;
    logger.info('Cleanup cron stopped');
  }
}

async function runCleanup(): Promise<void> {
  logger.info('Running cleanup cron');

  await cleanStaleSessions();
  cleanStaleDirectories();
}

async function cleanStaleSessions(): Promise<void> {
  try {
    const keys = await getAllSessionKeys();
    const now = Date.now();

    for (const key of keys) {
      try {
        const data = await redis.get(key);
        if (!data) continue;

        const session = JSON.parse(data);
        const age = now - (session.updatedAt || session.createdAt || 0);

        if (age > SESSION_STALE_MS) {
          const phone = session.phone;
          logger.info({ phone, age: Math.round(age / 60000) + 'm' }, 'Cleaning stale session');

          if (phone) {
            await sendMessage(phone, MSG_TIMEOUT());
          }

          await clearSession(phone);
        }
      } catch (err) {
        logger.error({ err, key }, 'Error processing stale session');
      }
    }
  } catch (err) {
    logger.error({ err }, 'Error in stale session cleanup');
  }
}

function cleanStaleDirectories(): void {
  try {
    if (!fs.existsSync(config.jobsDir)) return;

    const entries = fs.readdirSync(config.jobsDir);
    const now = Date.now();

    for (const entry of entries) {
      try {
        const fullPath = path.join(config.jobsDir, entry);
        const stats = fs.statSync(fullPath);

        if (!stats.isDirectory()) continue;

        const age = now - stats.mtimeMs;
        if (age > DIR_STALE_MS) {
          logger.info({ dir: entry, age: Math.round(age / 60000) + 'm' }, 'Removing stale job directory');
          fs.rmSync(fullPath, { recursive: true, force: true });
        }
      } catch (err) {
        logger.error({ err, entry }, 'Error cleaning stale directory');
      }
    }
  } catch (err) {
    logger.error({ err }, 'Error in stale directory cleanup');
  }
}
