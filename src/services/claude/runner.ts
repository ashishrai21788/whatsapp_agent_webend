// ARCH DECISION: Claude Code runs directly on host via CLI (personal-use mode).
// No Docker sandbox needed — single trusted user, own repos only.
// Uses Claude subscription auth (OAuth via ~/.claude from `claude login`).

import { spawn } from 'child_process';
import { config } from '../../config';
import { Logger } from '../../utils/logger';
import { buildClaudeEnv } from './env';
import { trackTokens, TokenStep } from '../cost/tokenEstimator';

export interface ClaudeRunResult {
  success: boolean;
  filesChanged: string[];
  summary: string;
  testsRun: boolean;
  testsPassed: boolean;
  error?: string;
}

const CLAUDE_PROMPT_TEMPLATE = `You are an expert software engineer working on a real production codebase.

USER REQUEST:
{issueText}

INSTRUCTIONS:
1. Explore the repository structure to understand the codebase
2. Understand the request — it could be a bug fix, feature, refactor, question, or any code task
3. If the request involves code changes, make them carefully and minimally
4. If the request is a question (e.g., "show project structure"), gather the info and report it
5. Run existing tests if you made code changes
6. Do NOT add debug statements or change unrelated code

Respond ONLY in valid JSON — no markdown, no explanation outside the JSON:
{
  "success": true,
  "filesChanged": ["relative/path/to/file.ts"],
  "summary": "Clear explanation of what you did and why",
  "testsRun": true,
  "testsPassed": true
}

If unable to complete the task:
{
  "success": false,
  "filesChanged": [],
  "summary": "",
  "testsRun": false,
  "testsPassed": false,
  "error": "Specific reason: what you tried, what blocked you"
}`;

// Max stdout we'll accumulate (10MB)
const MAX_OUTPUT_SIZE = 10 * 1024 * 1024;

export async function runClaudeCode(
  repoPath: string,
  issueText: string,
  jobId: string,
  log: Logger
): Promise<ClaudeRunResult> {
  // If issueText already contains structured instructions (from project intelligence),
  // use it directly. Otherwise, wrap in the default template.
  const isContextualPrompt = issueText.includes('PROJECT INTELLIGENCE REPORT')
    || issueText.includes('FIXING INSTRUCTIONS');
  const prompt = isContextualPrompt
    ? issueText
    : CLAUDE_PROMPT_TEMPLATE.replace('{issueText}', issueText);

  log.info({ jobId, repoPath }, 'Starting Claude Code (direct host execution)');

  return new Promise<ClaudeRunResult>((resolve) => {
    const timeoutMs = config.jobTimeoutMs;

    const env = buildClaudeEnv();

    // Claude CLI v2.x flags:
    //   --print              = non-interactive mode (print response and exit)
    //   --output-format json = wrap response in JSON envelope with "result" field
    //   --permission-mode bypassPermissions = auto-approve all tool use
    //   prompt               = positional argument (the user prompt)
    const args = [
      '--print',
      '--output-format', 'json',
      '--permission-mode', 'bypassPermissions',
      '--max-turns', String(config.claudeMaxTurns),
      prompt,
    ];

    // Resolve claude binary: CLAUDE_BIN env var, or search PATH
    const claudeBin = config.claudeBin;

    log.info({ jobId, claudeBin }, 'Spawning Claude CLI');

    const child = spawn(claudeBin, args, {
      cwd: repoPath,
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
      // Force kill after 10s if SIGTERM didn't work
      setTimeout(() => child.kill('SIGKILL'), 10000);
    }, timeoutMs);

    child.stdout.on('data', (data: Buffer) => {
      stdoutSize += data.length;
      if (stdoutSize <= MAX_OUTPUT_SIZE) {
        stdout += data.toString();
      }
    });

    child.stderr.on('data', (data: Buffer) => {
      // Only keep last 2KB of stderr
      stderr += data.toString();
      if (stderr.length > 2048) {
        stderr = stderr.slice(-2048);
      }
    });

    // Close stdin immediately — prompt is passed as argument
    child.stdin.end();

    child.on('error', (err) => {
      clearTimeout(timer);
      log.error({ err, jobId }, 'Failed to spawn Claude Code process');
      resolve({
        success: false,
        filesChanged: [],
        summary: '',
        testsRun: false,
        testsPassed: false,
        error: `Claude CLI not found at "${claudeBin}". Install: npm install -g @anthropic-ai/claude-code`,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);

      if (timedOut) {
        log.warn({ jobId }, 'Claude Code timed out');
        resolve({
          success: false,
          filesChanged: [],
          summary: '',
          testsRun: false,
          testsPassed: false,
          error: `Timed out after ${timeoutMs / 1000}s`,
        });
        return;
      }

      if (code !== 0) {
        const errDetail = stderr.slice(0, 500) || stdout.slice(0, 500) || 'Unknown error';
        log.error({ exitCode: code, stderr: stderr.slice(0, 300), stdout: stdout.slice(0, 300), jobId }, 'Claude Code failed');
        resolve({
          success: false,
          filesChanged: [],
          summary: '',
          testsRun: false,
          testsPassed: false,
          error: `Claude error (exit ${code}): ${errDetail}`,
        });
        return;
      }

      try {
        const result = parseClaudeOutput(stdout, log, jobId);
        // Track token usage — determine step from jobId prefix
        const step: TokenStep = jobId.startsWith('heal-') ? 'healer' : 'fixer';
        trackTokens(jobId.replace(/^heal-/, '').replace(/-\d+$/, ''), step, prompt, stdout);
        resolve(result);
      } catch (parseErr) {
        log.error({ err: parseErr, stdout: stdout.slice(0, 1000), jobId }, 'Failed to parse Claude output');
        resolve({
          success: false,
          filesChanged: [],
          summary: '',
          testsRun: false,
          testsPassed: false,
          error: 'Unexpected response format from Claude',
        });
      }
    });
  });
}

/**
 * Run Claude as a read-only query (no JSON parsing — returns raw text answer).
 * Used for "query" intent: user asks a question, Claude answers in plain text.
 */
export async function runClaudeQuery(
  repoPath: string,
  prompt: string,
  jobId: string,
  log: Logger
): Promise<string> {
  log.info({ jobId, repoPath }, 'Starting Claude Code query');

  return new Promise<string>((resolve, reject) => {
    const timeoutMs = config.jobTimeoutMs;

    const env = buildClaudeEnv();

    const args = [
      '--print',
      '--output-format', 'json',
      '--permission-mode', 'bypassPermissions',
      '--max-turns', String(config.claudeMaxTurns),
      prompt,
    ];

    const claudeBin = config.claudeBin;
    const child = spawn(claudeBin, args, {
      cwd: repoPath,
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
      if (stdoutSize <= MAX_OUTPUT_SIZE) stdout += data.toString();
    });
    child.stderr.on('data', (data: Buffer) => {
      stderr += data.toString();
      if (stderr.length > 2048) stderr = stderr.slice(-2048);
    });
    child.stdin.end();

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Claude CLI not found: ${err.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) { reject(new Error(`Timed out after ${timeoutMs / 1000}s`)); return; }
      if (code !== 0) { reject(new Error(`Claude error (exit ${code}): ${stderr.slice(0, 300) || stdout.slice(0, 300) || 'Unknown error'}`)); return; }

      // Extract raw text from JSON envelope
      const trimmed = stdout.trim();
      let result = trimmed;
      try {
        const envelope = JSON.parse(trimmed);
        result = String(envelope.result || trimmed);
      } catch {
        // Not JSON envelope — use raw
      }

      // Track token usage for query step
      trackTokens(jobId, 'query', prompt, result);
      resolve(result);
    });
  });
}

