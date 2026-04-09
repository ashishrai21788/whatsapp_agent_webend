// Deep Analysis — Phases 3-6 combined into one comprehensive Claude CLI call.
// Architecture mapping + workflow discovery + convention extraction + risk assessment.
// Single Claude call keeps total time ~2-3 minutes instead of 10+ for separate calls.

import { callClaude } from '../claude/callClaude';
import { Logger } from '../../utils/logger';
import { SurfaceScanResult } from './surfaceScan';
import { ProjectProfile } from './projectIntelligence';

export interface ArchitectureDoc {
  // From architecture mapping (Phase 3)
  projectSummary: string;
  architecturePattern: string;
  entryPoint: string;
  dataFlow: string;
  directoryMap: Record<string, string>;
  criticalFiles: Array<{ path: string; reason: string }>;

  // From workflow discovery (Phase 4)
  branchStrategy: string;
  commitConvention: string;
  ciChecks: string[];
  prTemplate: string;

  // From convention extraction (Phase 5)
  namingConventions: string;
  errorHandlingPattern: string;
  importStyle: string;
  codeSmells: string[];
  correctPatterns: string[];

  // From risk assessment (Phase 6)
  noTouchZones: Array<{ path: string; reason: string }>;
  highCautionZones: Array<{ path: string; reason: string }>;
  safeZones: Array<{ path: string; reason: string }>;
  projectSpecificRules: string[];

  // Meta
  rawAnalysis: string; // Full Claude response for DETAILS command
  confidence: number;
}

function buildDeepAnalysisPrompt(
  scan: SurfaceScanResult,
  profile: ProjectProfile,
): string {
  const topExtensions = Object.entries(scan.filesByExtension)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([ext, count]) => `${ext}: ${count} files`)
    .join(', ');

  return `You are a senior software architect onboarding to a new codebase.
Your goal: build a complete mental model of this system.

PROJECT CONTEXT:
- Name: ${profile.projectName}
- Size: ${scan.sizeCategory.toUpperCase()} (${scan.totalLines.toLocaleString()} lines, ${scan.totalFiles} files)
- Platform: ${profile.platform}
- Language: ${profile.language}
- Framework: ${profile.primaryFramework}
- Package Manager: ${profile.packageManager}
- Databases: ${profile.databases.join(', ') || 'none detected'}
- Contributors: ${scan.gitInfo.totalContributors}
- Last commit: "${scan.gitInfo.lastCommitMessage}" by ${scan.gitInfo.lastCommitAuthor}
- Main language files: ${topExtensions}
- Root directories: ${scan.rootDirs.join(', ')}

${scan.readmeContent ? `README EXCERPT:\n${scan.readmeContent.slice(0, 1500)}` : 'No README found.'}

YOUR TASK: Explore this codebase and provide a comprehensive analysis.
Read actual files — do not guess.

Answer ALL sections below in valid JSON format.

{
  "projectSummary": "2-3 sentence description of what this project is and who uses it",

  "architecture": {
    "pattern": "MVC | Layered | Feature-based | Clean Architecture | Component-based | Other",
    "entryPoint": "path/to/main/entry/file",
    "dataFlow": "describe how a request flows through the system",
    "directoryMap": {
      "src/directory": "what lives here and its purpose"
    },
    "criticalFiles": [
      { "path": "file/path", "reason": "why this file matters" }
    ]
  },

  "workflow": {
    "branchStrategy": "how branches are used (look at git log and existing branches)",
    "commitConvention": "commit message format (read last 10 commits)",
    "ciChecks": ["list of CI checks that run from .github/workflows or similar"],
    "prTemplate": "summary of PR template if exists"
  },

  "conventions": {
    "naming": "fileNaming: kebab-case, functions: camelCase, etc.",
    "errorHandling": "how errors are handled (try/catch, custom classes, global handler, etc.)",
    "importStyle": "relative vs absolute, path aliases, named vs default exports",
    "codeSmells": ["things that would look WRONG in this codebase"],
    "correctPatterns": ["things that would look RIGHT in this codebase"]
  },

  "risks": {
    "noTouchZones": [
      { "path": "path/to/dangerous/code", "reason": "why it must not be modified" }
    ],
    "highCautionZones": [
      { "path": "path/to/sensitive/code", "reason": "why extra care is needed" }
    ],
    "safeZones": [
      { "path": "path/to/safe/code", "reason": "why low risk to modify" }
    ],
    "projectSpecificRules": [
      "specific rules the agent must follow for THIS project"
    ]
  }
}

IMPORTANT:
- Read at least 10 source files before answering
- Reference actual file paths you found
- Be specific, not generic
- If you can't determine something, say so rather than guessing
- Maximum 5 items per array to keep response focused
- Respond ONLY in valid JSON`;
}

