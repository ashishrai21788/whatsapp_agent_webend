// ARCH DECISION: BullMQ for reliable job processing. Jobs survive server restarts via Redis persistence.

import { Queue } from 'bullmq';
import { redis } from '../utils/redis';
import { AgentJobData, QUEUE_NAME } from './jobTypes';

export const agentQueue = new Queue<AgentJobData>(QUEUE_NAME, {
  connection: redis,
  defaultJobOptions: {
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 50 },
    // attempts: 1 — worker handles all errors internally with try/catch.
    // BullMQ retry would cause duplicate messages and wasted API credits.
    attempts: 1,
  },
});

export async function enqueueJob(data: AgentJobData): Promise<void> {
  await agentQueue.add('process-issue', data, {
    jobId: data.jobId,
  });
}

export async function isQueueHealthy(): Promise<boolean> {
  try {
    await agentQueue.getJobCounts();
    return true;
  } catch {
    return false;
  }
}
