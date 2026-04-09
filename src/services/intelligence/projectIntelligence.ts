// Project Intelligence & Auto-Detection System
// Analyzes a repository before Claude Code writes any code.
// Detects platform, language, framework, build/test commands, conventions, etc.
// 5 detection layers: file fingerprinting, dependency analysis, config parsing,
// code pattern scanning, and optional Claude deep analysis for low-confidence results.

import fs from 'fs';
import path from 'path';
import { callClaude } from '../claude/callClaude';
import { Logger } from '../../utils/logger';

// ─────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────

export type Platform =
  | 'web_frontend'
  | 'web_backend'
  | 'web_fullstack'
  | 'mobile_react_native'
  | 'mobile_flutter'
  | 'mobile_android_native'
  | 'mobile_ios_native'
  | 'desktop_electron'
  | 'desktop_tauri'
  | 'cli_tool'
  | 'library_npm'
  | 'library_python'
  | 'monorepo'
  | 'unknown';

export type Language =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'java'
  | 'kotlin'
  | 'swift'
  | 'dart'
  | 'go'
  | 'rust'
  | 'php'
  | 'ruby'
  | 'csharp'
  | 'cpp'
  | 'mixed'
  | 'unknown';

export type Framework =
  // Frontend
  | 'react' | 'nextjs' | 'vue' | 'nuxt' | 'angular' | 'svelte' | 'sveltekit'
  | 'remix' | 'astro' | 'vite' | 'gatsby'
  // Backend
  | 'express' | 'fastify' | 'nestjs' | 'hapi' | 'koa'
  | 'django' | 'fastapi' | 'flask' | 'tornado'
  | 'rails' | 'sinatra'
  | 'spring' | 'springboot' | 'quarkus'
  | 'laravel' | 'symfony'
  | 'gin' | 'fiber' | 'echo'
  // Mobile
  | 'react_native' | 'expo' | 'flutter' | 'ionic' | 'capacitor'
  // Desktop
  | 'electron' | 'tauri' | 'nwjs'
  // Fullstack
  | 'trpc' | 'graphql'
  | 'none' | 'unknown';

export type TestFramework =
  | 'jest' | 'vitest' | 'mocha' | 'jasmine' | 'ava'
  | 'pytest' | 'unittest' | 'nose'
  | 'rspec' | 'minitest'
  | 'junit' | 'testng'
  | 'go_test'
  | 'xcode_test'
  | 'flutter_test'
  | 'cypress' | 'playwright' | 'selenium'
  | 'none' | 'unknown';

export type DatabaseType =
  | 'postgresql' | 'mysql' | 'sqlite' | 'mongodb'
  | 'redis' | 'dynamodb' | 'supabase' | 'firebase'
  | 'prisma' | 'typeorm' | 'drizzle' | 'sequelize' | 'mongoose'
  | 'none' | 'unknown';

export type DeploymentTarget =
  | 'vercel' | 'netlify' | 'aws' | 'gcp' | 'azure'
  | 'heroku' | 'railway' | 'render' | 'fly'
  | 'docker' | 'kubernetes'
  | 'app_store' | 'play_store'
  | 'npm_registry' | 'pypi'
  | 'self_hosted' | 'unknown';

export type PackageManager =
  | 'npm' | 'yarn' | 'pnpm' | 'bun'
  | 'pip' | 'poetry' | 'pipenv' | 'conda'
  | 'maven' | 'gradle'
  | 'cargo'
  | 'go_modules'
  | 'bundler'
  | 'composer'
  | 'unknown';

export interface ProjectProfile {
  // Core identity
  platform: Platform;
  language: Language;
  primaryFramework: Framework;
  secondaryFrameworks: Framework[];

  // Runtime & tooling
  packageManager: PackageManager;
  nodeVersion?: string;
  pythonVersion?: string;
  javaVersion?: string;

  // Testing
  testFramework: TestFramework;
  testCommand: string;
  testDirectory: string;
  hasE2ETests: boolean;
  e2eFramework?: 'cypress' | 'playwright' | 'detox' | 'xctest';

  // Build
  buildCommand: string;
  buildOutputDir: string;
  devCommand: string;
  hasBuildStep: boolean;

  // Database
  databases: DatabaseType[];
  hasORM: boolean;
  ormType?: DatabaseType;
  hasMigrations: boolean;
  migrationCommand?: string;

  // Deployment
  deploymentTargets: DeploymentTarget[];
  hasDocker: boolean;
  hasCICD: boolean;
  cicdPlatform?: 'github_actions' | 'gitlab_ci' | 'circle_ci' | 'jenkins' | 'bitbucket';

  // Structure
  isMonorepo: boolean;
  monorepoTool?: 'turborepo' | 'nx' | 'lerna' | 'yarn_workspaces' | 'pnpm_workspaces';
  srcDirectory: string;
  entryPoint: string;

  // Code style & conventions
  hasLinter: boolean;
  linterType?: 'eslint' | 'pylint' | 'flake8' | 'rubocop' | 'checkstyle';
  hasFormatter: boolean;
  formatterType?: 'prettier' | 'black' | 'gofmt' | 'rustfmt';
  hasTypeChecking: boolean;
  strictMode: boolean;

  // State management (frontend)
  stateManagement?: 'redux' | 'zustand' | 'mobx' | 'jotai' | 'recoil' | 'vuex' | 'pinia' | 'none';

