// Redis-backed project profile cache.
// Known projects skip the full onboarding analysis (saves 2-3 minutes).
// Cache invalidated when architectural files change significantly.

import crypto from 'crypto';
import { redis } from '../../utils/redis';
import { logger } from '../../utils/logger';
import simpleGit from 'simple-git';

const CACHE_TTL = 60 * 60 * 24 * 7; // 7 days
const CACHE_PREFIX = 'project-profile:';

function cacheKey(repoUrl: string): string {
  const hash = crypto.createHash('sha256').update(repoUrl).digest('hex').slice(0, 32);
  return `${CACHE_PREFIX}${hash}`;
}

export interface CachedProjectData {
  profile: any; // ProjectProfile
  architectureDoc: string;
  surfaceScan: any; // SurfaceScanResult
  cachedAt: number;
}

export async function getCachedProfile(repoUrl: string): Promise<CachedProjectData | null> {
  try {
    const data = await redis.get(cacheKey(repoUrl));
    if (!data) return null;
    return JSON.parse(data);
  } catch (err: any) {
    logger.warn({ err: err.message }, 'Failed to read profile cache');
    return null;
  }
}

export async function cacheProfile(repoUrl: string, data: CachedProjectData): Promise<void> {
  try {
    await redis.set(cacheKey(repoUrl), JSON.stringify(data), 'EX', CACHE_TTL);
    logger.info({ repoUrl }, 'Project profile cached');
  } catch (err: any) {
    logger.warn({ err: err.message }, 'Failed to write profile cache');
  }
}

export async function invalidateCache(repoUrl: string): Promise<void> {
  try {
    await redis.del(cacheKey(repoUrl));
  } catch {}
}

// Smart cache invalidation — if architectural files changed since last analysis, re-analyze.
// Works on shallow clones by using --since with ISO date instead of reflog.
export async function shouldReanalyze(
  repoPath: string,
  cached: CachedProjectData
): Promise<boolean> {
  try {
    const git = simpleGit(repoPath);
    const cachedDate = new Date(cached.cachedAt).toISOString();

    // Unshallow if needed so we have enough history to check
    try {
      const isShallow = await git.raw(['rev-parse', '--is-shallow-repository']);
      if (isShallow.trim() === 'true') {
        await git.raw(['fetch', '--unshallow', '--quiet']);
      }
    } catch {
      // If unshallow fails (e.g., already not shallow), continue anyway
    }

    // Get files changed since cache date using --since (works without reflog)
    let changedFiles: string[] = [];
    try {
      const logResult = await git.raw([
        'log', `--since=${cachedDate}`, '--name-only', '--pretty=format:',
      ]);
      changedFiles = [...new Set(logResult.trim().split('\n').filter(Boolean))];
    } catch {
      return false; // Can't determine — trust cache
    }

    // Architectural files that warrant re-analysis
    const architecturalPatterns = [
      'package.json', 'tsconfig', 'prisma/schema', 'build.gradle',
      'pom.xml', 'go.mod', 'Cargo.toml', 'requirements.txt',
      'pyproject.toml', 'pubspec.yaml', 'Dockerfile',
      'docker-compose', '.github/workflows',
    ];

    const architecturalChanges = changedFiles.filter(f =>
      architecturalPatterns.some(p => f.includes(p))
    );

    if (architecturalChanges.length > 3) {
      logger.info({ architecturalChanges: architecturalChanges.length, changedFiles: changedFiles.length },
        'Cache invalidated — architectural files changed');
    }

    // Re-analyze if >3 architectural files changed
    return architecturalChanges.length > 3;
  } catch {
    return false; // On error, trust cache
  }
}
