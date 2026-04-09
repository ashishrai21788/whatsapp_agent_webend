export type JobOutcome =
  | 'merged'
  | 'auto_merged'
  | 'query_answered'
  | 'closed'
  | 'discarded'
  | 'cancelled'
  | 'failed';

export interface JobHistoryRecord {
  id?: number;
  job_id: string;
  phone: string;
  issue_text: string;
  source: string;
  intent: string;
  severity: string | null;
  outcome: JobOutcome;
  duration_ms: number;
  files_changed: number;
  file_list: string | null;    // JSON array
  pr_url: string | null;
  pr_number: number | null;
  branch_name: string | null;
  summary: string | null;
  review_approved: number | null;  // 0/1/null
  heal_attempts: number;
  error_message: string | null;
  created_at: string;
  completed_at?: string;
  token_input?: number;
  token_output?: number;
  estimated_cost_usd?: number;
}

export interface StatsResult {
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  avgDurationMs: number;
  byOutcome: Record<string, number>;
  totalFilesChanged: number;
}