  // API style
  apiStyle?: 'rest' | 'graphql' | 'trpc' | 'grpc' | 'websocket' | 'mixed';

  // Mobile specific
  mobileTarget?: 'ios' | 'android' | 'both';
  mobileMinSdkVersion?: string;

  // Meta
  projectName: string;
  projectDescription: string;
  detectionConfidence: number; // 0-100
  detectionNotes: string[];
  rawFingerprint: Record<string, any>;
}

// ─────────────────────────────────────────────
// LAYER 1: FILE FINGERPRINTING
// ─────────────────────────────────────────────

interface FileFingerprint {
  rootFiles: string[];
  configFiles: Record<string, boolean>;
  hasFile: (name: string) => boolean;
  hasDir: (name: string) => boolean;
  readJSON: (name: string) => any;
  readFile: (name: string) => string | null;
}

function buildFingerprint(repoPath: string): FileFingerprint {
  const rootFiles = fs.readdirSync(repoPath);

  const hasFile = (name: string): boolean =>
    fs.existsSync(path.join(repoPath, name));

  const hasDir = (name: string): boolean => {
    const fullPath = path.join(repoPath, name);
    return fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory();
  };

  const readJSON = (name: string): any => {
    try {
      const content = fs.readFileSync(path.join(repoPath, name), 'utf8');
      return JSON.parse(content);
    } catch { return null; }
  };

  const readFile = (name: string): string | null => {
    try {
      return fs.readFileSync(path.join(repoPath, name), 'utf8');
    } catch { return null; }
  };

  const configFiles: Record<string, boolean> = {};
  const importantFiles = [
    'package.json', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml',
    'bun.lockb', 'requirements.txt', 'setup.py', 'pyproject.toml',
    'Pipfile', 'poetry.lock', 'Gemfile', 'go.mod', 'Cargo.toml',
    'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json',
    'pubspec.yaml', 'Package.swift',
    'next.config.js', 'next.config.ts', 'next.config.mjs',
    'nuxt.config.js', 'nuxt.config.ts',
    'vite.config.js', 'vite.config.ts',
    'angular.json', 'svelte.config.js',
    'remix.config.js', 'astro.config.mjs',
    'expo.json', 'app.json', 'app.config.js',
    'metro.config.js', 'react-native.config.js',
    'electron-builder.yml', 'electron-builder.json',
    'tauri.conf.json',
    'nest-cli.json',
    'tsconfig.json', 'jsconfig.json',
    '.eslintrc', '.eslintrc.js', '.eslintrc.json', 'eslint.config.js',
    '.prettierrc', 'prettier.config.js',
    'jest.config.js', 'jest.config.ts', 'vitest.config.ts',
    'cypress.config.js', 'playwright.config.ts',
    'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml',
    'vercel.json', 'netlify.toml', 'fly.toml', 'railway.toml',
    'turbo.json', 'nx.json', 'lerna.json',
    '.nvmrc', '.node-version', '.python-version',
  ];

  importantFiles.forEach(f => {
    configFiles[f] = hasFile(f);
  });

  return { rootFiles, configFiles, hasFile, hasDir, readJSON, readFile };
}

// ─────────────────────────────────────────────
// LAYER 2 & 3: DEPENDENCY + CONFIG ANALYSIS
// ─────────────────────────────────────────────