export async function runDeepAnalysis(
  repoPath: string,
  scan: SurfaceScanResult,
  profile: ProjectProfile,
  log: Logger,
  jobId?: string,
): Promise<ArchitectureDoc> {
  const prompt = buildDeepAnalysisPrompt(scan, profile);

  log.info('Starting deep analysis via Claude CLI');
  const startTime = Date.now();

  try {
    const response = await callClaude(prompt, log, {
      cwd: repoPath,
      timeoutMs: 240_000, // 4 minutes
      jobId,
      step: 'deepAnalysis',
    });

    const elapsed = Math.round((Date.now() - startTime) / 1000);
    log.info({ elapsed }, 'Deep analysis complete');

    return parseAnalysisResponse(response, log);
  } catch (err: any) {
    log.warn({ err: err.message }, 'Deep analysis failed, using defaults');
    return getDefaultArchitectureDoc(profile);
  }
}

function parseAnalysisResponse(response: string, log: Logger): ArchitectureDoc {
  // Try to parse JSON from response
  const cleaned = response
    .replace(/```json\s*/g, '')
    .replace(/```\s*/g, '')
    .trim();

  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Try to find JSON in the response
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        parsed = JSON.parse(match[0]);
      } catch {
        log.warn('Could not parse deep analysis JSON, using raw text');
        return {
          projectSummary: response.slice(0, 500),
          architecturePattern: 'unknown',
          entryPoint: '',
          dataFlow: '',
          directoryMap: {},
          criticalFiles: [],
          branchStrategy: '',
          commitConvention: '',
          ciChecks: [],
          prTemplate: '',
          namingConventions: '',
          errorHandlingPattern: '',
          importStyle: '',
          codeSmells: [],
          correctPatterns: [],
          noTouchZones: [],
          highCautionZones: [],
          safeZones: [],
          projectSpecificRules: [],
          rawAnalysis: response,
          confidence: 30,
        };
      }
    } else {
      return {
        projectSummary: response.slice(0, 500),
        architecturePattern: 'unknown',
        entryPoint: '',
        dataFlow: '',
        directoryMap: {},
        criticalFiles: [],
        branchStrategy: '',
        commitConvention: '',
        ciChecks: [],
        prTemplate: '',
        namingConventions: '',
        errorHandlingPattern: '',
        importStyle: '',
        codeSmells: [],
        correctPatterns: [],
        noTouchZones: [],
        highCautionZones: [],
        safeZones: [],
        projectSpecificRules: [],
        rawAnalysis: response,
        confidence: 30,
      };
    }
  }

  const arch = parsed.architecture || {};
  const workflow = parsed.workflow || {};
  const conventions = parsed.conventions || {};
  const risks = parsed.risks || {};

  let confidence = 50;
  if (parsed.projectSummary) confidence += 10;
  if (arch.pattern) confidence += 10;
  if (arch.criticalFiles?.length > 0) confidence += 10;
  if (risks.projectSpecificRules?.length > 0) confidence += 10;
  if (workflow.ciChecks?.length > 0) confidence += 10;

  return {
    projectSummary: String(parsed.projectSummary || ''),
    architecturePattern: String(arch.pattern || 'unknown'),
    entryPoint: String(arch.entryPoint || ''),
    dataFlow: String(arch.dataFlow || ''),
    directoryMap: arch.directoryMap || {},
    criticalFiles: Array.isArray(arch.criticalFiles) ? arch.criticalFiles : [],
    branchStrategy: String(workflow.branchStrategy || ''),
    commitConvention: String(workflow.commitConvention || ''),
    ciChecks: Array.isArray(workflow.ciChecks) ? workflow.ciChecks : [],
    prTemplate: String(workflow.prTemplate || ''),
    namingConventions: String(conventions.naming || ''),
    errorHandlingPattern: String(conventions.errorHandling || ''),
    importStyle: String(conventions.importStyle || ''),
    codeSmells: Array.isArray(conventions.codeSmells) ? conventions.codeSmells : [],
    correctPatterns: Array.isArray(conventions.correctPatterns) ? conventions.correctPatterns : [],
    noTouchZones: Array.isArray(risks.noTouchZones) ? risks.noTouchZones : [],
    highCautionZones: Array.isArray(risks.highCautionZones) ? risks.highCautionZones : [],
    safeZones: Array.isArray(risks.safeZones) ? risks.safeZones : [],
    projectSpecificRules: Array.isArray(risks.projectSpecificRules) ? risks.projectSpecificRules : [],
    rawAnalysis: response,
    confidence,
  };
}

function getDefaultArchitectureDoc(profile: ProjectProfile): ArchitectureDoc {
  return {
    projectSummary: `${profile.primaryFramework} ${profile.language} project`,
    architecturePattern: 'unknown',
    entryPoint: profile.entryPoint || '',
    dataFlow: '',
    directoryMap: {},
    criticalFiles: [],
    branchStrategy: '',
    commitConvention: '',
    ciChecks: [],
    prTemplate: '',
    namingConventions: '',
    errorHandlingPattern: '',
    importStyle: '',
    codeSmells: [],
    correctPatterns: [],
    noTouchZones: [],
    highCautionZones: [],
    safeZones: [],
    projectSpecificRules: [],
    rawAnalysis: '',
    confidence: 20,
  };
}
