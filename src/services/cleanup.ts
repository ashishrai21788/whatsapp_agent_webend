// SKILL-11: cleanup_job — Synchronous, NEVER throws. Used in finally blocks.

import fs from 'fs';
import path from 'path';
import { config } from '../config';
import { Logger } from '../utils/logger';

export function cleanupJob(jobId: string, log: Logger): void {
  try {
    const jobPath = path.join(config.jobsDir, jobId);
    fs.rmSync(jobPath, { recursive: true, force: true });
    log.info({ jobId }, 'Job files cleaned up');
  } catch (err) {
    log.error({ err, jobId }, 'Cleanup failed (swallowed)');
    // NEVER throw — errors are logged and swallowed
  }
}
