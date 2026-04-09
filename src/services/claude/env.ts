// Build a safe environment for Claude CLI child processes.
// Strategy: inherit full process env but EXCLUDE secrets and Claude Code session vars.
// This preserves macOS Keychain access needed for subscription auth while blocking
// secrets like GITHUB_TOKEN, WHATSAPP_TOKEN, etc.
//
// IMPORTANT: Do NOT set CLAUDE_CONFIG_DIR — it changes the Keychain service name
// (appends a hash), causing credential lookup to fail against the default entry.

import { config } from '../../config';

// Env vars that must NEVER be passed to Claude CLI
const BLOCKED_VARS = new Set([
  // Claude Code session vars (prevent "nested session" detection)
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_ENABLE_TELEMETRY',
  // Project secrets — Claude doesn't need these
  'GITHUB_TOKEN',
  'WHATSAPP_TOKEN',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_VERIFY_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'REDIS_URL',
  'SENTRY_WEBHOOK_SECRET',
  'ADMIN_PHONE',
  'ALLOWED_PHONE_NUMBERS',
  // CLAUDE_CONFIG_DIR changes Keychain service name — must not leak from dotenv
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_AUTH_DIR',
]);

export function buildClaudeEnv(): Record<string, string> {
  const env: Record<string, string> = {};

  for (const [key, value] of Object.entries(process.env)) { // hook-exempt: building safe child env
    if (value !== undefined && !BLOCKED_VARS.has(key)) {
      env[key] = value;
    }
  }

  // API key takes precedence over subscription auth if explicitly configured.
  // Otherwise remove any empty ANTHROPIC_API_KEY from dotenv to avoid
  // the CLI trying API key auth with an empty string.
  if (config.anthropicApiKey) {
    env.ANTHROPIC_API_KEY = config.anthropicApiKey;
  } else {
    delete env.ANTHROPIC_API_KEY;
  }

  return env;
}
