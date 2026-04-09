// ARCH DECISION: Redis-backed sessions keyed by phone number. Persisted before AND after every state change (RULE-005).

import { redis } from '../../utils/redis';
import { logger } from '../../utils/logger';
import { Severity } from '../../queue/jobTypes';

// ARCH DECISION: 'done' state removed — pr_created transitions directly to idle via clearSession.
export type SessionState =
  | 'idle'
  | 'job_submitted'
  | 'analyzing_project'
  | 'awaiting_understanding_confirm'
  | 'claude_running'
  | 'build_ready'
  | 'awaiting_push_confirm'
  | 'pushing'
  | 'pr_created'
  | 'failed';

export interface Session {
  phone: string;
  state: SessionState;
  jobId: string;
  issueText: string;
  repoPath: string;
  branchName: string;
  summary: string;
  filesChanged: string[];
  buildUrl: string;
  prUrl: string;
  prNumber: number;
  createdAt: number;
  updatedAt: number;
  // v2 fields
  severity?: Severity;
  reviewApproved?: boolean;
  reviewIssues?: string[];
  healAttempts?: number;
  autoMergeEligible?: boolean;
  source?: string;
  // v3: Project intelligence
  profileJson?: string;        // Cached ProjectProfile JSON
  architectureDoc?: string;    // Cached ArchitectureDoc JSON
  scanJson?: string;           // Cached SurfaceScanResult JSON
  isKnownProject?: boolean;    // Whether profile came from cache
  // v4: Token tracking
  tokenInputTotal?: number;
  tokenOutputTotal?: number;
  estimatedCostUsd?: number;
}

const SESSION_PREFIX = 'session:';
const SESSION_TTL_SECONDS = 6 * 60 * 60; // 6 hours

function sessionKey(phone: string): string {
  return `${SESSION_PREFIX}${phone}`;
}

export async function getSession(phone: string): Promise<Session | null> {
  try {
    const data = await redis.get(sessionKey(phone));
    if (!data) return null;
    return JSON.parse(data) as Session;
  } catch (err) {
    logger.error({ err, phone }, 'Failed to get session from Redis');
    return null;
  }
}

export async function setSession(phone: string, session: Partial<Session>): Promise<void> {
  try {
    const existing = await getSession(phone);
    const defaults: Session = {
      phone,
      state: 'idle',
      jobId: '',
      issueText: '',
      repoPath: '',
      branchName: '',
      summary: '',
      filesChanged: [],
      buildUrl: '',
      prUrl: '',
      prNumber: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const merged: Session = {
      ...defaults,
      ...existing,
      ...session,
      updatedAt: Date.now(),
    };
    await redis.set(sessionKey(phone), JSON.stringify(merged), 'EX', SESSION_TTL_SECONDS);
  } catch (err) {
    logger.error({ err, phone }, 'Failed to set session in Redis');
  }
}

export async function clearSession(phone: string): Promise<void> {
  try {
    await redis.del(sessionKey(phone));
  } catch (err) {
    logger.error({ err, phone }, 'Failed to clear session from Redis');
  }
}

export async function getAllSessionKeys(): Promise<string[]> {
  try {
    // Use SCAN instead of KEYS to avoid blocking Redis on large datasets
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [nextCursor, batch] = await redis.scan(cursor, 'MATCH', `${SESSION_PREFIX}*`, 'COUNT', 100);
      cursor = nextCursor;
      keys.push(...batch);
    } while (cursor !== '0');
    return keys;
  } catch (err) {
    logger.error({ err }, 'Failed to list session keys');
    return [];
  }
}
