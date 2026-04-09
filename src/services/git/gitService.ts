// ARCH DECISION: simple-git for local operations, axios for GitHub API.
// Shallow clone (depth=1) for speed. Token-auth HTTPS URL for private repos.

import simpleGit, { SimpleGit } from 'simple-git';
import axios from 'axios';
import path from 'path';
import fs from 'fs';
import { config } from '../../config';
import { Logger } from '../../utils/logger';

const CLONE_TIMEOUT_MS = 2 * 60 * 1000; // 2 minutes
const GITHUB_API_TIMEOUT_MS = 10_000;

function repoUrl(): string {
  return `https://${config.githubToken}@github.com/${config.githubOwner}/${config.githubRepo}.git`;
}

function githubApi() {
  return axios.create({
    baseURL: `https://api.github.com/repos/${config.githubOwner}/${config.githubRepo}`,
    timeout: GITHUB_API_TIMEOUT_MS,
    headers: {
      Authorization: `Bearer ${config.githubToken}`,
      Accept: 'application/vnd.github.v3+json',
    },
  });
}

// SKILL-01: clone_repo
export async function cloneRepo(jobId: string, log: Logger): Promise<string> {
  const repoPath = path.join(config.jobsDir, jobId);

  if (!fs.existsSync(config.jobsDir)) {
    fs.mkdirSync(config.jobsDir, { recursive: true });
  }

  log.info({ jobId, repoPath }, 'Cloning repository');

  const git = simpleGit({ timeout: { block: CLONE_TIMEOUT_MS } });

  try {
    await git.clone(repoUrl(), repoPath, ['--depth', '1', '--single-branch']);
    log.info({ jobId }, 'Clone completed');
    return repoPath;
  } catch (err: any) {
    log.error({ err, jobId }, 'Clone failed');
    throw new Error(`Clone failed: ${err.message?.slice(0, 300)}`);
  }
}

// SKILL-02: create_branch
export async function createBranch(repoPath: string, jobId: string, log: Logger): Promise<string> {
  const branchName = `fix/agent-${jobId}`;
  const git: SimpleGit = simpleGit(repoPath);

  try {
    // Unshallow so we can push
    await git.fetch(['--unshallow']).catch(() => {
      // Already unshallowed or not shallow, ignore
    });
    await git.checkoutLocalBranch(branchName);
    log.info({ jobId, branchName }, 'Branch created');
    return branchName;
  } catch (err: any) {
    log.error({ err, jobId }, 'Branch creation failed');
    throw new Error(`Branch creation failed: ${err.message?.slice(0, 300)}`);
  }
}

// Get staged + unstaged diff for review
export async function getGitDiff(repoPath: string, log: Logger): Promise<string> {
  const git: SimpleGit = simpleGit(repoPath);
  try {
    // Show all changes (staged + unstaged) vs HEAD
    const diff = await git.diff(['HEAD']);
    return diff || '';
  } catch (err: any) {
    log.warn({ err: err.message }, 'Failed to get git diff');
    return '';
  }
}

