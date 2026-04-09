// Token estimation and per-job accumulation.
// Estimates ~4 chars per token (standard approximation for English + code).
// Cost based on Claude Sonnet API pricing as reference, even for subscription users.

import { logger } from '../../utils/logger';

const CHARS_PER_TOKEN = 4;

// Claude Sonnet 4 pricing (USD per million tokens) — used as reference
const INPUT_PRICE_PER_M = 3.0;
const OUTPUT_PRICE_PER_M = 15.0;

export interface TokenEstimate {
  inputTokens: number;
  outputTokens: number;
}

export interface JobTokenUsage {
  triage: TokenEstimate;
  intelligence: TokenEstimate;
  deepAnalysis: TokenEstimate;
  fixer: TokenEstimate;
  reviewer: TokenEstimate;
  healer: TokenEstimate;
  query: TokenEstimate;
}

function emptyUsage(): JobTokenUsage {
  const zero = (): TokenEstimate => ({ inputTokens: 0, outputTokens: 0 });
  return {
    triage: zero(),
    intelligence: zero(),
    deepAnalysis: zero(),
    fixer: zero(),
    reviewer: zero(),
    healer: zero(),
    query: zero(),
  };
}

// In-memory accumulator keyed by jobId
const accumulator = new Map<string, JobTokenUsage>();

export type TokenStep = keyof JobTokenUsage;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function trackTokens(
  jobId: string,
  step: TokenStep,
  inputText: string,
  outputText: string,
): void {
  try {
    if (!accumulator.has(jobId)) {
      accumulator.set(jobId, emptyUsage());
    }
    const usage = accumulator.get(jobId)!;
    usage[step].inputTokens += estimateTokens(inputText);
    usage[step].outputTokens += estimateTokens(outputText);
  } catch (err) {
    logger.error({ err, jobId, step }, 'Failed to track tokens');
  }
}

export function getJobTokenUsage(jobId: string): JobTokenUsage | undefined {
  return accumulator.get(jobId);
}

export function clearJobTokenUsage(jobId: string): void {
  accumulator.delete(jobId);
}

export function getTotalTokens(usage: JobTokenUsage): TokenEstimate {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const step of Object.values(usage)) {
    inputTokens += step.inputTokens;
    outputTokens += step.outputTokens;
  }
  return { inputTokens, outputTokens };
}

export function estimateCostUsd(inputTokens: number, outputTokens: number): number {
  const inputCost = (inputTokens / 1_000_000) * INPUT_PRICE_PER_M;
  const outputCost = (outputTokens / 1_000_000) * OUTPUT_PRICE_PER_M;
  return Math.round((inputCost + outputCost) * 100) / 100; // round to cents
}