function detectFromPackageJson(fp: FileFingerprint): Partial<ProjectProfile> {
  const pkg = fp.readJSON('package.json');
  if (!pkg) return {};

  const allDeps = {
    ...pkg.dependencies || {},
    ...pkg.devDependencies || {}
  };
  const hasDep = (name: string) => name in allDeps;

  const profile: Partial<ProjectProfile> = {
    projectName: pkg.name || 'unknown',
    projectDescription: pkg.description || '',
    detectionNotes: []
  };

  // ── Framework detection ──
  if (hasDep('next')) {
    profile.primaryFramework = 'nextjs';
    profile.platform = 'web_fullstack';
    profile.detectionNotes!.push('next in dependencies -> Next.js project');
  } else if (hasDep('nuxt') || hasDep('nuxt3')) {
    profile.primaryFramework = 'nuxt';
    profile.platform = 'web_fullstack';
  } else if (hasDep('gatsby')) {
    profile.primaryFramework = 'gatsby';
    profile.platform = 'web_frontend';
  } else if (hasDep('@remix-run/node') || hasDep('@remix-run/react')) {
    profile.primaryFramework = 'remix';
    profile.platform = 'web_fullstack';
  } else if (hasDep('astro')) {
    profile.primaryFramework = 'astro';
    profile.platform = 'web_frontend';
  } else if (hasDep('@sveltejs/kit')) {
    profile.primaryFramework = 'sveltekit';
    profile.platform = 'web_fullstack';
  } else if (hasDep('svelte')) {
    profile.primaryFramework = 'svelte';
    profile.platform = 'web_frontend';
  } else if (hasDep('@angular/core')) {
    profile.primaryFramework = 'angular';
    profile.platform = 'web_frontend';
  } else if (hasDep('vue')) {
    profile.primaryFramework = 'vue';
    profile.platform = 'web_frontend';
  } else if (hasDep('react')) {
    if (hasDep('react-native') || hasDep('expo')) {
      profile.primaryFramework = hasDep('expo') ? 'expo' : 'react_native';
      profile.platform = 'mobile_react_native';
      profile.mobileTarget = 'both';
      profile.detectionNotes!.push('react-native/expo -> React Native mobile app');
    } else {
      profile.primaryFramework = 'react';
      profile.platform = 'web_frontend';
    }
  }

  // ── Backend framework detection ──
  if (hasDep('@nestjs/core')) {
    profile.primaryFramework = 'nestjs';
    profile.platform = profile.platform === 'web_frontend' ? 'web_fullstack' : 'web_backend';
  } else if (hasDep('express')) {
    if (!profile.primaryFramework || profile.primaryFramework === 'unknown') {
      profile.primaryFramework = 'express';
      profile.platform = 'web_backend';
    } else {
      profile.secondaryFrameworks = [...(profile.secondaryFrameworks || []), 'express'];
    }
  } else if (hasDep('fastify')) {
    if (!profile.primaryFramework || profile.primaryFramework === 'unknown') {
      profile.primaryFramework = 'fastify';
      profile.platform = 'web_backend';
    }
  } else if (hasDep('koa')) {
    if (!profile.primaryFramework || profile.primaryFramework === 'unknown') {
      profile.primaryFramework = 'koa';
      profile.platform = 'web_backend';
    }
  } else if (hasDep('hapi') || hasDep('@hapi/hapi')) {
    if (!profile.primaryFramework || profile.primaryFramework === 'unknown') {
      profile.primaryFramework = 'hapi';
      profile.platform = 'web_backend';
    }
  }

  // ── Desktop detection ──
  if (hasDep('electron')) {
    profile.platform = 'desktop_electron';
    profile.primaryFramework = 'electron';
  } else if (hasDep('@tauri-apps/api')) {
    profile.platform = 'desktop_tauri';
    profile.primaryFramework = 'tauri';
  }

  // ── Language detection ──
  if (fp.hasFile('tsconfig.json') || hasDep('typescript')) {
    profile.language = 'typescript';
    profile.hasTypeChecking = true;
    const tsConfig = fp.readJSON('tsconfig.json');
    profile.strictMode = tsConfig?.compilerOptions?.strict === true;
  } else {
    profile.language = 'javascript';
    profile.hasTypeChecking = false;
    profile.strictMode = false;
  }

  // ── Package manager ──
  if (fp.hasFile('bun.lockb'))           profile.packageManager = 'bun';
  else if (fp.hasFile('pnpm-lock.yaml')) profile.packageManager = 'pnpm';
  else if (fp.hasFile('yarn.lock'))      profile.packageManager = 'yarn';
  else if (fp.hasFile('package-lock.json')) profile.packageManager = 'npm';
  else                                   profile.packageManager = 'npm';

  // ── Build command ──
  const scripts = pkg.scripts || {};
  profile.buildCommand = (() => {
    const pm = profile.packageManager!;
    const run = pm === 'npm' ? 'npm run' : pm === 'yarn' ? 'yarn' : `${pm} run`;
    if (scripts.build)    return `${run} build`;
    if (scripts.compile)  return `${run} compile`;
    if (scripts.dist)     return `${run} dist`;
    return '';
  })();

  profile.devCommand = (() => {
    const pm = profile.packageManager!;
    const run = pm === 'npm' ? 'npm run' : pm === 'yarn' ? 'yarn' : `${pm} run`;
    if (scripts.dev)    return `${run} dev`;
    if (scripts.start)  return `${run} start`;
    if (scripts.serve)  return `${run} serve`;
    return '';
  })();

  // ── Test framework ──
  if (hasDep('vitest')) {
    profile.testFramework = 'vitest';
    profile.testCommand = scripts.test ? `${profile.packageManager} run test` : 'npx vitest run';
  } else if (hasDep('jest') || hasDep('@jest/core')) {
    profile.testFramework = 'jest';
    profile.testCommand = scripts.test ? `${profile.packageManager} run test` : 'npx jest';
  } else if (hasDep('mocha')) {
    profile.testFramework = 'mocha';
    profile.testCommand = scripts.test ? `${profile.packageManager} run test` : 'npx mocha';
  }

  // E2E tests
  if (hasDep('cypress')) {
    profile.hasE2ETests = true;
    profile.e2eFramework = 'cypress';
  } else if (hasDep('@playwright/test') || hasDep('playwright')) {
    profile.hasE2ETests = true;
    profile.e2eFramework = 'playwright';
  } else if (hasDep('detox')) {
    profile.hasE2ETests = true;
    profile.e2eFramework = 'detox';
  }

  // ── Database & ORM ──
  const databases: DatabaseType[] = [];
  if (hasDep('@prisma/client') || hasDep('prisma')) {
    databases.push('prisma');
    profile.hasORM = true;
    profile.ormType = 'prisma';
    profile.hasMigrations = true;
    profile.migrationCommand = 'npx prisma migrate dev';
    profile.detectionNotes!.push('prisma in deps -> Prisma ORM detected');
  }
  if (hasDep('typeorm')) {
    databases.push('typeorm');
    profile.hasORM = true;
    profile.ormType = 'typeorm';
    profile.hasMigrations = true;
  }
  if (hasDep('drizzle-orm')) {
    databases.push('drizzle');
    profile.hasORM = true;
    profile.ormType = 'drizzle';
  }
  if (hasDep('sequelize')) {
    databases.push('sequelize');
    profile.hasORM = true;
    profile.ormType = 'sequelize';
  }
  if (hasDep('mongoose')) {
    databases.push('mongoose');
    profile.hasORM = true;
    profile.ormType = 'mongoose';
  }
  if (hasDep('pg') || hasDep('postgres')) databases.push('postgresql');
  if (hasDep('mysql2') || hasDep('mysql')) databases.push('mysql');
  if (hasDep('better-sqlite3') || hasDep('sqlite3')) databases.push('sqlite');
  if (hasDep('mongodb')) databases.push('mongodb');
  if (hasDep('ioredis') || hasDep('redis')) databases.push('redis');
  if (hasDep('@supabase/supabase-js')) databases.push('supabase');
  if (hasDep('firebase') || hasDep('firebase-admin')) databases.push('firebase');
  profile.databases = databases;

  // ── State management ──
  if (hasDep('@reduxjs/toolkit') || hasDep('redux')) profile.stateManagement = 'redux';
  else if (hasDep('zustand')) profile.stateManagement = 'zustand';
  else if (hasDep('mobx')) profile.stateManagement = 'mobx';
  else if (hasDep('jotai')) profile.stateManagement = 'jotai';
  else if (hasDep('recoil')) profile.stateManagement = 'recoil';
  else if (hasDep('pinia')) profile.stateManagement = 'pinia';
  else if (hasDep('vuex')) profile.stateManagement = 'vuex';

  // ── API style ──
  if (hasDep('@trpc/server') || hasDep('@trpc/client')) profile.apiStyle = 'trpc';
  else if (hasDep('graphql') || hasDep('@apollo/server')) profile.apiStyle = 'graphql';
  else if (hasDep('socket.io') || hasDep('ws')) profile.apiStyle = 'websocket';

  // ── Linting & formatting ──
  profile.hasLinter = hasDep('eslint');
  if (profile.hasLinter) profile.linterType = 'eslint';
  profile.hasFormatter = hasDep('prettier');
  if (profile.hasFormatter) profile.formatterType = 'prettier';

  // ── Monorepo ──
  if (fp.hasFile('turbo.json')) {
    profile.isMonorepo = true;
    profile.monorepoTool = 'turborepo';
    profile.platform = 'monorepo';
    profile.detectionNotes!.push('turbo.json found -> Turborepo monorepo');
  } else if (fp.hasFile('nx.json')) {
    profile.isMonorepo = true;
    profile.monorepoTool = 'nx';
    profile.platform = 'monorepo';
  } else if (fp.hasFile('lerna.json')) {
    profile.isMonorepo = true;
    profile.monorepoTool = 'lerna';
    profile.platform = 'monorepo';
  } else if (pkg.workspaces) {
    profile.isMonorepo = true;
    profile.monorepoTool = profile.packageManager === 'pnpm' ? 'pnpm_workspaces' : 'yarn_workspaces';
    profile.platform = 'monorepo';
  }

  // ── Deployment targets ──
  const deploymentTargets: DeploymentTarget[] = [];
  if (fp.hasFile('vercel.json') || fp.hasDir('.vercel')) deploymentTargets.push('vercel');
  if (fp.hasFile('netlify.toml')) deploymentTargets.push('netlify');
  if (fp.hasFile('fly.toml')) deploymentTargets.push('fly');
  if (fp.hasFile('railway.toml')) deploymentTargets.push('railway');
  if (fp.hasFile('Dockerfile') || fp.hasFile('docker-compose.yml')) {
    deploymentTargets.push('docker');
    profile.hasDocker = true;
  }
  if (hasDep('serverless') || fp.hasFile('serverless.yml')) deploymentTargets.push('aws');
  profile.deploymentTargets = deploymentTargets;

  // ── CI/CD ──
  if (fp.hasDir('.github/workflows')) {
    profile.hasCICD = true;
    profile.cicdPlatform = 'github_actions';
  } else if (fp.hasFile('.gitlab-ci.yml')) {
    profile.hasCICD = true;
    profile.cicdPlatform = 'gitlab_ci';
  } else if (fp.hasDir('.circleci')) {
    profile.hasCICD = true;
    profile.cicdPlatform = 'circle_ci';
  }

  // ── Node version ──
  const nvmrc = fp.readFile('.nvmrc') || fp.readFile('.node-version');
  if (nvmrc) profile.nodeVersion = nvmrc.trim();
  else if (pkg.engines?.node) profile.nodeVersion = pkg.engines.node;

  // ── Src directory & entry point ──
  profile.srcDirectory = fp.hasDir('src') ? 'src'
    : fp.hasDir('app') ? 'app'
    : fp.hasDir('lib') ? 'lib'
    : '.';

  profile.entryPoint = pkg.main || pkg.module
    || (fp.hasFile('src/index.ts') ? 'src/index.ts' : '')
    || (fp.hasFile('src/index.js') ? 'src/index.js' : '')
    || (fp.hasFile('src/main.ts') ? 'src/main.ts' : '')
    || 'src/index.ts';

  // ── Build output ──
  profile.buildOutputDir = (() => {
    if (profile.primaryFramework === 'nextjs') return '.next';
    if (fp.hasDir('dist')) return 'dist';
    if (fp.hasDir('build')) return 'build';
    if (fp.hasDir('out')) return 'out';
    return 'dist';
  })();

  profile.hasBuildStep = !!scripts.build;
  profile.testDirectory = fp.hasDir('__tests__') ? '__tests__'
    : fp.hasDir('tests') ? 'tests'
    : fp.hasDir('test') ? 'test'
    : fp.hasDir('spec') ? 'spec'
    : 'src';

  return profile;
}

