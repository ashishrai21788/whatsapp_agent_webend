// Phase 7: Understanding Report — WhatsApp-formatted project summary.
// Sent to user before the confirmation gate (PROCEED / DETAILS / CANCEL).

import { ProjectProfile } from './projectIntelligence';
import { SurfaceScanResult } from './surfaceScan';
import { ArchitectureDoc } from './deepAnalysis';

export function generateUnderstandingReport(
  scan: SurfaceScanResult,
  profile: ProjectProfile,
  archDoc: ArchitectureDoc,
): string {
  const parts: string[] = [];

  parts.push('*PROJECT UNDERSTANDING REPORT*');
  parts.push('================================');
  parts.push('');

  // Project identity
  parts.push(`*${profile.projectName}*`);
  if (archDoc.projectSummary) {
    parts.push(archDoc.projectSummary.slice(0, 300));
  }
  parts.push('');

  // Architecture
  parts.push('*Architecture*');
  if (archDoc.architecturePattern && archDoc.architecturePattern !== 'unknown') {
    parts.push(`  Pattern: ${archDoc.architecturePattern}`);
  }
  if (archDoc.dataFlow) {
    parts.push(`  Data flow: ${archDoc.dataFlow.slice(0, 200)}`);
  }
  if (archDoc.entryPoint) {
    parts.push(`  Entry: \`${archDoc.entryPoint}\``);
  }
  parts.push('');

  // Stack
  parts.push('*Stack*');
  parts.push(`  Platform:  *${profile.platform.replace(/_/g, ' ')}*`);
  parts.push(`  Language:  *${profile.language}*`);
  parts.push(`  Framework: *${profile.primaryFramework}*`);
  if (profile.databases.length > 0) {
    parts.push(`  Database:  ${profile.databases.join(', ')}`);
  }
  if (profile.hasORM && profile.ormType) {
    parts.push(`  ORM:       ${profile.ormType}`);
  }
  if (profile.stateManagement) {
    parts.push(`  State:     ${profile.stateManagement}`);
  }
  parts.push('');

  // Commands
  parts.push('*Commands*');
  if (profile.buildCommand) parts.push(`  Build: \`${profile.buildCommand}\``);
  if (profile.testCommand) parts.push(`  Test:  \`${profile.testCommand}\``);
  if (profile.devCommand) parts.push(`  Dev:   \`${profile.devCommand}\``);
  if (profile.hasMigrations && profile.migrationCommand) {
    parts.push(`  DB:    \`${profile.migrationCommand}\``);
  }
  parts.push('');

  // Codebase size
  parts.push('*Codebase Size*');
  parts.push(`  ${scan.sizeCategory.toUpperCase()} -- ${scan.totalLines.toLocaleString()} lines`);
  parts.push(`  ${scan.totalFiles} files | ${scan.gitInfo.totalContributors} contributors`);
  if (scan.gitInfo.lastCommitMessage) {
    parts.push(`  Last commit: "${scan.gitInfo.lastCommitMessage.slice(0, 80)}"`);
  }
  parts.push('');

  // Git workflow
  if (archDoc.branchStrategy || archDoc.commitConvention || archDoc.ciChecks.length > 0) {
    parts.push('*Git Workflow*');
    if (archDoc.branchStrategy) {
      parts.push(`  Branch: ${archDoc.branchStrategy.slice(0, 100)}`);
    }
    if (archDoc.commitConvention) {
      parts.push(`  Commits: ${archDoc.commitConvention.slice(0, 100)}`);
    }
    if (archDoc.ciChecks.length > 0) {
      parts.push(`  CI checks: ${archDoc.ciChecks.slice(0, 5).join(', ')}`);
    }
    parts.push('');
  }

  // Risk zones
  if (archDoc.noTouchZones.length > 0) {
    parts.push('*Risk Zones (I will not touch these)*');
    for (const zone of archDoc.noTouchZones.slice(0, 5)) {
      parts.push(`  [CRITICAL] ${zone.path} -- ${zone.reason.slice(0, 80)}`);
    }
    parts.push('');
  }

  // Project-specific rules
  if (archDoc.projectSpecificRules.length > 0) {
    parts.push('*Rules I will follow:*');
    for (const rule of archDoc.projectSpecificRules.slice(0, 5)) {
      parts.push(`  - ${rule.slice(0, 100)}`);
    }
    parts.push('');
  }

  // Confidence
  const overallConfidence = Math.round(
    (profile.detectionConfidence + archDoc.confidence) / 2
  );
  parts.push(`*Understanding confidence: ${overallConfidence}%*`);
  parts.push('');
  parts.push('================================');
  parts.push('Reply *PROCEED* to start the fix');
  parts.push('Reply *DETAILS* for full architecture report');
  parts.push('Reply *CANCEL* to abort');

  return parts.join('\n');
}

