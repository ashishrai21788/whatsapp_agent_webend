// ARCH DECISION: Single source of truth for all env vars. No other file reads process.env directly.

interface Config {
  // WhatsApp
  whatsappToken: string;
  whatsappPhoneNumberId: string;
  whatsappVerifyToken: string;
  whatsappAppSecret: string;
  allowedPhoneNumbers: string[];

  // GitHub
  githubToken: string;
  githubOwner: string;
  githubRepo: string;
  githubDefaultBranch: string;

  // Claude Auth — either API key OR subscription (OAuth via ~/.claude)
  anthropicApiKey: string;  // Empty string = use subscription auth
  claudeAuthDir: string;    // Path to ~/.claude dir with OAuth tokens
  claudeBin: string;        // Path to claude CLI binary

  // Redis
  redisUrl: string;

  // Build & Preview
  buildCommand: string;
  previewBaseUrl: string;

  // Limits
  jobTimeoutMs: number;
  claudeMaxTurns: number;
  maxJobsPerHour: number;
  rateLimitWindowMs: number;

  // Server
  port: number;
  nodeEnv: string;
  logLevel: string;

  // Sentry
  sentryWebhookSecret: string;
  sentryAutoFixThreshold: number;
  adminPhone: string;

  // SQLite
  sqliteDbPath: string;

  // Derived
  jobsDir: string;
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function optionalEnv(key: string, fallback: string): string {
  return process.env[key] || fallback;
}

function resolvePath(p: string): string {
  if (p.startsWith('~/')) {
    return `${process.env.HOME || '/root'}${p.slice(1)}`;
  }
  return p;
}

function loadConfig(): Config {
  return {
    whatsappToken: requireEnv('WHATSAPP_TOKEN'),
    whatsappPhoneNumberId: requireEnv('WHATSAPP_PHONE_NUMBER_ID'),
    whatsappVerifyToken: requireEnv('WHATSAPP_VERIFY_TOKEN'),
    whatsappAppSecret: requireEnv('WHATSAPP_APP_SECRET'),
    allowedPhoneNumbers: requireEnv('ALLOWED_PHONE_NUMBERS')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean),

    githubToken: requireEnv('GITHUB_TOKEN'),
    githubOwner: requireEnv('GITHUB_OWNER'),
    githubRepo: requireEnv('GITHUB_REPO'),
    githubDefaultBranch: optionalEnv('GITHUB_DEFAULT_BRANCH', 'main'),

    // ARCH DECISION: Support both API key and Claude subscription auth.
    // If ANTHROPIC_API_KEY is set, use it. Otherwise, mount CLAUDE_AUTH_DIR for subscription OAuth.
    anthropicApiKey: optionalEnv('ANTHROPIC_API_KEY', ''),
    claudeAuthDir: resolvePath(optionalEnv('CLAUDE_AUTH_DIR', `${process.env.HOME || '/root'}/.claude`)),
    claudeBin: resolvePath(optionalEnv('CLAUDE_BIN', 'claude')),

    redisUrl: optionalEnv('REDIS_URL', 'redis://localhost:6379'),

    buildCommand: optionalEnv('BUILD_COMMAND', 'npm run build'),
    previewBaseUrl: optionalEnv('PREVIEW_BASE_URL', 'http://localhost:3000'),

    jobTimeoutMs: parseInt(optionalEnv('JOB_TIMEOUT_MS', '600000'), 10),
    claudeMaxTurns: parseInt(optionalEnv('CLAUDE_MAX_TURNS', '25'), 10),
    maxJobsPerHour: parseInt(optionalEnv('MAX_JOBS_PER_HOUR', '5'), 10),
    rateLimitWindowMs: parseInt(optionalEnv('RATE_LIMIT_WINDOW_MS', '3600000'), 10),

    port: parseInt(optionalEnv('PORT', '3000'), 10),
    nodeEnv: optionalEnv('NODE_ENV', 'development'),
    logLevel: optionalEnv('LOG_LEVEL', 'info'),

    sentryWebhookSecret: optionalEnv('SENTRY_WEBHOOK_SECRET', ''),
    sentryAutoFixThreshold: parseInt(optionalEnv('SENTRY_AUTO_FIX_THRESHOLD', '10'), 10),
    adminPhone: optionalEnv('ADMIN_PHONE', ''),

    sqliteDbPath: optionalEnv('SQLITE_DB_PATH', '/tmp/claude-agent-history.db'),

    jobsDir: '/tmp/claude-jobs',
  };
}

export const config = loadConfig();