function detectPythonProject(fp: FileFingerprint): Partial<ProjectProfile> {
  if (!fp.hasFile('requirements.txt') && !fp.hasFile('pyproject.toml')
    && !fp.hasFile('setup.py') && !fp.hasFile('Pipfile')) return {};

  const profile: Partial<ProjectProfile> = {
    language: 'python',
    detectionNotes: ['Python project files detected']
  };

  const pyproject = fp.readFile('pyproject.toml') || '';
  const requirements = fp.readFile('requirements.txt') || '';
  const allText = pyproject + requirements;

  const hasPyDep = (name: string) => allText.toLowerCase().includes(name.toLowerCase());

  // Framework
  if (hasPyDep('django')) {
    profile.primaryFramework = 'django';
    profile.platform = 'web_backend';
    profile.buildCommand = 'python manage.py collectstatic --noinput';
    profile.devCommand = 'python manage.py runserver';
    profile.hasMigrations = true;
    profile.migrationCommand = 'python manage.py migrate';
  } else if (hasPyDep('fastapi')) {
    profile.primaryFramework = 'fastapi';
    profile.platform = 'web_backend';
    profile.devCommand = 'uvicorn main:app --reload';
  } else if (hasPyDep('flask')) {
    profile.primaryFramework = 'flask';
    profile.platform = 'web_backend';
    profile.devCommand = 'flask run';
  }

  // Package manager
  if (fp.hasFile('poetry.lock'))    profile.packageManager = 'poetry';
  else if (fp.hasFile('Pipfile'))   profile.packageManager = 'pipenv';
  else                              profile.packageManager = 'pip';

  // Test framework
  if (hasPyDep('pytest')) {
    profile.testFramework = 'pytest';
    profile.testCommand = 'pytest';
  } else {
    profile.testFramework = 'unittest';
    profile.testCommand = 'python -m unittest discover';
  }

  // Database
  const databases: DatabaseType[] = [];
  if (hasPyDep('psycopg2') || hasPyDep('asyncpg')) databases.push('postgresql');
  if (hasPyDep('pymysql') || hasPyDep('mysql-connector')) databases.push('mysql');
  if (hasPyDep('pymongo')) databases.push('mongodb');
  if (hasPyDep('redis')) databases.push('redis');
  if (hasPyDep('sqlalchemy')) { profile.hasORM = true; }
  profile.databases = databases;

  profile.srcDirectory = fp.hasDir('src') ? 'src' : fp.hasDir('app') ? 'app' : '.';
  profile.hasLinter = hasPyDep('flake8') || hasPyDep('pylint') || hasPyDep('ruff');
  profile.linterType = hasPyDep('pylint') ? 'pylint' : 'flake8';
  profile.hasFormatter = hasPyDep('black');
  if (profile.hasFormatter) profile.formatterType = 'black';

  return profile;
}

