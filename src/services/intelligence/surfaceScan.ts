// Phase 1: Surface Scan — fast filesystem + git scan before any Claude calls.
// Gathers: file counts, line counts, extensions, config files, README, git history, size category.

import fs from 'fs';
import path from 'path';
import simpleGit from 'simple-git';
import { Logger } from '../../utils/logger';

export interface SurfaceScanResult {
  rootFiles: string[];
  rootDirs: string[];
  totalFiles: number;
  totalLines: number;
  filesByExtension: Record<string, number>;
  configFiles: string[];
  hasReadme: boolean;
  readmeContent: string;
  hasChangelog: boolean;
  hasContributing: boolean;
  hasDocs: boolean;
  docsDirectory: string;
  gitInfo: {
    totalCommits: number;
    lastCommitMessage: string;
    lastCommitDate: string;
    totalContributors: number;
    mainBranch: string;
    openBranches: string[];
    lastCommitAuthor: string;
  };
  sizeCategory: 'tiny' | 'small' | 'medium' | 'large' | 'enterprise';
}

// Directories to always skip when scanning
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.gradle', '.idea',
  '__pycache__', '.next', '.nuxt', 'vendor', 'target', '.dart_tool',
  'Pods', '.expo', 'coverage', '.cache', '.turbo',
]);

// Skip lock files and binaries in line counting
const SKIP_EXTENSIONS = new Set([
  '.lock', '.lockb', '.png', '.jpg', '.jpeg', '.gif', '.ico', '.svg',
  '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.zip', '.tar',
  '.gz', '.pdf', '.exe', '.dll', '.so', '.dylib', '.class', '.jar',
]);

function walkDir(dir: string, allFiles: string[], baseDir: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.isDirectory()) continue;
    if (SKIP_DIRS.has(entry.name) && entry.isDirectory()) continue;

    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(fullPath, allFiles, baseDir);
    } else if (entry.isFile()) {
      allFiles.push(path.relative(baseDir, fullPath));
    }
  }
}

export async function surfaceScan(repoPath: string, log: Logger): Promise<SurfaceScanResult> {
  const scanStart = Date.now();

  // ── Collect all files ──
  const allFiles: string[] = [];
  walkDir(repoPath, allFiles, repoPath);

  // ── Count lines + extensions ──
  let totalLines = 0;
  const filesByExtension: Record<string, number> = {};

  for (const file of allFiles) {
    const ext = path.extname(file).toLowerCase() || '(no ext)';
    filesByExtension[ext] = (filesByExtension[ext] || 0) + 1;

    if (SKIP_EXTENSIONS.has(ext)) continue;

    try {
      const content = fs.readFileSync(path.join(repoPath, file), 'utf8');
      totalLines += content.split('\n').length;
    } catch {
      // Binary or unreadable file — skip
    }
  }

  // ── Config files ──
  const configFiles = allFiles.filter(f => {
    const name = path.basename(f).toLowerCase();
    return name.includes('config') || name.includes('.rc') ||
      name.endsWith('.json') || name.endsWith('.yml') || name.endsWith('.yaml') ||
      name.endsWith('.toml') || name.endsWith('.env') || name.endsWith('.env.example');
  }).slice(0, 50); // Cap at 50

  // ── Root directory contents ──
  const rootEntries = fs.readdirSync(repoPath, { withFileTypes: true });
  const rootFiles = rootEntries.filter(e => e.isFile()).map(e => e.name);
  const rootDirs = rootEntries
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => e.name);

  // ── README ──
  const readmePath = ['README.md', 'readme.md', 'README.txt', 'README', 'Readme.md']
    .find(f => fs.existsSync(path.join(repoPath, f)));
  let readmeContent = '';
  if (readmePath) {
    try {
      readmeContent = fs.readFileSync(path.join(repoPath, readmePath), 'utf8').slice(0, 3000);
    } catch {}
  }

  // ── Git info ──
  let gitInfo: SurfaceScanResult['gitInfo'] = {
    totalCommits: 0,
    lastCommitMessage: '',
    lastCommitDate: '',
    totalContributors: 0,
    mainBranch: 'main',
    openBranches: [],
    lastCommitAuthor: '',
  };

  try {
    const git = simpleGit(repoPath);
    const gitLog = await git.log(['--oneline', '-100']);

    let contributors = 1;
    try {
      const shortlog = await git.raw(['shortlog', '-sn', '--no-merges', 'HEAD']);
      contributors = shortlog.trim().split('\n').filter(Boolean).length;
    } catch {}

    let branches: string[] = [];
    try {
      const branchResult = await git.branch(['-r']);
      branches = branchResult.all.slice(0, 10);
    } catch {}

    let mainBranch = 'main';
    try {
      mainBranch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim();
    } catch {}

    gitInfo = {
      totalCommits: gitLog.total,
      lastCommitMessage: gitLog.latest?.message || '',
      lastCommitDate: gitLog.latest?.date || '',
      totalContributors: contributors,
      mainBranch,
      openBranches: branches,
      lastCommitAuthor: gitLog.latest?.author_name || '',
    };
  } catch (err: any) {
    log.warn({ err: err.message }, 'Git info scan failed');
  }

  // ── Size category ──
  const sizeCategory: SurfaceScanResult['sizeCategory'] =
    totalLines < 500    ? 'tiny' :
    totalLines < 5000   ? 'small' :
    totalLines < 50000  ? 'medium' :
    totalLines < 200000 ? 'large' : 'enterprise';

  const scanTime = Date.now() - scanStart;
  log.info({ totalFiles: allFiles.length, totalLines, sizeCategory, scanTime }, 'Surface scan complete');

  return {
    rootFiles,
    rootDirs,
    totalFiles: allFiles.length,
    totalLines,
    filesByExtension,
    configFiles,
    hasReadme: !!readmePath,
    readmeContent,
    hasChangelog: fs.existsSync(path.join(repoPath, 'CHANGELOG.md')),
    hasContributing: fs.existsSync(path.join(repoPath, 'CONTRIBUTING.md')),
    hasDocs: fs.existsSync(path.join(repoPath, 'docs')),
    docsDirectory: fs.existsSync(path.join(repoPath, 'docs')) ? 'docs' : '',
    gitInfo,
    sizeCategory,
  };
}