export function formatFullDetails(
  scan: SurfaceScanResult,
  profile: ProjectProfile,
  archDoc: ArchitectureDoc,
): string {
  const parts: string[] = [];

  parts.push('*FULL ARCHITECTURE REPORT*');
  parts.push('================================');
  parts.push('');

  // Directory map
  if (Object.keys(archDoc.directoryMap).length > 0) {
    parts.push('*Directory Structure:*');
    for (const [dir, desc] of Object.entries(archDoc.directoryMap).slice(0, 10)) {
      parts.push(`  \`${dir}\` -- ${desc}`);
    }
    parts.push('');
  }

  // Critical files
  if (archDoc.criticalFiles.length > 0) {
    parts.push('*Critical Files:*');
    for (const file of archDoc.criticalFiles.slice(0, 10)) {
      parts.push(`  \`${file.path}\` -- ${file.reason}`);
    }
    parts.push('');
  }

  // Conventions
  if (archDoc.namingConventions || archDoc.errorHandlingPattern || archDoc.importStyle) {
    parts.push('*Code Conventions:*');
    if (archDoc.namingConventions) parts.push(`  Naming: ${archDoc.namingConventions.slice(0, 150)}`);
    if (archDoc.errorHandlingPattern) parts.push(`  Errors: ${archDoc.errorHandlingPattern.slice(0, 150)}`);
    if (archDoc.importStyle) parts.push(`  Imports: ${archDoc.importStyle.slice(0, 150)}`);
    parts.push('');
  }

  // Correct patterns
  if (archDoc.correctPatterns.length > 0) {
    parts.push('*Patterns this codebase follows:*');
    for (const p of archDoc.correctPatterns.slice(0, 5)) {
      parts.push(`  [OK] ${p}`);
    }
    parts.push('');
  }

  // Code smells to avoid
  if (archDoc.codeSmells.length > 0) {
    parts.push('*Things to avoid:*');
    for (const s of archDoc.codeSmells.slice(0, 5)) {
      parts.push(`  [NO] ${s}`);
    }
    parts.push('');
  }

  // High caution zones
  if (archDoc.highCautionZones.length > 0) {
    parts.push('*High caution zones:*');
    for (const zone of archDoc.highCautionZones.slice(0, 5)) {
      parts.push(`  [CAREFUL] ${zone.path} -- ${zone.reason.slice(0, 80)}`);
    }
    parts.push('');
  }

  // Safe zones
  if (archDoc.safeZones.length > 0) {
    parts.push('*Safe zones:*');
    for (const zone of archDoc.safeZones.slice(0, 5)) {
      parts.push(`  [SAFE] ${zone.path} -- ${zone.reason.slice(0, 80)}`);
    }
    parts.push('');
  }

  // File types
  parts.push('*File types:*');
  const topTypes = Object.entries(scan.filesByExtension)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  for (const [ext, count] of topTypes) {
    parts.push(`  ${ext}: ${count} files`);
  }
  parts.push('');

  parts.push('================================');
  parts.push('Reply *PROCEED* to start the fix');
  parts.push('Reply *CANCEL* to abort');

  return parts.join('\n');
}