function detectMobileNative(fp: FileFingerprint): Partial<ProjectProfile> {
  // Flutter
  if (fp.hasFile('pubspec.yaml')) {
    const pubspec = fp.readFile('pubspec.yaml') || '';
    if (pubspec.includes('flutter:')) {
      return {
        platform: 'mobile_flutter',
        language: 'dart',
        primaryFramework: 'flutter',
        packageManager: 'unknown',
        buildCommand: 'flutter build apk',
        devCommand: 'flutter run',
        testFramework: 'flutter_test',
        testCommand: 'flutter test',
        mobileTarget: 'both',
        detectionNotes: ['pubspec.yaml with flutter -> Flutter project']
      };
    }
  }

  // Android Native (Gradle)
  if (fp.hasFile('build.gradle') || fp.hasFile('build.gradle.kts')) {
    const gradle = fp.readFile('build.gradle') || fp.readFile('build.gradle.kts') || '';
    if (gradle.includes('com.android.application') || gradle.includes('android') || fp.hasDir('app/src/main')) {
      return {
        platform: 'mobile_android_native',
        language: fp.hasFile('build.gradle.kts') || fp.hasDir('src/main/kotlin') ? 'kotlin' : 'java',
        packageManager: 'gradle',
        buildCommand: './gradlew assembleDebug',
        testCommand: './gradlew test',
        testFramework: 'junit',
        mobileTarget: 'android',
        detectionNotes: ['build.gradle with android plugin -> Android native project']
      };
    }
    // Non-Android Gradle project (Spring Boot, plain Java/Kotlin, etc.)
    return {
      platform: 'web_backend',
      language: fp.hasFile('build.gradle.kts') || fp.hasDir('src/main/kotlin') ? 'kotlin' : 'java',
      packageManager: 'gradle',
      buildCommand: './gradlew build',
      testCommand: './gradlew test',
      testFramework: 'junit',
      detectionNotes: ['build.gradle found -> Gradle/JVM project']
    };
  }

  // iOS Native
  if (fp.hasFile('Package.swift') || fp.hasFile('Podfile')) {
    return {
      platform: 'mobile_ios_native',
      language: 'swift',
      buildCommand: 'xcodebuild',
      testCommand: 'xcodebuild test',
      testFramework: 'xcode_test',
      mobileTarget: 'ios',
      detectionNotes: ['Xcode project files -> iOS native project']
    };
  }

  // Maven
  if (fp.hasFile('pom.xml')) {
    const mvnw = fp.hasFile('mvnw') ? './mvnw' : 'mvn';
    return {
      platform: 'web_backend',
      language: 'java',
      packageManager: 'maven',
      buildCommand: `${mvnw} compile`,
      testCommand: `${mvnw} test`,
      testFramework: 'junit',
      detectionNotes: ['pom.xml found -> Maven/Java project']
    };
  }

  return {};
}

