// Job history persistence via SQLite. All operations are fire-and-forget — never throws.
// Uses better-sqlite3 (synchronous) matching the cleanupJob pattern.

import Database from 'better-sqlite3';
import { config } from '../../config';
import { logger } from '../../utils/logger';
import { Session } from '../session/sessionService';
import { JobOutcome, JobHistoryRecord, StatsResult } from './jobHistoryTypes';

let db: Database.Database | null = null;

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS job_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id        TEXT NOT NULL UNIQUE,
  phone         TEXT NOT NULL,
  issue_text    TEXT NOT NULL,
  source        TEXT DEFAULT 'whatsapp',
  intent        TEXT DEFAULT 'fix',
  severity      TEXT,
  outcome       TEXT NOT NULL,
  duration_ms   INTEGER DEFAULT 0,
  files_changed INTEGER DEFAULT 0,
  file_list     TEXT,
  pr_url        TEXT,
  pr_number     INTEGER,
  branch_name   TEXT,
  summary       TEXT,
  review_approved INTEGER,
  heal_attempts INTEGER DEFAULT 0,
  error_message TEXT,
  created_at    TEXT NOT NULL,
  completed_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`;

const CREATE_INDEX_PHONE_TIME = `CREATE INDEX IF NOT EXISTS idx_history_phone_time ON job_history(phone, completed_at DESC)`;
const CREATE_INDEX_PHONE_OUTCOME = `CREATE INDEX IF NOT EXISTS idx_history_phone_outcome ON job_history(phone, outcome, completed_at)`;

// Migration: add token columns to existing DBs (safe to re-run — uses IF NOT EXISTS pattern via try/catch)
const MIGRATE_TOKEN_COLUMNS = [
  'ALTER TABLE job_history ADD COLUMN token_input INTEGER DEFAULT 0',
  'ALTER TABLE job_history ADD COLUMN token_output INTEGER DEFAULT 0',
  'ALTER TABLE job_history ADD COLUMN estimated_cost_usd REAL DEFAULT 0',
];

export function initJobHistoryDb(): void {
  try {
    db = new Database(config.sqliteDbPath);
    db.pragma('journal_mode = WAL');
    db.exec(CREATE_TABLE_SQL);
    db.exec(CREATE_INDEX_PHONE_TIME);
    db.exec(CREATE_INDEX_PHONE_OUTCOME);

    // Run migrations (ignore "duplicate column" errors for existing DBs)
    for (const sql of MIGRATE_TOKEN_COLUMNS) {
      try { db.exec(sql); } catch { /* column already exists */ }
    }

    logger.info({ path: config.sqliteDbPath }, 'Job history SQLite initialized');
  } catch (err) {
    logger.error({ err }, 'Failed to initialize job history SQLite — history will be unavailable');
    db = null;
  }
}

export function closeJobHistoryDb(): void {
  try {
    if (db) {
      db.close();
      db = null;
      logger.info('Job history SQLite closed');
    }
  } catch (err) {
    logger.error({ err }, 'Error closing job history SQLite');
  }
}

const INSERT_SQL = `
INSERT OR IGNORE INTO job_history (
  job_id, phone, issue_text, source, intent, severity, outcome,
  duration_ms, files_changed, file_list, pr_url, pr_number,
  branch_name, summary, review_approved, heal_attempts, error_message, created_at,
  token_input, token_output, estimated_cost_usd
) VALUES (
  @job_id, @phone, @issue_text, @source, @intent, @severity, @outcome,
  @duration_ms, @files_changed, @file_list, @pr_url, @pr_number,
  @branch_name, @summary, @review_approved, @heal_attempts, @error_message, @created_at,
  @token_input, @token_output, @estimated_cost_usd
)`;

export function persistJobToHistory(
  session: Session,
  outcome: JobOutcome,
  errorMessage?: string,
): void {
  if (!db) return;

  try {
    const durationMs = session.createdAt ? Date.now() - session.createdAt : 0;
    const filesChanged = session.filesChanged || [];

    const record: JobHistoryRecord = {
      job_id: session.jobId,
      phone: session.phone,
      issue_text: (session.issueText || '').slice(0, 2000),
      source: session.source || 'whatsapp',
      intent: outcome === 'query_answered' ? 'query' : 'fix',
      severity: session.severity || null,
      outcome,
      duration_ms: durationMs,
      files_changed: filesChanged.length,
      file_list: filesChanged.length > 0 ? JSON.stringify(filesChanged) : null,
      pr_url: session.prUrl || null,
      pr_number: session.prNumber || null,
      branch_name: session.branchName || null,
      summary: (session.summary || '').slice(0, 2000) || null,
      review_approved: session.reviewApproved === undefined ? null : session.reviewApproved ? 1 : 0,
      heal_attempts: session.healAttempts || 0,
      error_message: errorMessage?.slice(0, 1000) || null,
      created_at: session.createdAt ? new Date(session.createdAt).toISOString() : new Date().toISOString(),
      token_input: session.tokenInputTotal || 0,
      token_output: session.tokenOutputTotal || 0,
      estimated_cost_usd: session.estimatedCostUsd || 0,
    };

    db.prepare(INSERT_SQL).run(record);
    logger.info({ jobId: session.jobId, outcome }, 'Job persisted to history');
  } catch (err) {
    logger.error({ err, jobId: session.jobId }, 'Failed to persist job to history');
  }
}

export function getRecentJobs(phone: string, limit: number = 10): JobHistoryRecord[] {
  if (!db) return [];

  try {
    return db.prepare(
      'SELECT * FROM job_history WHERE phone = ? ORDER BY completed_at DESC LIMIT ?'
    ).all(phone, limit) as JobHistoryRecord[];
  } catch (err) {
    logger.error({ err, phone }, 'Failed to get recent jobs');
    return [];
  }
}

export function getStats(phone: string, days: number = 7): StatsResult {
  const empty: StatsResult = {
    total: 0, succeeded: 0, failed: 0, cancelled: 0,
    avgDurationMs: 0, byOutcome: {}, totalFilesChanged: 0,
  };

  if (!db) return empty;

  try {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const rows = db.prepare(
      'SELECT outcome, COUNT(*) as cnt, SUM(duration_ms) as total_duration, SUM(files_changed) as total_files FROM job_history WHERE phone = ? AND completed_at >= ? GROUP BY outcome'
    ).all(phone, cutoff) as Array<{ outcome: string; cnt: number; total_duration: number; total_files: number }>;

    const byOutcome: Record<string, number> = {};
    let total = 0;
    let succeeded = 0;
    let failed = 0;
    let cancelled = 0;
    let totalDuration = 0;
    let totalFiles = 0;

    for (const row of rows) {
      byOutcome[row.outcome] = row.cnt;
      total += row.cnt;
      totalDuration += row.total_duration || 0;
      totalFiles += row.total_files || 0;

      if (['merged', 'auto_merged', 'query_answered'].includes(row.outcome)) {
        succeeded += row.cnt;
      } else if (row.outcome === 'failed') {
        failed += row.cnt;
      } else if (['cancelled', 'discarded', 'closed'].includes(row.outcome)) {
        cancelled += row.cnt;
      }
    }

    return {
      total,
      succeeded,
      failed,
      cancelled,
      avgDurationMs: total > 0 ? Math.round(totalDuration / total) : 0,
      byOutcome,
      totalFilesChanged: totalFiles,
    };
  } catch (err) {
    logger.error({ err, phone }, 'Failed to get stats');
    return empty;
  }
}

export interface CostSummary {
  totalJobs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  recentJobs: Array<{
    job_id: string;
    issue_text: string;
    token_input: number;
    token_output: number;
    estimated_cost_usd: number;
    completed_at: string;
  }>;
}

export function getCostSummary(phone: string, days: number = 7): CostSummary {
  const empty: CostSummary = {
    totalJobs: 0, totalInputTokens: 0, totalOutputTokens: 0, totalCostUsd: 0, recentJobs: [],
  };

  if (!db) return empty;

  try {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const totals = db.prepare(
      `SELECT COUNT(*) as cnt, COALESCE(SUM(token_input), 0) as total_in,
              COALESCE(SUM(token_output), 0) as total_out, COALESCE(SUM(estimated_cost_usd), 0) as total_cost
       FROM job_history WHERE phone = ? AND completed_at >= ?`
    ).get(phone, cutoff) as { cnt: number; total_in: number; total_out: number; total_cost: number };

    const recent = db.prepare(
      `SELECT job_id, issue_text, token_input, token_output, estimated_cost_usd, completed_at
       FROM job_history WHERE phone = ? AND completed_at >= ? AND (token_input > 0 OR token_output > 0)
       ORDER BY completed_at DESC LIMIT 5`
    ).all(phone, cutoff) as CostSummary['recentJobs'];

    return {
      totalJobs: totals.cnt,
      totalInputTokens: totals.total_in,
      totalOutputTokens: totals.total_out,
      totalCostUsd: Math.round(totals.total_cost * 100) / 100,
      recentJobs: recent,
    };
  } catch (err) {
    logger.error({ err, phone }, 'Failed to get cost summary');
    return empty;
  }
}
