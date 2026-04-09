# WhatsApp Claude Agent

A WhatsApp AI Agent Bot that receives bug reports via WhatsApp, analyzes and fixes them autonomously using Claude Code in a Docker sandbox, and creates GitHub Pull Requests.

## How It Works

1. User sends a bug report or feature request via WhatsApp
2. Bot clones the target repo and creates a fresh branch
3. Claude Code (running in Docker, headless) analyzes and fixes the issue
4. Bot builds the project and sends a preview link to the user
5. User replies **YES** to push or **NO** to discard
6. On YES: commits, pushes, creates a GitHub PR, sends interactive card
7. User taps **Accept & Merge** or **Ignore & Close**
8. Bot merges or closes the PR accordingly

## Prerequisites

- Node.js 18+
- Docker
- Redis
- WhatsApp Business API access
- GitHub Personal Access Token
- Anthropic API Key

## GitHub Token Scopes

Create a fine-grained personal access token with these minimum permissions:

| Permission | Access Level |
|---|---|
| Contents | Read and write |
| Pull requests | Read and write |
| Metadata | Read-only |

## Setup

```bash
# Clone and install
git clone <repo-url> && cd whatsapp-claude-agent
npm install

# Configure environment
cp .env.example .env
# Edit .env with your credentials

# Build the Claude Code sandbox Docker image
docker build -f docker/sandbox/Dockerfile -t claude-sandbox:latest .

# Start Redis
docker-compose up redis -d

# Run tests
npm run test:claude    # Verify Docker sandbox
npm run test:git       # Verify Git operations
npm run test:whatsapp  # Verify WhatsApp API

# Start the worker (processes jobs)
npm run worker &

# Start the API server
npm run dev &

# Simulate a webhook message
npm run simulate
```

## Production Deployment

### Docker Compose
```bash
docker-compose up -d
```

### Railway
```bash
npm install -g @railway/cli
railway login && railway init && railway up
```

### DigitalOcean / VPS
```bash
docker-compose up redis -d
npm install -g pm2
pm2 start "npm run start" --name api
pm2 start "npm run start:worker" --name worker
pm2 save && pm2 startup
```

## Architecture

```
WhatsApp → POST /webhook → BullMQ Queue → Worker
                                            ├── Clone repo
                                            ├── Create branch
                                            ├── Run Claude Code (Docker)
                                            ├── Build project
                                            └── Send preview → User confirms
                                                                ├── YES → Push → PR → Merge/Close
                                                                └── NO → Cleanup
```

## Environment Variables

See `.env.example` for all required configuration.

## Security

- HMAC-SHA256 webhook signature verification
- Phone number whitelist
- Rate limiting (configurable per-hour limit)
- Claude Code runs in Docker with `--network none --memory 1g --cpus 1`
- Non-root user in all containers
- No secrets in code — all via environment variables
# whatsapp_agent_webend