function detectGoProject(fp: FileFingerprint): Partial<ProjectProfile> {
  if (!fp.hasFile('go.mod')) return {};
  const goMod = fp.readFile('go.mod') || '';

  const hasGoDep = (name: string) => goMod.includes(name);

  let framework: Framework = 'none';
  if (hasGoDep('github.com/gin-gonic/gin')) framework = 'gin';
  else if (hasGoDep('github.com/gofiber/fiber')) framework = 'fiber';
  else if (hasGoDep('github.com/labstack/echo')) framework = 'echo';

  return {
    language: 'go',
    primaryFramework: framework,
    platform: 'web_backend',
    packageManager: 'go_modules',
    buildCommand: 'go build ./...',
    testCommand: 'go test ./...',
    testFramework: 'go_test',
    devCommand: 'go run main.go',
    detectionNotes: ['go.mod found -> Go project']
  };
}

function detectRustProject(fp: FileFingerprint): Partial<ProjectProfile> {
  if (!fp.hasFile('Cargo.toml')) return {};
  return {
    language: 'rust',
    packageManager: 'cargo',
    buildCommand: 'cargo build --release',
    testCommand: 'cargo test',
    devCommand: 'cargo run',
    detectionNotes: ['Cargo.toml found -> Rust project']
  };
}

// ─────────────────────────────────────────────
// LAYER 5: CLAUDE DEEP ANALYSIS
// ─────────────────────────────────────────────

export async function deepAnalyzeWithClaude(
  repoPath: string,
  initialProfile: Partial<ProjectProfile>,
  log: Logger
): Promise<string> {
  const prompt = `You are analyzing a software project to build a complete understanding before fixing a bug in it.

INITIAL DETECTION RESULTS:
Platform: ${initialProfile.platform}
Language: ${initialProfile.language}
Framework: ${initialProfile.primaryFramework}
Package Manager: ${initialProfile.packageManager}
Database: ${initialProfile.databases?.join(', ') || 'none detected'}

Your job: Explore the repository deeply and provide:

1. ARCHITECTURE OVERVIEW
   - How is the code organized? What is the main pattern (MVC, Clean Architecture, Feature-based, etc.)?
   - What are the main modules/packages and what does each do?
   - How does data flow through the application?

2. CONVENTIONS & PATTERNS
   - What naming conventions are used? (camelCase, snake_case, PascalCase)
   - How are errors handled in this codebase?
   - How are API calls made?
   - Are there custom hooks, utilities, or base classes that should always be used?

3. CRITICAL FILES
   - What are the most important files every developer must know?
   - Where are the types/interfaces defined?
   - Where is the routing defined?
   - Where are constants and configuration values?

4. TESTING PATTERNS
   - How are tests structured?
   - What is mocked vs real in tests?

5. BUG-PRONE AREAS
   - Based on code structure, what areas look complex or risky?

Provide this as a structured analysis that a developer new to this codebase would read. Be specific — reference actual file paths and function names you find.`;

  try {
    const result = await callClaude(prompt, log, {
      cwd: repoPath,
      timeoutMs: 180_000, // 3 minutes for deep analysis
    });
    return result;
  } catch (err: any) {
    log.warn({ err: err.message }, 'Deep analysis failed, continuing without it');
    return '';
  }
}

// ─────────────────────────────────────────────
// MAIN ENTRY POINT
// ─────────────────────────────────────────────