function parseClaudeOutput(stdout: string, log: Logger, jobId: string): ClaudeRunResult {
  const trimmed = stdout.trim();

  // Claude --print --output-format json wraps the response in a JSON envelope:
  // { "type": "result", "result": "<claude's text response>", ... }
  // The "result" field contains Claude's actual text, which should be our JSON.
  let responseText = trimmed;

  try {
    const envelope = JSON.parse(trimmed);
    if (envelope.result) {
      responseText = envelope.result;
    }
    // If envelope itself has our fields, use it directly
    if (typeof envelope.success === 'boolean') {
      return extractResult(envelope);
    }
  } catch {
    // Not a JSON envelope — treat entire output as the response text
  }

  // Try to parse our custom JSON from the response text
  // Handle cases where Claude wraps JSON in markdown code blocks
  const cleaned = responseText
    .replace(/```json\s*/g, '')
    .replace(/```\s*/g, '')
    .trim();

  try {
    const parsed = JSON.parse(cleaned);
    return extractResult(parsed);
  } catch {
    // Try regex extraction as last resort
  }

  // Regex fallback: find JSON object containing "success" field
  const jsonMatches = responseText.match(/\{[^{}]*"success"\s*:\s*(true|false)[^{}]*\}/g);
  if (jsonMatches && jsonMatches.length > 0) {
    const lastJson = jsonMatches[jsonMatches.length - 1];
    const parsed = JSON.parse(lastJson);
    return extractResult(parsed);
  }

  log.warn({ jobId, outputLength: trimmed.length, preview: trimmed.slice(0, 300) }, 'No parseable JSON in Claude output');

  // Claude returned text but no valid JSON — this means Claude couldn't
  // follow the JSON format instruction. Report as failure with the text as context.
  if (responseText.length > 0) {
    return {
      success: false,
      filesChanged: [],
      summary: '',
      testsRun: false,
      testsPassed: false,
      error: `Claude did not return valid JSON. Response: ${responseText.slice(0, 500)}`,
    };
  }

  throw new Error('No output from Claude');
}

// ── Retry wrapper ──

const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 5000;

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

export async function runClaudeCodeWithRetry(
  repoPath: string,
  issueText: string,
  jobId: string,
  log: Logger,
  onRetry?: (attempt: number, error: string) => void,
): Promise<ClaudeRunResult> {
  let lastResult: ClaudeRunResult | null = null;

  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    const result = await runClaudeCode(repoPath, issueText, jobId, log);

    if (result.success) return result;

    lastResult = result;

    if (attempt > MAX_RETRIES || !isRetryable(result.error || '')) {
      return result;
    }

    log.warn({ jobId, attempt, error: result.error }, 'Claude CLI failed, retrying');
    if (onRetry) onRetry(attempt, result.error || 'Unknown error');

    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * attempt));
  }

  return lastResult!;
}

function extractResult(parsed: any): ClaudeRunResult {
  return {
    success: Boolean(parsed.success),
    filesChanged: Array.isArray(parsed.filesChanged) ? parsed.filesChanged : [],
    summary: String(parsed.summary || ''),
    testsRun: Boolean(parsed.testsRun),
    testsPassed: Boolean(parsed.testsPassed),
    error: parsed.error ? String(parsed.error) : undefined,
  };
}
