// ARCH DECISION: Build runs in the cloned repo directory. Preview URL is deterministic from jobId.
// Auto-detects project type (Node, Gradle, Maven, Python, Go, Rust, etc.) and runs the right build.
// If no recognized project type, skips build gracefully.

import { exec } from 'child_process';
import fs from 'fs';
import path from 'path';
import { config } from '../../config';
import { Logger } from '../../utils/logger';
import { buildClaudeEnv } from '../claude/env';

const INSTALL_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes for install
const BUILD_TIMEOUT_MS = 3 * 60 * 1000;   // 3 minutes for build

export interface BuildResult {
  success: boolean;
  buildUrl: string;
  logs: string;
  durationMs: number;
  error?: string;
}

interface ProjectType {
  name: string;
  installCmd: string | null;
  buildCmd: string;
}

// Detect project type from files present in repo root
function detectProjectType(repoPath: string): ProjectType | null {
  const exists = (f: string) => fs.existsSync(path.join(repoPath, f));

  // ── Node.js ──
  if (exists('package.json')) {
    let installCmd: string;
    if (exists('pnpm-lock.yaml')) installCmd = 'pnpm install --frozen-lockfile';
    else if (exists('yarn.lock')) installCmd = 'yarn install --frozen-lockfile';
    else if (exists('bun.lockb')) installCmd = 'bun install --frozen-lockfile';
    else if (exists('package-lock.json')) installCmd = 'npm ci';
    else installCmd = 'npm install';

    // Check if build script exists in package.json
    const buildScript = getBuildScript(repoPath);
    if (!buildScript) {
      return { name: 'node', installCmd, buildCmd: '' }; // No build script
    }
    return { name: 'node', installCmd, buildCmd: config.buildCommand };
  }

  // ── Gradle (Android/JVM) ──
  if (exists('build.gradle') || exists('build.gradle.kts')) {
    const gradlew = exists('gradlew') ? './gradlew' : 'gradle';
    return { name: 'gradle', installCmd: null, buildCmd: `${gradlew} build` };
  }

  // ── Maven (Java) ──
  if (exists('pom.xml')) {
    const mvnw = exists('mvnw') ? './mvnw' : 'mvn';
    return { name: 'maven', installCmd: null, buildCmd: `${mvnw} compile` };
  }

  // ── Python ──
  if (exists('requirements.txt') || exists('setup.py') || exists('pyproject.toml')) {
    if (exists('requirements.txt')) {
      return { name: 'python', installCmd: 'pip install -r requirements.txt', buildCmd: '' };
    }
    return { name: 'python', installCmd: null, buildCmd: '' };
  }

  // ── Go ──
  if (exists('go.mod')) {
    return { name: 'go', installCmd: null, buildCmd: 'go build ./...' };
  }

  // ── Rust ──
  if (exists('Cargo.toml')) {
    return { name: 'rust', installCmd: null, buildCmd: 'cargo build' };
  }

  // ── No recognized project type ──
  return null;
}

function getBuildScript(repoPath: string): string | null {
  try {
    const pkgPath = path.join(repoPath, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const scriptName = config.buildCommand.replace(/^npm run /, '');
    return pkg.scripts?.[scriptName] ? scriptName : null;
  } catch {
    return null;
  }
}

function runCommand(cmd: string, cwd: string, timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    exec(cmd, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 5 * 1024 * 1024,
      env: { ...buildClaudeEnv(), CI: 'true' },
      shell: '/bin/bash',
    }, (error, stdout, stderr) => {
      if (error) {
        reject({ error, stdout, stderr });
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

// SKILL-04: build_project
export async function buildProject(
  repoPath: string,
  jobId: string,
  log: Logger
): Promise<BuildResult> {
  const startTime = Date.now();
  const buildUrl = `${config.previewBaseUrl}/preview/${jobId}`;

  // ── Detect project type ──
  const project = detectProjectType(repoPath);

  if (!project) {
    log.info({ jobId, repoPath }, 'No recognized project type — skipping build');
    return {
      success: true,
      buildUrl,
      logs: 'No recognized project type (no package.json, build.gradle, pom.xml, go.mod, etc.) — build skipped',
      durationMs: Date.now() - startTime,
    };
  }

  log.info({ jobId, projectType: project.name }, `Detected ${project.name} project`);

  // ── Step 1: Install dependencies (if applicable) ──
  if (project.installCmd) {
    log.info({ jobId, installCmd: project.installCmd }, 'Installing dependencies');
    try {
      await runCommand(project.installCmd, repoPath, INSTALL_TIMEOUT_MS);
      log.info({ jobId }, 'Dependencies installed');
    } catch (result: any) {
      const stderr = result.stderr || '';
      const error = result.error;

      if (error?.killed) {
        return {
          success: false,
          buildUrl: '',
          logs: `${result.stdout || ''}\n${stderr}`.slice(-2000),
          durationMs: Date.now() - startTime,
          error: 'Dependency install timed out',
        };
      }

      log.error({ err: error, jobId }, 'Dependency install failed');
      return {
        success: false,
        buildUrl: '',
        logs: `${result.stdout || ''}\n${stderr}`.slice(-2000),
        durationMs: Date.now() - startTime,
        error: `Install failed: ${stderr.slice(0, 500) || error?.message || 'Unknown error'}`,
      };
    }
  }

  // ── Step 2: Run build command ──
  if (!project.buildCmd) {
    log.info({ jobId, projectType: project.name }, 'No build command for this project type — skipping build');
    return {
      success: true,
      buildUrl,
      logs: `${project.name} project — no build step needed`,
      durationMs: Date.now() - startTime,
    };
  }

  // For Gradle, make gradlew executable
  if (project.name === 'gradle') {
    const gradlewPath = path.join(repoPath, 'gradlew');
    if (fs.existsSync(gradlewPath)) {
      try { fs.chmodSync(gradlewPath, 0o755); } catch {}
    }
  }
  if (project.name === 'maven') {
    const mvnwPath = path.join(repoPath, 'mvnw');
    if (fs.existsSync(mvnwPath)) {
      try { fs.chmodSync(mvnwPath, 0o755); } catch {}
    }
  }

  log.info({ jobId, repoPath, command: project.buildCmd }, 'Starting build');

  try {
    const { stdout, stderr } = await runCommand(project.buildCmd, repoPath, BUILD_TIMEOUT_MS);
    const durationMs = Date.now() - startTime;
    const logs = `${stdout}\n${stderr}`.trim();

    log.info({ jobId, buildUrl, durationMs }, 'Build succeeded');
    return {
      success: true,
      buildUrl,
      logs: logs.slice(-2000),
      durationMs,
    };
  } catch (result: any) {
    const durationMs = Date.now() - startTime;
    const stderr = result.stderr || '';
    const stdout = result.stdout || '';
    const error = result.error;
    const logs = `${stdout}\n${stderr}`.trim();

    if (error?.killed) {
      log.warn({ jobId, durationMs }, 'Build timed out');
      return {
        success: false,
        buildUrl: '',
        logs: logs.slice(-2000),
        durationMs,
        error: 'Build timed out',
      };
    }

    log.error({ err: error, jobId, durationMs }, 'Build failed');
    return {
      success: false,
      buildUrl: '',
      logs: logs.slice(-2000),
      durationMs,
      error: stderr?.slice(0, 500) || error?.message || 'Unknown build error',
    };
  }
}