export async function analyzeProject(repoPath: string): Promise<ProjectProfile> {
  const fp = buildFingerprint(repoPath);

  // Run all detectors
  const jsProfile     = detectFromPackageJson(fp);
  const pyProfile     = detectPythonProject(fp);
  const mobileProfile = detectMobileNative(fp);
  const goProfile     = detectGoProject(fp);
  const rustProfile   = detectRustProject(fp);

  // Merge — most specific wins (mobile/native > python > js)
  const merged: Partial<ProjectProfile> = {
    ...jsProfile,
    ...pyProfile,
    ...goProfile,
    ...rustProfile,
    // Mobile/native overrides last since it's most specific
    ...mobileProfile,
    detectionNotes: [
      ...(jsProfile.detectionNotes || []),
      ...(pyProfile.detectionNotes || []),
      ...(mobileProfile.detectionNotes || []),
      ...(goProfile.detectionNotes || []),
      ...(rustProfile.detectionNotes || []),
    ]
  };

  // Fill defaults for anything still unknown
  const defaults: ProjectProfile = {
    platform:            'unknown',
    language:            'unknown',
    primaryFramework:    'unknown',
    secondaryFrameworks: [],
    packageManager:      'unknown',
    testFramework:       'unknown',
    testCommand:         '',
    testDirectory:       'tests',
    hasE2ETests:         false,
    buildCommand:        '',
    buildOutputDir:      'dist',
    devCommand:          '',
    hasBuildStep:        false,
    databases:           [],
    hasORM:              false,
    hasMigrations:       false,
    deploymentTargets:   [],
    hasDocker:           fp.hasFile('Dockerfile'),
    hasCICD:             false,
    isMonorepo:          false,
    srcDirectory:        'src',
    entryPoint:          '',
    hasLinter:           false,
    hasFormatter:        false,
    hasTypeChecking:     false,
    strictMode:          false,
    detectionConfidence: 0,
    detectionNotes:      [],
    rawFingerprint:      fp.configFiles,
    projectName:         'unknown',
    projectDescription:  '',
  };

  const profile: ProjectProfile = { ...defaults, ...merged };

  // Calculate confidence score
  let confidence = 0;
  if (profile.platform !== 'unknown')         confidence += 25;
  if (profile.language !== 'unknown')          confidence += 20;
  if (profile.primaryFramework !== 'unknown')  confidence += 20;
  if (profile.testFramework !== 'unknown')     confidence += 10;
  if (profile.packageManager !== 'unknown')    confidence += 10;
  if (profile.databases.length > 0)            confidence += 5;
  if (profile.deploymentTargets.length > 0)    confidence += 5;
  if (profile.hasCICD)                         confidence += 5;
  profile.detectionConfidence = confidence;

  return profile;
}

// ─────────────────────────────────────────────
// BUILD CLAUDE PROMPT WITH PROJECT CONTEXT
// ─────────────────────────────────────────────

export function buildContextualPrompt(
  issueText: string,
  profile: ProjectProfile,
  deepAnalysis: string = '',
): string {
  const sections: string[] = [];

  sections.push(`PROJECT INTELLIGENCE REPORT
===========================

PLATFORM:        ${profile.platform}
LANGUAGE:        ${profile.language}
FRAMEWORK:       ${profile.primaryFramework}`);

  if (profile.secondaryFrameworks.length > 0) {
    sections.push(`ALSO USES:       ${profile.secondaryFrameworks.join(', ')}`);
  }
  sections.push(`PACKAGE MANAGER: ${profile.packageManager}`);

  if (profile.databases.length > 0)  sections.push(`DATABASES:       ${profile.databases.join(', ')}`);
  if (profile.hasORM)                sections.push(`ORM:             ${profile.ormType}`);
  if (profile.stateManagement)       sections.push(`STATE:           ${profile.stateManagement}`);
  if (profile.apiStyle)              sections.push(`API STYLE:       ${profile.apiStyle}`);
  if (profile.isMonorepo)            sections.push(`MONOREPO:        ${profile.monorepoTool}`);
  if (profile.mobileTarget)          sections.push(`MOBILE TARGET:   ${profile.mobileTarget}`);

  sections.push(`
COMMANDS:
  Build:   ${profile.buildCommand || '(none)'}
  Dev:     ${profile.devCommand || '(none)'}
  Test:    ${profile.testCommand || '(none)'}${profile.hasMigrations ? `\n  Migrate: ${profile.migrationCommand}` : ''}

STRUCTURE:
  Source:  ${profile.srcDirectory}/
  Entry:   ${profile.entryPoint || '(auto-detect)'}
  Tests:   ${profile.testDirectory}/
  Output:  ${profile.buildOutputDir}/

CODE QUALITY:
  TypeScript strict: ${profile.strictMode ? 'YES' : 'NO'}
  Linter: ${profile.linterType || 'none'}
  Formatter: ${profile.formatterType || 'none'}

DETECTION CONFIDENCE: ${profile.detectionConfidence}%`);

  if (deepAnalysis) {
    sections.push(`
ARCHITECTURAL ANALYSIS
======================
${deepAnalysis}`);
  }

  sections.push(`
BUG TO FIX
==========
${issueText}

FIXING INSTRUCTIONS (PLATFORM-SPECIFIC)
========================================
${getPlatformInstructions(profile)}

GENERAL RULES:
1. Follow the existing code patterns in this codebase exactly
2. Use ${profile.packageManager} (not npm/yarn/pip interchangeably)
3. After fixing, run: ${profile.testCommand || 'the project test command'}
${profile.hasMigrations ? `4. If you changed database models, run: ${profile.migrationCommand}` : ''}
5. Do not change code style, formatting, or unrelated logic
6. Match the ${profile.hasFormatter ? profile.formatterType : 'existing'} formatting style

Respond ONLY in valid JSON — no markdown, no explanation outside the JSON:
{
  "success": true,
  "filesChanged": ["relative/path/to/file"],
  "summary": "Root cause + what changed + why",
  "testsRun": true,
  "testsPassed": true
}

If unable to complete the task:
{
  "success": false,
  "filesChanged": [],
  "summary": "",
  "testsRun": false,
  "testsPassed": false,
  "error": "Specific reason: what you tried, what blocked you"
}`);

  return sections.join('\n');
}

