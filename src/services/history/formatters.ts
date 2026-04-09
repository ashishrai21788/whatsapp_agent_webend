// WhatsApp-formatted output for /history, /stats, and /cost commands.

import { JobHistoryRecord, StatsResult } from './jobHistoryTypes';
import { CostSummary } from './jobHistoryService';

const OUTCOME_LABELS: Record<string, string> = {
  merged: 'Merged',
  auto_merged: 'Auto-merged',
  query_answered: 'Answered',
  closed: 'PR closed',
  discarded: 'Discarded',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

function formatDuration(ms: number): string {
  if (ms <= 0) return '-';
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  return `${mins}m ${remSecs}s`;
}

function formatDate(isoDate: string): string {
  try {
    const d = new Date(isoDate);
    const month = d.toLocaleString('en-US', { month: 'short' });
    const day = d.getDate();
    const hour = d.getHours().toString().padStart(2, '0');
    const min = d.getMinutes().toString().padStart(2, '0');
    return `${month} ${day}, ${hour}:${min}`;
  } catch {
    return isoDate;
  }
}

export function formatHistoryMessage(jobs: JobHistoryRecord[]): string {
  if (jobs.length === 0) {
    return 'No job history found. Complete a job to see it here.';
  }

  const lines: string[] = [
    `*Recent Jobs* (${jobs.length})`,
    '',
  ];

  for (const job of jobs) {
    const outcome = OUTCOME_LABELS[job.outcome] || job.outcome;
    const duration = formatDuration(job.duration_ms);
    const date = formatDate(job.completed_at || job.created_at);
    const issue = job.issue_text.slice(0, 60) + (job.issue_text.length > 60 ? '...' : '');

    lines.push(`*${outcome}* | ${date} | ${duration}`);
    lines.push(`  _${issue}_`);

    if (job.files_changed > 0) {
      lines.push(`  ${job.files_changed} file${job.files_changed !== 1 ? 's' : ''} changed`);
    }
    if (job.pr_url) {
      lines.push(`  PR: ${job.pr_url}`);
    }
    if (job.estimated_cost_usd && job.estimated_cost_usd > 0) {
      lines.push(`  Est. cost: ~$${job.estimated_cost_usd.toFixed(2)}`);
    }
    if (job.error_message) {
      lines.push(`  Error: ${job.error_message.slice(0, 80)}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

export function formatStatsMessage(stats: StatsResult, days: number): string {
  if (stats.total === 0) {
    return `No jobs in the last ${days} day${days !== 1 ? 's' : ''}. Send me an issue to get started!`;
  }

  const successRate = stats.total > 0 ? Math.round((stats.succeeded / stats.total) * 100) : 0;

  const lines: string[] = [
    `*Job Stats* (last ${days} day${days !== 1 ? 's' : ''})`,
    '',
    `*Total jobs:* ${stats.total}`,
    `*Succeeded:* ${stats.succeeded} (${successRate}%)`,
    `*Failed:* ${stats.failed}`,
    `*Cancelled/Discarded:* ${stats.cancelled}`,
    '',
    `*Avg duration:* ${formatDuration(stats.avgDurationMs)}`,
    `*Total files changed:* ${stats.totalFilesChanged}`,
  ];

  const outcomes = Object.entries(stats.byOutcome);
  if (outcomes.length > 0) {
    lines.push('', '*Breakdown:*');
    for (const [outcome, count] of outcomes) {
      const label = OUTCOME_LABELS[outcome] || outcome;
      lines.push(`  ${label}: ${count}`);
    }
  }

  return lines.join('\n');
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(tokens);
}

export function formatCostMessage(summary: CostSummary, days: number): string {
  if (summary.totalJobs === 0) {
    return `No jobs in the last ${days} day${days !== 1 ? 's' : ''}. Send me an issue to get started!`;
  }

  const lines: string[] = [
    `*Token Usage* (last ${days} day${days !== 1 ? 's' : ''})`,
    '',
    `*Total jobs:* ${summary.totalJobs}`,
    `*Input tokens:* ~${formatTokenCount(summary.totalInputTokens)}`,
    `*Output tokens:* ~${formatTokenCount(summary.totalOutputTokens)}`,
    `*Est. cost:* ~$${summary.totalCostUsd.toFixed(2)}`,
    '',
    '_Estimates based on ~4 chars/token, Sonnet pricing as reference._',
  ];

  if (summary.recentJobs.length > 0) {
    lines.push('', '*Recent jobs:*');
    for (const job of summary.recentJobs) {
      const issue = job.issue_text.slice(0, 50) + (job.issue_text.length > 50 ? '...' : '');
      const date = formatDate(job.completed_at);
      lines.push(`  $${job.estimated_cost_usd.toFixed(2)} | ${date}`);
      lines.push(`  _${issue}_`);
    }
  }

  return lines.join('\n');
}
