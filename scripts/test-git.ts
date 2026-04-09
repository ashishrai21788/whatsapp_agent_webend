// Test script: Verifies Git operations (clone, branch, commit) against the configured repo

import fs from 'fs';
import path from 'path';
import simpleGit from 'simple-git';

// Load env manually for test scripts
import dotenv from 'dotenv';
dotenv.config();

const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GITHUB_OWNER = process.env.GITHUB_OWNER || '';
const GITHUB_REPO = process.env.GITHUB_REPO || '';
const TEST_DIR = '/tmp/claude-jobs/test-git';

async function main(): Promise<void> {
  console.log('=== Git Operations Test ===\n');

  if (!GITHUB_TOKEN || !GITHUB_OWNER || !GITHUB_REPO) {
    throw new Error('Missing GITHUB_TOKEN, GITHUB_OWNER, or GITHUB_REPO in .env');
  }

  // Cleanup from previous runs
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });

  // Test 1: Clone
  console.log('1. Cloning repository...');
  const repoUrl = `https://${GITHUB_TOKEN}@github.com/${GITHUB_OWNER}/${GITHUB_REPO}.git`;
  const git = simpleGit({ timeout: { block: 120000 } });
  await git.clone(repoUrl, TEST_DIR, ['--depth', '1']);
  console.log('   Clone: OK\n');

  // Test 2: Create branch
  console.log('2. Creating test branch...');
  const repoGit = simpleGit(TEST_DIR);
  const branchName = 'fix/agent-test-' + Date.now();
  await repoGit.checkoutLocalBranch(branchName);
  const status = await repoGit.status();
  if (status.current !== branchName) {
    throw new Error(`Expected branch ${branchName}, got ${status.current}`);
  }
  console.log(`   Branch ${branchName}: OK\n`);

  // Test 3: Stage and commit
  console.log('3. Testing commit...');
  fs.writeFileSync(path.join(TEST_DIR, '.agent-test'), 'test');
  await repoGit.addConfig('user.email', 'test@bot.local');
  await repoGit.addConfig('user.name', 'Test Bot');
  await repoGit.add('.');
  await repoGit.commit('test: agent git test');
  const logResult = await repoGit.log({ maxCount: 1 });
  if (!logResult.latest?.message.includes('agent git test')) {
    throw new Error('Commit message not found');
  }
  console.log('   Commit: OK\n');

  // Cleanup
  fs.rmSync(TEST_DIR, { recursive: true, force: true });

  console.log('=== All Git tests passed ===');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`\nTest failed: ${err.message}`);
    // Cleanup on failure
    if (fs.existsSync(TEST_DIR)) {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    }
    process.exit(1);
  });