// SKILL-06: commit_and_push
// `knownChangedFiles` = files Claude reported changing. Used to filter untracked files so
// build artifacts, node_modules, etc. don't leak into the commit.
export async function commitAndPush(
  repoPath: string,
  branchName: string,
  summary: string,
  log: Logger,
  knownChangedFiles: string[] = [],
): Promise<void> {
  const git: SimpleGit = simpleGit(repoPath);

  try {
    await git.addConfig('user.email', 'whatsapp-agent@bot.local');
    await git.addConfig('user.name', 'WhatsApp Agent');

    const status = await git.status();

    // Tracked files that were modified/deleted/renamed — always safe to stage
    const trackedChanges = [
      ...status.modified,
      ...status.deleted,
      ...status.renamed.map(r => r.to),
    ];

    // Untracked (not_added) and freshly created files — only stage if Claude reported them.
    // This prevents build artifacts (dist/, build/), node_modules, .env, etc. from leaking in.
    const untrackedFiles = [...status.not_added, ...status.created];
    const allowedSet = new Set(knownChangedFiles.map(f => f.replace(/^\/+/, '')));
    const filteredNew = untrackedFiles.filter(f => allowedSet.has(f));

    const allCandidates = [...trackedChanges, ...filteredNew];

    // Filter out files that don't exist on disk (e.g. build artifacts created then cleaned up)
    // and files matched by .gitignore. Deletions (status.deleted) are tracked separately.
    const deletions = new Set(status.deleted);
    const filesToStage = allCandidates.filter(f => {
      if (deletions.has(f)) return true; // deletions won't exist on disk — that's expected
      return fs.existsSync(path.join(repoPath, f));
    });

    const skippedMissing = allCandidates.length - filesToStage.length;
    if (skippedMissing > 0) {
      log.warn({ branchName, skippedMissing }, 'Skipped non-existent files from commit');
    }

    if (filesToStage.length === 0) {
      throw new Error('No files changed — nothing to commit');
    }

    log.info({
      branchName,
      trackedChanges: trackedChanges.length,
      newFilesStaged: filteredNew.length,
      newFilesSkipped: untrackedFiles.length - filteredNew.length,
      skippedMissing,
    }, 'Staging files for commit');

    await git.add(filesToStage);
    await git.commit(`fix: ${summary.slice(0, 72)}`);
    await git.push(['--set-upstream', 'origin', branchName]);
    log.info({ branchName, filesStaged: filesToStage.length }, 'Commit and push completed');
  } catch (err: any) {
    log.error({ err, branchName }, 'Commit/push failed');
    throw new Error(`Push failed: ${err.message?.slice(0, 300)}`);
  }
}

// SKILL-07: create_pull_request
export async function createPullRequest(
  branchName: string,
  issueText: string,
  summary: string,
  filesChanged: string[],
  log: Logger
): Promise<{ url: string; number: number }> {
  const filesList = filesChanged.slice(0, 10).map((f) => `- \`${f}\``).join('\n');

  try {
    const response = await githubApi().post('/pulls', {
      title: `fix: ${issueText.slice(0, 60)}`,
      head: branchName,
      base: config.githubDefaultBranch,
      body: [
        '## Auto-generated by WhatsApp Agent',
        '',
        '### Issue',
        issueText.slice(0, 500),
        '',
        '### Summary',
        summary.slice(0, 500),
        '',
        '### Files Changed',
        filesList,
      ].join('\n'),
    });

    log.info({ prNumber: response.data.number, prUrl: response.data.html_url }, 'PR created');
    return {
      url: response.data.html_url,
      number: response.data.number,
    };
  } catch (err: any) {
    // Handle 422 — PR already exists
    if (err.response?.status === 422) {
      log.warn({ branchName }, 'PR may already exist, attempting to find it');
      try {
        const existing = await githubApi().get('/pulls', {
          params: { head: `${config.githubOwner}:${branchName}`, state: 'open' },
        });
        if (existing.data.length > 0) {
          return {
            url: existing.data[0].html_url,
            number: existing.data[0].number,
          };
        }
      } catch {
        // Fall through to throw original error
      }
    }
    log.error({ err: err.message, branchName }, 'PR creation failed');
    throw new Error(`PR creation failed: ${err.message?.slice(0, 300)}`);
  }
}

// SKILL-09: merge_pr
export async function mergePullRequest(prNumber: number, log: Logger): Promise<void> {
  try {
    await githubApi().put(`/pulls/${prNumber}/merge`, {
      merge_method: 'squash',
    });
    log.info({ prNumber }, 'PR merged');
  } catch (err: any) {
    log.error({ err: err.message, prNumber }, 'PR merge failed');
    throw new Error(`Merge failed: ${err.message?.slice(0, 300)}`);
  }
}

// SKILL-10: close_pr_and_delete_branch
export async function closePullRequest(prNumber: number, log: Logger): Promise<void> {
  try {
    await githubApi().patch(`/pulls/${prNumber}`, { state: 'closed' });
    log.info({ prNumber }, 'PR closed');
  } catch (err: any) {
    log.error({ err: err.message, prNumber }, 'Failed to close PR');
  }
}

export async function deleteBranch(branchName: string, log: Logger): Promise<void> {
  try {
    await githubApi().delete(`/git/refs/heads/${branchName}`);
    log.info({ branchName }, 'Branch deleted');
  } catch (err: any) {
    log.error({ err: err.message, branchName }, 'Failed to delete branch');
  }
}
