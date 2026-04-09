// Lightweight Claude CLI wrapper for text analysis tasks (review, triage, etc.)
// Unlike runClaudeCode, this returns raw text — no ClaudeRunResult parsing.

import { spawn } from 'child_process';
import { config } from '../../config';
import { Logger } from '../../utils/logger';
import { buildClaudeEnv } from './env';
import { trackTokens, TokenStep } from '../cost/tokenEstimator';

const MAX_OUTPUT_SIZE = 5 * 1024 * 1024; // 5MB
const DEFAULT_TIMEOUT_MS = 120_000; // 2 minutes

const MAX_RETRIES = 2;
const RETRY_DELAYS = [5_000, 10_000]; // 5s, 10s

const RETRYABLE_PATTERNS = [
  /rate limit/i,
  /too many requests/i,
  /overloaded/i,
  /timeout/i,
  /ECONNRESET/i,
  /ETIMEDOUT/i,
  /ENOTFOUND/i,
  /ECONNREFUSED/i,
  /529/,
  /503/,
  /504/,
  /OAuth/i,
  /token.*expired/i,
  /service unavailable/i,
];

function isRetryable(error: string): boolean {
  return RETRYABLE_PATTERNS.some(pattern => pattern.test(error));
}

function callClaudeOnce(
  prompt: string,
  log: Logger,
  options: { cwd?: string; timeoutMs?: number } = {}
): Promise<string> {
  const { cwd = '/tmp', timeoutMs = DEFAULT_TIMEOUT_MS } = options;

  const env = buildClaudeEnv();

  const args = [
    '--print',
    '--output-format', 'json',
    '--permission-mode', 'bypassPermissions',
    '--max-turns', String(config.claudeMaxTurns),
    prompt,
  ];

  return new Promise<string>((resolve, reject) => {
    const child = spawn(config.claudeBin, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let stdoutSize = 0;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 10000);
    }, timeoutMs);

    child.stdout.on('data', (data: Buffer) => {
      stdoutSize += data.length;
      if (stdoutSize <= MAX_OUTPUT_SIZE) {
        stdout += data.toString();
      }
    });

    child.stderr.on('data', (data: Buffer) => {
      stderr += data.toString();
      if (stderr.length > 2048) {
        stderr = stderr.slice(-2048);
      }
    });

    child.stdin.end();

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Claude CLI spawn failed: ${err.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);

      if (timedOut) {
        reject(new Error(`Claude CLI timed out after ${timeoutMs / 1000}s`));
        return;
      }

      if (code !== 0) {
        reject(new Error(`Claude CLI exit ${code}: ${stderr.slice(0, 500) || stdout.slice(0, 500) || 'Unknown error'}`));
        return;
      }

      // Parse JSON envelope if present
      try {
        const envelope = JSON.parse(stdout.trim());
        if (envelope.result) {
          resolve(envelope.result);
          return;
        }
      } catch {
        // Not JSON envelope — return raw output
      }

      resolve(stdout.trim());
    });
  });
}

export async function callClaude(
  prompt: string,
  log: Logger,
  options: { cwd?: string; timeoutMs?: number; jobId?: string; step?: TokenStep } = {}
): Promise<string> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await callClaudeOnce(prompt, log, options);

      // Track token usage if jobId provided
      if (options.jobId && options.step) {
        trackTokens(options.jobId, options.step, prompt, response);
      }

      return response;
    } catch (err: any) {
      lastError = err;

      if (attempt < MAX_RETRIES && isRetryable(err.message)) {
        const delay = RETRY_DELAYS[attempt] || 10_000;
        log.warn({ attempt: attempt + 1, err: err.message, delayMs: delay }, 'callClaude retrying');
        await new Promise(r => setTimeout(r, delay));
        continue;
      }

      break;
    }
  }

  throw lastError || new Error('callClaude failed with unknown error');
}

// Parse JSON from Claude's text response (handles markdown code blocks)
export function parseJsonResponse<T>(text: string): T {
  const cleaned = text
    .replace(/```json\s*/g, '')
    .replace(/```\s*/g, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    // Regex fallback: find first JSON object
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      return JSON.parse(match[0]);
    }
    throw new Error(`No parseable JSON in response: ${text.slice(0, 200)}`);
  }
}
