export type JobSource = 'whatsapp' | 'sentry' | 'github_issue';
export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type Intent = 'query' | 'fix';

export interface AgentJobData {
  jobId: string;
  phone: string;
  issueText: string;
  source?: JobSource;
  priority?: number;       // 1-100, higher = more urgent
  severity?: Severity;
  intent?: Intent;         // 'query' = info request, 'fix' = code change needed
  githubIssueNumber?: number;
  continueFrom?: 'fix';    // Set when resuming after understanding confirmation gate
}

export const QUEUE_NAME = 'agent-jobs';
