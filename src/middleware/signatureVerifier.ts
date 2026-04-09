// RULE-015: HMAC-SHA256 signature verified on every POST using crypto.timingSafeEqual.
// Invalid signatures get HTTP 401, logged with IP.

import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { config } from '../config';
import { logger } from '../utils/logger';

export function signatureVerifier(req: Request, res: Response, next: NextFunction): void {
  const signature = req.headers['x-hub-signature-256'] as string | undefined;

  if (!signature) {
    logger.warn({ ip: req.ip }, 'Missing X-Hub-Signature-256 header');
    res.sendStatus(401);
    return;
  }

  const rawBody = (req as any).rawBody as Buffer;
  if (!rawBody) {
    logger.warn({ ip: req.ip }, 'No raw body available for signature verification');
    res.sendStatus(401);
    return;
  }

  const expectedSignature =
    'sha256=' +
    crypto.createHmac('sha256', config.whatsappAppSecret).update(rawBody).digest('hex');

  const sigBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (sigBuffer.length !== expectedBuffer.length) {
    logger.warn({ ip: req.ip }, 'Invalid webhook signature (length mismatch)');
    res.sendStatus(401);
    return;
  }

  if (!crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
    logger.warn({ ip: req.ip }, 'Invalid webhook signature');
    res.sendStatus(401);
    return;
  }

  next();
}
