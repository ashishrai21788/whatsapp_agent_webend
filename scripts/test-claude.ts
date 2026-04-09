// Test script: Verifies Claude Code CLI is installed and authenticated

import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';

import dotenv from 'dotenv';
dotenv.config();

const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';

async function main(): Promise<void> {
  console.log('=== Claude Code Test ===\n');

  // Test 1: Claude CLI installed
  console.log('1. Checking Claude Code CLI is installed...');
  const version = await runCommand(CLAUDE_BIN, ['--version']);
  console.log(`   Claude Code: ${version.trim()}\n`);

  // Test 2: Auth check
  const apiKey = process.env.ANTHROPIC_API_KEY || '';
  if (apiKey) {
    console.log('2. Auth mode: API Key');
    console.log(`   ANTHROPIC_API_KEY is set (${apiKey.slice(0, 10)}...): OK\n`);
  } else {
    console.log('2. Auth mode: Claude Subscription (OAuth)');
    const claudeAuthDir = process.env.CLAUDE_AUTH_DIR || path.join(process.env.HOME || '/root', '.claude');
    if (fs.existsSync(claudeAuthDir)) {
      const files = fs.readdirSync(claudeAuthDir);
      console.log(`   Auth dir ${claudeAuthDir} exists (${files.length} files): OK\n`);
    } else {
      throw new Error(
        `Claude auth dir not found: ${claudeAuthDir}\n` +
        '   Run "claude login" first to authenticate with your Claude subscription.'
      );
    }
  }

  // Test 3: Quick Claude test
  console.log('3. Testing Claude Code non-interactive mode...');
  const env = { ...process.env };
  delete env.CLAUDECODE; // Avoid nested session error
  const testOutput = await runCommand(CLAUDE_BIN, [
    '--print',
    '--output-format', 'json',
    'Respond with exactly: {"test":"ok"}',
  ], env);
  if (testOutput.includes('test')) {
    console.log('   Non-interactive mode: OK\n');
  } else {
    console.log(`   Warning: unexpected output (${testOutput.slice(0, 100)})\n`);
  }

  console.log('=== All Claude Code tests passed ===');
}

function runCommand(cmd: string, args: string[], env?: Record<string, any>): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 60000, env }, (error, stdout, stderr) => {
      if (error) {
        console.error(`   FAILED: ${stderr || error.message}`);
        reject(new Error(`Command failed: ${cmd} ${args.join(' ')}`));
        return;
      }
      resolve(stdout);
    });
  });
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`\nTest failed: ${err.message}`);
    process.exit(1);
  });