function getPlatformInstructions(profile: ProjectProfile): string {
  const instructions: Record<Platform, string> = {
    web_frontend: `- This is a frontend web application
- Changes are in ${profile.srcDirectory}/ -- likely components, hooks, or utilities
- Use ${profile.stateManagement || 'local state'} for state management
${profile.primaryFramework === 'nextjs' ? '- This is Next.js -- be aware of SSR vs CSR, use correct data fetching patterns' : ''}
${profile.primaryFramework === 'vue' || profile.primaryFramework === 'nuxt' ? '- Use Vue Composition API patterns if already used in codebase' : ''}
- Do not break routing`,

    web_backend: `- This is a backend API service
- Focus on: routes, controllers, services, middleware, models
${profile.hasORM ? `- Database changes must go through ${profile.ormType} -- no raw SQL unless already used` : ''}
${profile.hasMigrations ? '- If you change database schema, a migration is required' : ''}
- Preserve existing error handling patterns
- Do not break existing API contracts (request/response shapes)
${profile.apiStyle === 'graphql' ? '- This uses GraphQL -- changes to resolvers must match schema' : ''}
${profile.apiStyle === 'trpc' ? '- This uses tRPC -- maintain type safety in router definitions' : ''}`,

    web_fullstack: `- This is a fullstack application (frontend + backend in one repo)
- Identify whether the bug is in: client code, server code, or shared code
${profile.primaryFramework === 'nextjs' ? '- Next.js: API routes are in pages/api/ or app/api/, client code is in components/' : ''}
${profile.primaryFramework === 'remix' ? '- Remix: loaders/actions are server-side, component code is client-side' : ''}
- Changes that affect the API contract must update both client and server`,

    mobile_react_native: `- This is a React Native mobile application
${profile.primaryFramework === 'expo' ? '- Expo project -- use Expo SDK APIs, not bare React Native APIs' : '- Bare React Native -- native modules may be involved'}
- Target platforms: ${profile.mobileTarget || 'iOS and Android'}
- Be careful with: platform-specific code (Platform.OS checks), navigation, native modules
- Do not add new native dependencies -- they require rebuilding the native app
- UI components: use React Native core components, not web HTML elements`,

    mobile_flutter: `- This is a Flutter application written in Dart
- Use Flutter/Dart idioms -- not JavaScript patterns
- State management: check pubspec.yaml for provider/bloc/riverpod/getx
- Platform channels: if touching platform-specific code, both iOS and Android may need changes
- Run: flutter analyze before and after changes`,

    mobile_android_native: `- This is a native Android application
- Language: ${profile.language === 'kotlin' ? 'Kotlin' : 'Java'}
- Follow Android architecture patterns (MVVM, Clean Architecture if present)
- Use Android SDK APIs correctly -- check minimum SDK version
- Do not break the manifest or Gradle configuration`,

    mobile_ios_native: `- This is a native iOS application written in Swift
- Follow iOS/UIKit or SwiftUI patterns used in this codebase
- Be careful with: memory management, threading (use DispatchQueue correctly)
- Do not break the Xcode project configuration or Info.plist`,

    desktop_electron: `- This is an Electron desktop application
- Has TWO processes: main (Node.js) and renderer (browser)
- IPC communication between processes via ipcMain/ipcRenderer
- Be careful about which process the bug is in
- Security: be careful with nodeIntegration and contextIsolation settings`,

    desktop_tauri: `- This is a Tauri desktop application
- Frontend: web technologies (likely ${profile.primaryFramework})
- Backend: Rust (in src-tauri/)
- Commands bridge frontend to Rust backend -- check invoke() calls`,

    cli_tool: `- This is a CLI tool
- Focus on: command parsing, input validation, output formatting
- Do not break existing command signatures or flags
- Test with actual CLI invocation, not just unit tests`,

    library_npm: `- This is an NPM library/package
- Public API changes are BREAKING CHANGES -- avoid them
- Exports in package.json main/module/exports must remain stable
- Types in index.d.ts are part of the public contract`,

    library_python: `- This is a Python library/package
- Public API changes are BREAKING CHANGES -- avoid them
- __init__.py exports define the public contract
- Maintain backwards compatibility`,

    monorepo: `- This is a monorepo managed by ${profile.monorepoTool}
- First identify WHICH workspace/package contains the bug
- Changes in shared packages may affect multiple apps -- check dependents
- Run tests for affected workspaces only
${profile.monorepoTool === 'turborepo' ? '- Use turbo run test --filter=affected' : ''}`,

    unknown: `- Project type could not be fully determined (confidence: ${profile.detectionConfidence}%)
- Explore the repository structure carefully before making changes
- Identify the main entry point and work outward from there`
  };

  return instructions[profile.platform] || instructions.unknown;
}

// ─────────────────────────────────────────────
// FORMAT PROJECT PROFILE FOR WHATSAPP MESSAGE
// ─────────────────────────────────────────────

export function formatProfileForUser(profile: ProjectProfile): string {
  const parts = [
    `*Project detected:*`,
    `  Platform: *${profile.platform.replace(/_/g, ' ')}*`,
    `  Framework: *${profile.primaryFramework}*`,
    `  Language: *${profile.language}*`,
    `  Package Manager: *${profile.packageManager}*`,
  ];

  if (profile.databases.length > 0) {
    parts.push(`  Database: ${profile.databases.join(', ')}`);
  }
  if (profile.testFramework !== 'unknown') {
    parts.push(`  Tests: ${profile.testFramework}`);
  }
  if (profile.isMonorepo) {
    parts.push(`  Monorepo: ${profile.monorepoTool}`);
  }

  parts.push(`  Confidence: *${profile.detectionConfidence}%*`);

  return parts.join('\n');
}
