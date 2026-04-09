// ARCH DECISION: Express server handles webhook, health check, and static preview serving.
// Graceful shutdown on SIGTERM/SIGINT.

import dotenv from 'dotenv';
dotenv.config(); // Must run before any config import

import express from 'express';
import path from 'path';
import { config } from './config';
import { logger } from './utils/logger';
import { isRedisHealthy } from './utils/redis';
import { isQueueHealthy } from './queue/queue';
import { verifyWebhook, handleWebhook } from './api/messageHandler';
import { handleSentryWebhook } from './api/sentryWebhook';
import { signatureVerifier } from './middleware/signatureVerifier';
import { rateLimiter } from './middleware/rateLimiter';
import { startCleanupCron, stopCleanupCron } from './cron/cleanup';
import { initJobHistoryDb, closeJobHistoryDb } from './services/history/jobHistoryService';

const app = express();

// Raw body needed for HMAC verification, then JSON parse
app.use(
  express.json({
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

// ── Health check ──
app.get('/health', async (_req, res) => {
  try {
    const [redisOk, queueOk] = await Promise.all([isRedisHealthy(), isQueueHealthy()]);
    res.json({
      status: redisOk && queueOk ? 'healthy' : 'degraded',
      redis: redisOk ? 'connected' : 'disconnected',
      queue: queueOk ? 'connected' : 'disconnected',
      uptime: process.uptime(),
    });
  } catch (err) {
    res.status(500).json({ status: 'unhealthy', error: 'Health check failed' });
  }
});

// ── WhatsApp webhook verification ──
app.get('/webhook', verifyWebhook);

// ── WhatsApp webhook — signature + rate limit + handler ──
app.post('/webhook', signatureVerifier, rateLimiter, handleWebhook);

// ── Sentry webhook — auto-creates jobs from production errors ──
app.post('/webhooks/sentry', handleSentryWebhook);

// ── Static preview serving ──
app.use('/preview', express.static(path.join(config.jobsDir)));

// ── Start server ──
const server = app.listen(config.port, () => {
  logger.info({ port: config.port, env: config.nodeEnv }, 'Server started');
  startCleanupCron();
  initJobHistoryDb();
});

// ── Graceful shutdown ──
async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Server shutting down');
  stopCleanupCron();
  closeJobHistoryDb();
  server.close(() => {
    logger.info('HTTP server closed');
    process.exit(0);
  });

  // Force exit after 10s
  setTimeout(() => {
    logger.warn('Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

export default app;
