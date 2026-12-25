#!/usr/bin/env node
/**
 * migration-parity CLI — Zero-dependency AST parity engine & crash-safe module state machine.
 * Reuses `typescript` from the target project's node_modules (or PARITY_TS_PATH).
 *
 * Subcommands:
 *   init [--legacy ../legacy-ref/src] [--new src] [--since <rev>] [--round1-fixed]
 *   adopt [--round1-fixed]
 *   verify-map [--strict-new]
 *   status [--apply]
 *   next [--json] [--dry-run]
 *   dirty-check [--json]
 *   audit <module>
 *   diagnose <module> --input <json-or-jsonl-file>
 *   verify-diagnosis <module>
 *   run-tests <module> (--cmd '<command>' | -- <argv...>)
 *   start-fix <module>
 *   mark-fixed <module> [--commit <sha>]
 *   recheck <module>
 *   mark-verified <module> [--ack-new '<reason>'] [--diff-id <DIFF-xxx>] [--test-receipt <path>]
 *   reopen <module> --reason '<text>'
 *   quarantine <module> --reason '<text>' [--permanent|--auth-blocked]
 *   restore-patch <module> [--force]
 *   retry <module|--all-blocked> [--exclude a,b]
 *   unblock-plan [--json]
 *   sync-legacy [--from <rev>]
 *   preflight [--module <name>] [--stack react|vue|openwc|all] [--json]
 *   e2e-init [--dir ../parity-e2e] [--channel chrome|msedge] [--old-url http://localhost:3000] [--new-url http://localhost:5173] [--allow-inside-repo] [--allow-remote-url] [--refresh-auth-profile] [--force]
 *   e2e-run [--dir ../parity-e2e] [--channel chrome|msedge] [--old-url http://localhost:3000] [--new-url http://localhost:5173] [--mode all|auth|record|verify] [--auth-required] [--no-install] [--no-autostart] [--reuse-running] [--allow-inside-repo] [--allow-remote-url] [--refresh-auth-profile] [--allow-stale-golden] [--allow-real-writes] [--old-cmd '<cmd>'] [--new-cmd '<cmd>'] [--headed] [--json]
 *   report
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  SOURCE_EXT_RE,
  ensureDir,
  readJson,
  writeJson,
  sha1Short,
  tryGit,
  execGit,
  requireGit,
  toPosixRel,
  collectAllSourceFiles,
  loadTypeScript,
  detectCommitConvention,
  getDirtyWorkspaceFiles,
  ensureToolDirGitignore,
  appendJsonl,
  readJsonl
} from './lib/fs-git.mjs';
import * as vueSfc from './lib/vue-sfc.mjs';
import { extractOpenWcTemplateDecisions, extractOpenWcEffects, scanOpenWcPreflight } from './lib/openwc-ast.mjs';
import { detectStack } from './lib/stack-detect.mjs';
import { assertNoNeutralityTermsInGit } from './lib/neutrality-terms.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

const CWD = process.cwd();
const PARITY_DIR = path.join(CWD, '.parity');
const CONFIG_PATH = path.join(PARITY_DIR, 'config.json');
const RULES_PATH = path.join(PARITY_DIR, 'project-rules.json');
const MODULES_PATH = path.join(PARITY_DIR, 'modules.json');
const STATE_PATH = path.join(PARITY_DIR, 'state.json');
const LEDGER_PATH = path.join(PARITY_DIR, 'ledger.json');
const BLOCKED_REPORT_PATH = path.join(PARITY_DIR, 'blocked-report.md');
const HISTORY_PATH = path.join(PARITY_DIR, 'history.jsonl');
const SUMMARY_REPORT_PATH = path.join(PARITY_DIR, 'SUMMARY.md');
const QUARANTINE_DIR = path.join(PARITY_DIR, 'quarantine');
const ALLOWED_DIFFS_PATH = path.join(PARITY_DIR, 'allowed-diffs.md');

const DEFAULT_RULES = {
  adapted: false,
  apiUrlRegex: '^(\\/api\\/|\\/v\\d+\\/|https?:\\/\\/)',
  httpCalleeRegex: '^(axios|fetch|request|http|service|\\$http)(\\.(get|post|put|delete|patch))?$|\\.(post|put|delete|patch)$',
  uiFeedbackCalleeRegex: '^(message|notification|toast|Modal)\\.(error|warn|warning|success|info|confirm)$|^(alert|confirm)$',
  stripUrlPrefixes: [],
  authRoutePatterns: ['/login', '/signin', '/oauth', '/callback', '/auth/callback', '/sso']
};

const STOPWORDS = new Set([
  'this', 'state', 'props', 'prevprops', 'nextprops', 'prevstate', 'data', 'res', 'resp',
  'result', 'item', 'row', 'val', 'value', 'e', 'err', 'error', 'event', 'index', 'idx',
  'key', 'list', 'arr', 'obj', 'true', 'false', 'null', 'undefined', 'length', 'includes',
  'indexof', 'map', 'filter', 'find', 'some', 'every', 'keys', 'object', 'array', 'number',
  'string', 'boolean', 'math', 'json', 'console', 'window', 'document', 'current', 'dispatch',
  'get', 'set', 'has', 'then', 'catch'
]);

function appendHistory(action, details = {}) {
  appendJsonl(HISTORY_PATH, action, details);
}

function readHistory() {
  return readJsonl(HISTORY_PATH);
}

const VALID_VERDICTS = new Set(['MISSING', 'EXTRA', 'EQUIVALENT', 'ALLOWED_DIFF']);

const BOOLEAN_FLAGS = new Set([
  'json',
  'round1-fixed',
  'permanent',
  'auth-blocked',
  'all-blocked',
  'strict-new',
  'force',
  'auth-required',
  'no-install',
  'no-autostart',
  'headed',
  'dry-run',
  'apply',
  'allow-inside-repo',
  'allow-remote-url',
  'refresh-auth-profile',
  'reuse-running',
  'allow-stale-golden',
  'allow-real-writes'
]);

const VALUE_FLAGS = new Set([
  'legacy',
  'new',
  'since',
  'input',
  'commit',
  'reason',
  'exclude',
  'from',
  'ack-new',
  'module',
  'dir',
  'channel',
  'old-url',
  'new-url',
  'mode',
  'old-cmd',
  'new-cmd',
  'stack',
  'test-receipt',
  'diff-id',
  'cmd'
]);

function makeCliError(message, exitCode = 1) {
  const err = new Error(message);
  err.exitCode = exitCode;
  return err;
}

function parseCliArgs(argv) {
  const positional = [];
  const flags = {};
  let passthrough = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      passthrough = argv.slice(i + 1);
      break;
    }
    if (a.startsWith('--')) {
      const raw = a.slice(2);
      const eqIdx = raw.indexOf('=');
      const name = eqIdx !== -1 ? raw.slice(0, eqIdx) : raw;
      if (!BOOLEAN_FLAGS.has(name) && !VALUE_FLAGS.has(name)) {
        throw makeCliError(`未知参数: --${name}`, 1);
      }
      if (eqIdx !== -1) {
        if (BOOLEAN_FLAGS.has(name)) {
          throw makeCliError(`布尔参数不接受赋值: --${name}`, 1);
        }
        flags[name] = raw.slice(eqIdx + 1);
      } else if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = true;
      } else {
        if (i + 1 >= argv.length) {
          throw makeCliError(`参数 --${name} 缺少值`, 1);
        }
        flags[name] = argv[++i];
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd: positional[0], arg1: positional[1], flags, passthrough };
}

function collectSourceFiles(entryPath) {
  return collectAllSourceFiles(entryPath, { cwd: CWD, includeVue: true });
}

function detectEnvironment(flags = {}) {
  const legacyRoot = flags.legacy || (fs.existsSync(path.resolve(CWD, '../legacy-ref/src')) ? '../legacy-ref/src' : '../legacy-ref');
  const newRoot = flags.new || 'src';
  const pkgPath = path.resolve(CWD, 'package.json');
  const pkg = fs.existsSync(pkgPath) ? readJson(pkgPath, {}) : {};
  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const scripts = pkg.scripts || {};

  let unitFramework = 'none';
  let unitRunCmd = null;
  if (
    allDeps['@web/test-runner'] ||
    fs.existsSync(path.resolve(CWD, 'web-test-runner.config.mjs')) ||
    fs.existsSync(path.resolve(CWD, 'web-test-runner.config.js')) ||
    (scripts.test && /web-test-runner|\bwtr\b/.test(scripts.test))
  ) {
    unitFramework = 'web-test-runner';
    unitRunCmd = 'npx web-test-runner';
  } else if (allDeps.vitest || (scripts.test && scripts.test.includes('vitest'))) {
    unitFramework = 'vitest';
    unitRunCmd = 'npx vitest run';
  } else if (allDeps.jest || allDeps['react-scripts'] || (scripts.test && scripts.test.includes('jest'))) {
    unitFramework = 'jest';
    unitRunCmd = 'npx jest';
  } else if (scripts.test) {
    unitFramework = 'npm-test';
    unitRunCmd = 'npm test --';
  }

  let sinceRev = flags.since || null;
  let lastLegacyHead = null;
  if (fs.existsSync(path.resolve(CWD, legacyRoot))) {
    const legacyHead = tryGit(['rev-parse', 'HEAD'], path.resolve(CWD, legacyRoot));
    if (legacyHead) {
      lastLegacyHead = legacyHead;
      if (!sinceRev) {
        sinceRev = tryGit(['merge-base', 'HEAD', legacyHead], CWD) || null;
      }
    }
  }

  return {
    legacyRoot,
    newRoot,
    sinceRev,
    lastLegacyHead,
    unitTest: { framework: unitFramework, runCmd: unitRunCmd },
    buildCmd: scripts.build ? 'npm run build' : null,
    typecheckCmd: allDeps.typescript ? 'npx tsc --noEmit' : null,
    playwrightVersion: allDeps['@playwright/test'] || allDeps.playwright || null
  };
}

function getLegacyHead(config) {
  if (!config || !config.legacyRoot) return null;
  const absLegacy = path.resolve(CWD, config.legacyRoot);
  if (!fs.existsSync(absLegacy)) return null;
  return tryGit(['rev-parse', 'HEAD'], absLegacy) || null;
}

function formatDiffWithTruncation(rawDiff, maxChars, cmdBuilder) {
  if (!rawDiff) return { patch: '', truncated: false, truncatedFiles: [], commands: [] };
  if (rawDiff.length <= maxChars) {
    return { patch: rawDiff, truncated: false, truncatedFiles: [], commands: [] };
  }
  const chunks = rawDiff.split(/(?=^diff --git )/m).filter((c) => c.length > 0);
  if (chunks.length <= 1) {
    const headerMatch = rawDiff.match(/^diff --git a\/.+ b\/(.+)$/m);
    const file = headerMatch ? headerMatch[1].trim() : null;
    const truncatedFiles = file ? [file] : [];
    const commands = file && cmdBuilder ? [cmdBuilder(file)] : [];
    const suffix = commands.length
      ? `\n... (diff 已超过 ${maxChars} 字符被截断，请运行以下命令查看全量：\n  ${commands.join('\n  ')}\n)`
      : `\n... (diff 已超过 ${maxChars} 字符被截断，请按文件运行 git diff 查看全量)`;
    return {
      patch: rawDiff.slice(0, maxChars) + suffix,
      truncated: true,
      truncatedFiles,
      commands
    };
  }

  let used = 0;
  const keptChunks = [];
  const truncatedFiles = [];
  for (const chunk of chunks) {
    const headerMatch = chunk.match(/^diff --git a\/.+ b\/(.+)$/m);
    const file = headerMatch ? headerMatch[1].trim() : '(unknown)';
    if (keptChunks.length === 0 && chunk.length > maxChars) {
      keptChunks.push(chunk.slice(0, maxChars));
      truncatedFiles.push(file);
      used = maxChars;
      continue;
    }
    if (truncatedFiles.length === 0 && used + chunk.length <= maxChars) {
      keptChunks.push(chunk);
      used += chunk.length;
    } else {
      truncatedFiles.push(file);
    }
  }
  const commands = cmdBuilder ? truncatedFiles.map((f) => cmdBuilder(f)) : [];
  const suffix =
    `\n... (diff 总长 ${rawDiff.length} 字符超出 ${maxChars} 上限，已省略/截断 ${truncatedFiles.length} 个文件：` +
    `${truncatedFiles.join(', ')}\n请逐文件补读：\n  ${commands.join('\n  ')}\n)`;
  return {
    patch: keptChunks.join('') + suffix,
    truncated: true,
    truncatedFiles,
    commands
  };
}

function getLegacyGitDiffForPaths(config, fromRev, toRev, oldPaths) {
  if (!config || !fromRev || !toRev || !oldPaths?.length) {
    return { patch: '', truncated: false, truncatedFiles: [], commands: [] };
  }
  const absLegacy = path.resolve(CWD, config.legacyRoot);
  if (!fs.existsSync(absLegacy)) {
    return { patch: '', truncated: false, truncatedFiles: [], commands: [] };
  }
  const legacyGitRoot = tryGit(['rev-parse', '--show-toplevel'], absLegacy);
  if (!legacyGitRoot) {
    return { patch: '', truncated: false, truncatedFiles: [], commands: [] };
  }
  const uniqueRelPaths = [
    ...new Set(
      oldPaths
        .map((op) => path.relative(legacyGitRoot, path.resolve(CWD, op)))
        .filter((rel) => rel && !rel.startsWith('..'))
    )
  ];
  if (!uniqueRelPaths.length) {
    return { patch: '', truncated: false, truncatedFiles: [], commands: [] };
  }
  const raw = tryGit(['diff', `${fromRev}..${toRev}`, '--', ...uniqueRelPaths], legacyGitRoot) || '';
  return formatDiffWithTruncation(
    raw,
    24000,
    (file) => `git -C ${config.legacyRoot} diff ${fromRev.slice(0, 7)}..${toRev.slice(0, 7)} -- ${file}`
  );
}

function syncLegacyUpstream(config, modulesDoc, state, explicitFromRev = null, opts = {}) {
  const dryRun = Boolean(opts.dryRun);
  const currentLegacyHead = getLegacyHead(config);
  if (!currentLegacyHead) return { synced: false, reason: 'legacy_git_unavailable' };

  if (!explicitFromRev && !config.lastLegacyHead) {
    if (!dryRun) {
      config.lastLegacyHead = currentLegacyHead;
      writeJson(CONFIG_PATH, config);
    }
    return { synced: false, initializedBaseline: !dryRun, pendingBaselineInit: dryRun, legacyHead: currentLegacyHead };
  }

  const fromRev = explicitFromRev || state.activeLegacySync?.fromRev || config.lastLegacyHead;
  const alreadyTrackedTo = state.activeLegacySync?.toRev || config.lastLegacyHead;
  if (!explicitFromRev && currentLegacyHead === alreadyTrackedTo) {
    return { synced: false, upToDate: true, legacyHead: currentLegacyHead };
  }

  const absLegacy = path.resolve(CWD, config.legacyRoot);
  const legacyGitRoot = tryGit(['rev-parse', '--show-toplevel'], absLegacy);
  if (!legacyGitRoot) return { synced: false, reason: 'legacy_git_root_missing' };

  const diffBase = explicitFromRev || alreadyTrackedTo;
  const nameStatus = tryGit(['diff', '--name-status', `${diffBase}..${currentLegacyHead}`], legacyGitRoot) || '';
  const changedAbsFiles = [];
  const deletedAbsFiles = [];
  const changedRelSet = new Set();
  const deletedRelSet = new Set();

  for (const rawLine of nameStatus.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('\t');
    const status = parts[0] || '';
    const relA = parts[1];
    const relB = parts[2];
    if (status.startsWith('D') && relA) {
      deletedAbsFiles.push(path.resolve(legacyGitRoot, relA));
      deletedRelSet.add(relA);
    } else if (status.startsWith('R') && relA && relB) {
      deletedAbsFiles.push(path.resolve(legacyGitRoot, relA));
      deletedRelSet.add(relA);
      changedAbsFiles.push(path.resolve(legacyGitRoot, relB));
      changedRelSet.add(relB);
    } else if (relA) {
      changedAbsFiles.push(path.resolve(legacyGitRoot, relA));
      changedRelSet.add(relA);
    }
  }

  const allTouchedAbs = [...changedAbsFiles, ...deletedAbsFiles];
  const affectedModules = [];
  for (const mod of modulesDoc.modules || []) {
    const matchesOldPaths = (absFile) =>
      (mod.oldPaths || []).some((op) => {
        const absOp = path.resolve(CWD, op);
        return absFile === absOp || absFile.startsWith(absOp + path.sep);
      });
    const hit = allTouchedAbs.some(matchesOldPaths);
    if (!hit) continue;
    const moduleDeletedOldPaths = deletedAbsFiles
      .filter(matchesOldPaths)
      .map((absFile) => toPosixRel(CWD, absFile));
    affectedModules.push(mod.name);
    if (!dryRun) {
      const prev = state.modules[mod.name] || {};
      const nextModState = {
        ...prev,
        status: 'PENDING',
        reopenAttempts: 0,
        quarantineCount: 0,
        baseHeadBeforeFix: null,
        lastFixRange: null,
        preFixDirtyFiles: null,
        legacyDeltaRange: { fromRev, toRev: currentLegacyHead },
        lastUpdated: new Date().toISOString()
      };
      if (moduleDeletedOldPaths.length > 0) {
        nextModState.legacyDeletedOldFiles = [
          ...new Set([...(prev.legacyDeletedOldFiles || []), ...moduleDeletedOldPaths])
        ];
      } else {
        delete nextModState.legacyDeletedOldFiles;
      }
      state.modules[mod.name] = nextModState;
      const diagJsonl = path.join(PARITY_DIR, 'diagnosis', `${mod.name}.jsonl`);
      const activeAudit = path.join(PARITY_DIR, 'snapshots', `${mod.name}-active-audit.json`);
      if (fs.existsSync(diagJsonl)) fs.rmSync(diagJsonl, { force: true });
      if (fs.existsSync(activeAudit)) fs.rmSync(activeAudit, { force: true });
    }
  }

  const cov = computeCoverage(config, modulesDoc);
  const changedFiles = [...changedRelSet].sort();
  const deletedFiles = [...deletedRelSet].sort();

  if (affectedModules.length === 0 && cov.uncoveredLegacy.length === 0 && cov.invalidPaths.length === 0) {
    if (!dryRun) {
      config.lastLegacyHead = currentLegacyHead;
      writeJson(CONFIG_PATH, config);
      appendHistory('LEGACY_SYNC_NOOP', { fromRev, toRev: currentLegacyHead, changedFilesCount: changedFiles.length });
    }
    return { synced: true, dryRun, affectedModules: [], changedFiles, deletedFiles, fromRev, toRev: currentLegacyHead };
  }

  if (!dryRun) {
    const prevSync = state.activeLegacySync || {};
    state.activeLegacySync = {
      fromRev,
      toRev: currentLegacyHead,
      changedFiles: [...new Set([...(prevSync.changedFiles || []), ...changedFiles])],
      deletedFiles: [...new Set([...(prevSync.deletedFiles || []), ...deletedFiles])],
      affectedModules: [...new Set([...(prevSync.affectedModules || []), ...affectedModules])],
      updatedAt: new Date().toISOString()
    };
    writeJson(STATE_PATH, state);
    appendHistory('LEGACY_UPSTREAM_SYNCED', {
      fromRev,
      toRev: currentLegacyHead,
      affectedModules,
      changedFilesCount: changedFiles.length,
      deletedFilesCount: deletedFiles.length,
      uncoveredLegacyCount: cov.uncoveredLegacy.length
    });
  }
  return {
    synced: true,
    dryRun,
    fromRev,
    toRev: currentLegacyHead,
    affectedModules,
    changedFiles,
    deletedFiles,
    uncoveredLegacyCount: cov.uncoveredLegacy.length,
    invalidPathsCount: cov.invalidPaths.length
  };
}

// ============================================================================
// AST Scanning & Line-Independent Semantic Fingerprinting
// ============================================================================

function normalizeToken(raw) {
  return raw.replace(/_/g, '').toLowerCase();
}

function getIncrementalLineMap(targetPaths, rev) {
  const map = new Map();
  if (!rev || !targetPaths.length) return map;
  for (const tp of targetPaths) {
    const absTarget = path.resolve(CWD, tp);
    if (!fs.existsSync(absTarget)) continue;
    const cwd = fs.statSync(absTarget).isDirectory() ? absTarget : path.dirname(absTarget);
    const gitRoot = tryGit(['rev-parse', '--show-toplevel'], cwd);
    if (!gitRoot) continue;
    const rel = path.relative(gitRoot, absTarget) || '.';
    const diff = tryGit(['diff', '-U0', `${rev}..HEAD`, '--', rel], gitRoot);
    if (!diff) continue;
    let curFile = null;
    for (const line of diff.split('\n')) {
      if (line.startsWith('+++ b/')) {
        curFile = path.join(gitRoot, line.slice(6).trim());
        if (!map.has(curFile)) map.set(curFile, []);
      } else if (line.startsWith('@@ ') && curFile) {
        const m = line.match(/\+(\d+)(?:,(\d+))?/);
        if (m) {
          const start = Number(m[1]);
          const count = m[2] === undefined ? 1 : Number(m[2]);
          if (count > 0) map.get(curFile).push([start, start + count - 1]);
        }
      }
    }
  }
  return map;
}

function isLineIncremental(incMap, absFile, line) {
  const ranges = incMap.get(absFile);
  return ranges ? ranges.some(([s, e]) => line >= s && line <= e) : false;
}

const urlConstTableCache = new Map();

function evalStaticStringWithMap(ts, node, localMap, fallbackMap = null, depth = 0) {
  if (!node || depth > 4) return null;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) {
    return evalStaticStringWithMap(ts, node.expression, localMap, fallbackMap, depth + 1);
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isIdentifier(node)) {
    if (localMap.has(node.text)) return localMap.get(node.text);
    if (fallbackMap && fallbackMap.has(node.text)) return fallbackMap.get(node.text);
    return null;
  }
  if (ts.isPropertyAccessExpression(node)) {
    const key = node.getText().replace(/\s+/g, '');
    if (localMap.has(key)) return localMap.get(key);
    if (fallbackMap && fallbackMap.has(key)) return fallbackMap.get(key);
    return null;
  }
  if (ts.isElementAccessExpression(node) && node.argumentExpression && ts.isStringLiteral(node.argumentExpression)) {
    const key = `${node.expression.getText().replace(/\s+/g, '')}.${node.argumentExpression.text}`;
    if (localMap.has(key)) return localMap.get(key);
    if (fallbackMap && fallbackMap.has(key)) return fallbackMap.get(key);
    return null;
  }
  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text +
      node.templateSpans
        .map((s) => {
          const v = evalStaticStringWithMap(ts, s.expression, localMap, fallbackMap, depth + 1);
          return `${v !== null ? v : ':param'}${s.literal.text}`;
        })
        .join('')
    ).replace(/(:param)+/g, ':param');
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evalStaticStringWithMap(ts, node.left, localMap, fallbackMap, depth + 1);
    const right = evalStaticStringWithMap(ts, node.right, localMap, fallbackMap, depth + 1);
    if (left === null && right === null) return null;
    return `${left !== null ? left : ':param'}${right !== null ? right : ':param'}`.replace(/(:param)+/g, ':param');
  }
  return null;
}

function buildUrlConstantTable(sideRoot, rules) {
  const absSideRoot = path.resolve(CWD, sideRoot);
  const cacheKey = `${absSideRoot}|${rules.apiUrlRegex}`;
  if (urlConstTableCache.has(cacheKey)) return urlConstTableCache.get(cacheKey);

  const ts = loadTypeScript();
  const apiUrlRe = new RegExp(rules.apiUrlRegex, 'i');
  const constMap = new Map();
  const globalStrings = new Map();
  const files = collectSourceFiles(sideRoot);

  const parsedUnits = [];
  for (const absFile of files) {
    let code = '';
    try {
      code = fs.readFileSync(absFile, 'utf8');
    } catch {
      continue;
    }
    const ext = path.extname(absFile).toLowerCase();
    if (ext === '.vue') {
      const sfc = vueSfc.parseVueSfc(code);
      for (const blk of sfc.scripts) {
        const kind = blk.isTs ? ts.ScriptKind.TS : ts.ScriptKind.JS;
        parsedUnits.push({
          sf: ts.createSourceFile(absFile, blk.content, ts.ScriptTarget.Latest, true, kind),
          localStrings: new Map()
        });
      }
    } else {
      const kind = ext === '.ts' ? ts.ScriptKind.TS : ext === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
      parsedUnits.push({
        sf: ts.createSourceFile(absFile, code, ts.ScriptTarget.Latest, true, kind),
        localStrings: new Map()
      });
    }
  }

  const walkObjectLiteral = (objNode, prefix, localStrings, fallbackMap, depth) => {
    if (depth > 3) return;
    for (const prop of objNode.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const propName =
        ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) || ts.isNumericLiteral(prop.name)
          ? prop.name.text
          : null;
      if (!propName) continue;
      const fullKey = `${prefix}.${propName}`;
      let init = prop.initializer;
      while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init)) init = init.expression;
      if (ts.isObjectLiteralExpression(init)) {
        walkObjectLiteral(init, fullKey, localStrings, fallbackMap, depth + 1);
      } else {
        const val = evalStaticStringWithMap(ts, init, localStrings, fallbackMap);
        if (val !== null) {
          localStrings.set(fullKey, val);
          if (!globalStrings.has(fullKey) || fallbackMap) globalStrings.set(fullKey, val);
          if (apiUrlRe.test(val)) constMap.set(fullKey, val);
        }
      }
    }
  };

  const runPass = (fallbackMap) => {
    for (const { sf, localStrings } of parsedUnits) {
      const visitConst = (node) => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
          const name = node.name.text;
          let init = node.initializer;
          while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init)) init = init.expression;
          if (ts.isObjectLiteralExpression(init)) {
            walkObjectLiteral(init, name, localStrings, fallbackMap, 1);
          } else {
            const val = evalStaticStringWithMap(ts, init, localStrings, fallbackMap);
            if (val !== null) {
              localStrings.set(name, val);
              if (!globalStrings.has(name) || (fallbackMap && val !== ':param' && !val.includes(':param'))) {
                globalStrings.set(name, val);
              }
              if (apiUrlRe.test(val)) constMap.set(name, val);
            }
          }
        } else if (ts.isEnumDeclaration(node) && node.name) {
          const enumName = node.name.text;
          for (const member of node.members) {
            const mName =
              ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) ? member.name.text : null;
            if (!mName || !member.initializer) continue;
            if (ts.isStringLiteral(member.initializer) || ts.isNoSubstitutionTemplateLiteral(member.initializer)) {
              const fullKey = `${enumName}.${mName}`;
              const val = member.initializer.text;
              localStrings.set(fullKey, val);
              globalStrings.set(fullKey, val);
              if (apiUrlRe.test(val)) constMap.set(fullKey, val);
            }
          }
        }
        ts.forEachChild(node, visitConst);
      };
      visitConst(sf);
    }
  };

  // Pass 1: collect literal constants across all files (including .vue <script> blocks)
  runPass(null);
  // Pass 2: resolve references to constants declared in files ordered later
  runPass(globalStrings);

  urlConstTableCache.set(cacheKey, constMap);
  return constMap;
}

function collectConnectedActionNames(ts, sf) {
  const localDecls = new Map();
  const connectedActions = new Set();
  const destructuredConnectedActions = new Set();

  const unwrap = (n) => {
    let cur = n;
    while (cur && (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur))) cur = cur.expression;
    return cur;
  };

  const propNameText = (nameNode) => {
    if (!nameNode) return null;
    if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode)) {
      return nameNode.text;
    }
    return null;
  };

  const collectObjectKeys = (objNode, out) => {
    for (const p of objNode.properties) {
      if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isMethodDeclaration(p)) {
        const k = propNameText(p.name);
        if (k) out.add(k);
      }
    }
  };

  const collectReturnExprs = (body, out) => {
    const walkBody = (n) => {
      if (ts.isReturnStatement(n) && n.expression) {
        out.push(n.expression);
        return;
      }
      if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n)) return;
      ts.forEachChild(n, walkBody);
    };
    if (ts.isBlock(body)) walkBody(body);
    else out.push(body);
  };

  const extractKeysFromMapDispatch = (node, out, depth = 0) => {
    if (!node || depth > 3) return;
    const cur = unwrap(node);
    if (ts.isObjectLiteralExpression(cur)) {
      collectObjectKeys(cur, out);
    } else if (ts.isIdentifier(cur)) {
      const target = localDecls.get(cur.text);
      if (target) extractKeysFromMapDispatch(target, out, depth + 1);
    } else if (ts.isArrowFunction(cur) || ts.isFunctionExpression(cur) || ts.isFunctionDeclaration(cur)) {
      if (!cur.body) return;
      const rets = [];
      collectReturnExprs(cur.body, rets);
      for (const r of rets) {
        const ur = unwrap(r);
        if (ts.isObjectLiteralExpression(ur)) {
          collectObjectKeys(ur, out);
        } else if (ts.isCallExpression(ur)) {
          const cText = ur.expression.getText(sf).replace(/\s+/g, '');
          if (/(^|\.)bindActionCreators$/.test(cText) && ur.arguments.length >= 1) {
            extractKeysFromMapDispatch(ur.arguments[0], out, depth + 1);
          }
        }
      }
    }
  };

  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      localDecls.set(stmt.name.text, stmt);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          localDecls.set(decl.name.text, decl.initializer);
        }
      }
    }
  }

  const findConnects = (node) => {
    if (ts.isCallExpression(node) && node.arguments.length >= 2) {
      const calleeText = node.expression.getText(sf).replace(/\s+/g, '');
      if (/(^|\.)connect$/.test(calleeText)) {
        extractKeysFromMapDispatch(node.arguments[1], connectedActions, 0);
      }
    }
    ts.forEachChild(node, findConnects);
  };
  findConnects(sf);

  if (connectedActions.size > 0) {
    const findDestructured = (node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer
      ) {
        const initText = node.initializer.getText(sf).replace(/\s+/g, '');
        if (/^(?:this\.)?props$/.test(initText)) {
          for (const el of node.name.elements) {
            const origName = propNameText(el.propertyName || el.name);
            const localName = ts.isIdentifier(el.name) ? el.name.text : null;
            if (origName && localName && connectedActions.has(origName)) {
              destructuredConnectedActions.add(localName);
            }
          }
        }
      }
      ts.forEachChild(node, findDestructured);
    };
    findDestructured(sf);
  }

  return { connectedActions, destructuredConnectedActions };
}

function scanPaths(side, targetPaths, sideRoot, rules, incMap = new Map()) {
  const ts = loadTypeScript();
  const absSideRoot = path.resolve(CWD, sideRoot);
  const fileSet = new Set();
  for (const p of targetPaths) {
    for (const f of collectSourceFiles(p)) fileSet.add(f);
  }
  const files = [...fileSet].sort();
  const constMap = buildUrlConstantTable(sideRoot, rules);

  const apiUrlRe = new RegExp(rules.apiUrlRegex, 'i');
  const httpCalleeRe = new RegExp(rules.httpCalleeRegex, 'i');
  const uiFeedbackRe = new RegExp(rules.uiFeedbackCalleeRegex);
  const stripPrefixes = rules.stripUrlPrefixes || [];

  const apis = [];
  const effects = [];
  const decisions = [];
  const occCounter = new Map();

  function nextFingerprint(cat, relFile, scope, kind, normExpr) {
    const base = `${side}|${cat}|${relFile}|${normalizeToken(scope)}|${kind}|${normExpr}`;
    const idx = (occCounter.get(base) || 0) + 1;
    occCounter.set(base, idx);
    return `${cat}:${relFile}:${normalizeToken(scope)}:${kind}:${sha1Short(`${normExpr}#${idx}`)}`;
  }

  function resolveConstRef(node, sf, localStrings) {
    if (ts.isIdentifier(node)) {
      const k = node.text;
      if (localStrings.has(k)) return localStrings.get(k);
      if (constMap.has(k)) return constMap.get(k);
      return null;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const k = node.getText(sf).replace(/\s+/g, '');
      if (localStrings.has(k)) return localStrings.get(k);
      if (constMap.has(k)) return constMap.get(k);
      return null;
    }
    if (ts.isElementAccessExpression(node) && node.argumentExpression && ts.isStringLiteral(node.argumentExpression)) {
      const k = `${node.expression.getText(sf).replace(/\s+/g, '')}.${node.argumentExpression.text}`;
      if (localStrings.has(k)) return localStrings.get(k);
      if (constMap.has(k)) return constMap.get(k);
      return null;
    }
    return null;
  }

  function extractUrlString(node, sf, localStrings, allowConstRef = false) {
    if (!node) return null;
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) {
      return extractUrlString(node.expression, sf, localStrings, allowConstRef);
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isTemplateExpression(node)) {
      return (
        node.head.text +
        node.templateSpans
          .map((s) => {
            const resolved = resolveConstRef(s.expression, sf, localStrings);
            return `${resolved !== null ? resolved : ':param'}${s.literal.text}`;
          })
          .join('')
      ).replace(/(:param)+/g, ':param');
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const flatten = (n) => {
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
          return flatten(n.left) + flatten(n.right);
        }
        if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
        const resolved = resolveConstRef(n, sf, localStrings);
        return resolved !== null ? resolved : ':param';
      };
      return flatten(node).replace(/(:param)+/g, ':param');
    }
    if (allowConstRef) {
      return resolveConstRef(node, sf, localStrings);
    }
    return null;
  }

  function normalizeApiPath(u) {
    let out = u
      .trim()
      .replace(/^https?:\/\/[^/]+/i, '')
      .replace(/^:param(?=\/)/, '')
      .replace(/\?.*$/, '')
      .replace(/\/\$\{[^}]+\}/g, '/:param')
      .replace(/\/:[a-zA-Z0-9_]+/g, '/:param');
    for (const prefix of stripPrefixes) {
      if (prefix && out.startsWith(prefix)) out = out.slice(prefix.length) || '/';
    }
    return out;
  }

  function extractFeatures(exprNode) {
    const tokens = new Set();
    const literals = new Set();
    const walk = (n) => {
      if (ts.isIdentifier(n)) {
        const norm = normalizeToken(n.text);
        if (norm.length > 1 && !STOPWORDS.has(norm)) tokens.add(norm);
      } else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
        const v = n.text.trim();
        if (v.length > 0 && v.length <= 40) literals.add(`"${v}"`);
      } else if (ts.isNumericLiteral(n)) {
        literals.add(n.text);
      }
      ts.forEachChild(n, walk);
    };
    walk(exprNode);
    return { tokens: [...tokens], literals: [...literals] };
  }

  for (const absFile of files) {
    const code = fs.readFileSync(absFile, 'utf8');
    const ext = path.extname(absFile).toLowerCase();
    const relFile = toPosixRel(absSideRoot, absFile);

    const scanUnits = [];
    if (ext === '.vue') {
      const sfc = vueSfc.parseVueSfc(code);
      for (const blk of sfc.scripts) {
        scanUnits.push({
          text: blk.content,
          lineOffset: blk.startLine - 1,
          kind: blk.isTs ? ts.ScriptKind.TS : ts.ScriptKind.JS
        });
        for (const ve of vueSfc.extractVuexEffects(blk.content, blk.startLine, relFile)) {
          const normCategory =
            ve.category === 'ReduxDispatch' || ve.category === 'StoreDispatch' ? 'StoreDispatch' : ve.category;
          effects.push({
            ...ve,
            category: normCategory,
            inc: isLineIncremental(incMap, absFile, ve.line),
            fp: nextFingerprint('EFF', relFile, ve.scope, normCategory, ve.key)
          });
        }
        const emitEffects = vueSfc.extractVueEmitEffects?.(blk.content, blk.startLine, relFile) || [];
        for (const em of emitEffects) {
          const cat = em.category || 'ComponentEvent';
          effects.push({
            ...em,
            category: cat,
            inc: isLineIncremental(incMap, absFile, em.line),
            fp: nextFingerprint('EFF', relFile, em.scope || '(vue-emit)', cat, em.key)
          });
        }
      }
      for (const td of sfc.templateDecisions) {
        const tokens = (td.raw.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || [])
          .map(normalizeToken)
          .filter((t) => t.length > 1 && !STOPWORDS.has(t));
        const literals = [...(td.raw.match(/'[^']*'|"[^"]*"|\b\d+\b/g) || [])].slice(0, 8);
        const normSig = `${[...new Set(tokens)].sort().join(',')}|${[...new Set(literals)].sort().join(',')}|${td.raw.replace(/\s+/g, '')}`;
        decisions.push({
          kind: td.kind,
          raw: td.raw,
          tokens: [...new Set(tokens)],
          literals: [...new Set(literals)],
          relFile,
          loc: `${relFile}:${td.line}`,
          line: td.line,
          inc: isLineIncremental(incMap, absFile, td.line),
          scope: td.scope,
          fp: nextFingerprint('DEC', relFile, td.scope, td.kind, normSig)
        });
      }
    } else {
      const kind = ext === '.ts' ? ts.ScriptKind.TS : ext === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
      scanUnits.push({ text: code, lineOffset: 0, kind });
    }

    for (const unit of scanUnits) {
      const sf = ts.createSourceFile(absFile, unit.text, ts.ScriptTarget.Latest, true, unit.kind);
      const scopeStack = [];
      const localStrings = new Map();
      const consumedUrlNodes = new Set();
      const { connectedActions, destructuredConnectedActions } =
        side === 'OLD'
          ? collectConnectedActionNames(ts, sf)
          : { connectedActions: new Set(), destructuredConnectedActions: new Set() };

      const markConsumedUrlNode = (n) => {
        if (!n) return;
        consumedUrlNodes.add(n);
        if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) {
          markConsumedUrlNode(n.expression);
        }
      };

      const describeArgShape = (arg) => {
        let cur = arg;
        while (cur && (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur))) cur = cur.expression;
        if (!cur) return 'empty';
        if (ts.isObjectLiteralExpression(cur)) {
          const keys = [];
          for (const p of cur.properties) {
            if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isMethodDeclaration(p)) {
              const nameText =
                ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name)
                  ? p.name.text
                  : p.name?.getText(sf);
              if (nameText) keys.push(nameText);
            } else if (ts.isSpreadAssignment(p)) {
              keys.push('...spread');
            }
          }
          return `{${[...new Set(keys)].sort().join(',')}}`;
        }
        if (ts.isArrayLiteralExpression(cur)) return `[${cur.elements.length}]`;
        if (ts.isStringLiteral(cur) || ts.isNoSubstitutionTemplateLiteral(cur) || ts.isTemplateExpression(cur)) return 'string';
        if (ts.isNumericLiteral(cur)) return 'number';
        if (cur.kind === ts.SyntaxKind.TrueKeyword || cur.kind === ts.SyntaxKind.FalseKeyword) return 'boolean';
        if (cur.kind === ts.SyntaxKind.NullKeyword) return 'null';
        return 'expr';
      };

      const locOf = (node) => {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        const line = pos.line + 1 + unit.lineOffset;
        return {
          relFile,
          loc: `${relFile}:${line}`,
          line,
          inc: isLineIncremental(incMap, absFile, line),
          scope: scopeStack[scopeStack.length - 1] || '(top)'
        };
      };

      const visit = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const val = evalStaticStringWithMap(ts, node.initializer, localStrings);
        if (val !== null) localStrings.set(node.name.text, val);
      }

      let pushed = false;
      if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) {
        scopeStack.push(node.name.getText(sf));
        pushed = true;
      } else if (
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      ) {
        scopeStack.push(node.name.getText(sf));
        pushed = true;
      } else if (
        ts.isPropertyAssignment(node) &&
        (ts.isFunctionExpression(node.initializer) || ts.isArrowFunction(node.initializer))
      ) {
        scopeStack.push(node.name.getText(sf));
        pushed = true;
      }

      const isTopPlus = !(
        node.parent &&
        ts.isBinaryExpression(node.parent) &&
        node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken
      );
      if (isTopPlus && !consumedUrlNodes.has(node)) {
        const str = extractUrlString(node, sf, localStrings, false);
        if (str && apiUrlRe.test(str)) {
          const info = locOf(node);
          const key = normalizeApiPath(str);
          apis.push({
            key,
            raw: str,
            fp: nextFingerprint('API', info.relFile, info.scope, 'url', key),
            ...info
          });
        }
      }

      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf).replace(/\s+/g, '');
        const firstArg = node.arguments[0];
        const firstText = firstArg ? firstArg.getText(sf).replace(/\s+/g, ' ').slice(0, 80) : '';

        if (httpCalleeRe.test(callee)) {
          let u = firstArg ? extractUrlString(firstArg, sf, localStrings, true) : null;
          let matchedUrlNode = u ? firstArg : null;
          if (!u && firstArg && ts.isObjectLiteralExpression(firstArg)) {
            const urlProp = firstArg.properties.find(
              (p) =>
                ts.isPropertyAssignment(p) &&
                ((ts.isIdentifier(p.name) && p.name.text === 'url') ||
                  (ts.isStringLiteral(p.name) && p.name.text === 'url'))
            );
            if (urlProp) {
              u = extractUrlString(urlProp.initializer, sf, localStrings, true);
              if (u) matchedUrlNode = urlProp.initializer;
            }
          }
          if (u) {
            if (matchedUrlNode) markConsumedUrlNode(matchedUrlNode);
            const info = locOf(node);
            const key = normalizeApiPath(u);
            apis.push({
              key,
              raw: `${callee}(${u})`,
              fp: nextFingerprint('API', info.relFile, info.scope, 'call', key),
              ...info
            });
          }
        }

        const pushEffect = (category, key) => {
          const info = locOf(node);
          effects.push({
            category,
            key,
            fp: nextFingerprint('EFF', info.relFile, info.scope, category, key),
            ...info
          });
        };

        const callbackPropMatch = callee.match(/^(?:this\.)?props\??\.(on[A-Z][A-Za-z0-9_$]*)$/);
        if (
          /^(window\.)?(localStorage|sessionStorage)\.(getItem|setItem|removeItem)$/.test(callee) ||
          /^Cookies\.(get|set|remove)$/.test(callee)
        ) {
          pushEffect('Storage', `${callee}(${firstText})`);
        } else if (/^(window\.)?(addEventListener|postMessage|open|setInterval)$/.test(callee)) {
          pushEffect('GlobalEffect', `${callee}(${firstText})`);
        } else if (uiFeedbackRe.test(callee)) {
          pushEffect('UIFeedback', `${callee}(${firstText})`);
        } else if (/(^|\.)dispatch$/.test(callee) && firstArg) {
          if (!(ext === '.vue' && /(^|\.)\$store\.dispatch$/.test(callee))) {
            pushEffect('ReduxDispatch', `dispatch(${firstText})`);
          }
        } else if (side === 'OLD' && connectedActions.size > 0) {
          const propMatch = callee.match(/^(?:this\.)?props\.([A-Za-z_$][A-Za-z0-9_$]*)$/);
          if (propMatch && connectedActions.has(propMatch[1])) {
            pushEffect('ReduxDispatch', `connectProp(${propMatch[1]}(${firstText}))`);
          } else if (ts.isIdentifier(node.expression) && destructuredConnectedActions.has(node.expression.text)) {
            pushEffect('ReduxDispatch', `connectProp(${node.expression.text}(${firstText}))`);
          } else if (callbackPropMatch && node.arguments.length >= 1) {
            const shapes = node.arguments.map(describeArgShape).join(',');
            pushEffect('ComponentEvent', `${callbackPropMatch[1]}(${shapes})`);
          }
        } else if (callbackPropMatch && node.arguments.length >= 1) {
          const shapes = node.arguments.map(describeArgShape).join(',');
          pushEffect('ComponentEvent', `${callbackPropMatch[1]}(${shapes})`);
        }
      }

      const addDecision = (kindName, exprNode) => {
        const raw = exprNode.getText(sf).replace(/\s+/g, ' ').slice(0, 140);
        const { tokens, literals } = extractFeatures(exprNode);
        const info = locOf(node);
        const normSig = `${[...tokens].sort().join(',')}|${[...literals].sort().join(',')}|${raw.replace(/\s+/g, '')}`;
        decisions.push({
          kind: kindName,
          raw,
          tokens,
          literals,
          fp: nextFingerprint('DEC', info.relFile, info.scope, kindName, normSig),
          ...info
        });
      };

      if (ts.isIfStatement(node)) addDecision('if', node.expression);
      else if (ts.isConditionalExpression(node)) addDecision('ternary', node.condition);
      else if (ts.isCaseClause(node)) addDecision('switch-case', node.expression);
      else if (ts.isCatchClause(node)) addDecision('catch', node.variableDeclaration || node);
      else if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) &&
        Boolean(node.parent && ts.isJsxExpression(node.parent))
      ) {
        addDecision('jsx-guard', node.left);
      }

      ts.forEachChild(node, visit);
      if (pushed) scopeStack.pop();
    };

      visit(sf);

      if (ext !== '.vue') {
        for (const owDec of extractOpenWcTemplateDecisions(ts, sf, relFile, locOf, nextFingerprint, extractFeatures)) {
          decisions.push(owDec);
        }
        for (const owEff of extractOpenWcEffects(ts, sf, relFile, locOf, nextFingerprint)) {
          effects.push(owEff);
        }
      }
    }
  }
  return { filesCount: files.length, apis, effects, decisions };
}

function scorePair(a, b) {
  if (a.kind === 'catch' && b.kind === 'catch') {
    return normalizeToken(a.scope) === normalizeToken(b.scope) ? 0.9 : 0.4;
  }
  if (
    a.kind === b.kind &&
    normalizeToken(a.scope) === normalizeToken(b.scope) &&
    a.raw.replace(/\s+/g, '') === b.raw.replace(/\s+/g, '')
  ) {
    return 0.95;
  }
  const aLits = new Set(a.literals);
  const bLits = new Set(b.literals);
  let litMatch = 0;
  for (const l of aLits) if (bLits.has(l)) litMatch++;
  const allOldLitsPresent = aLits.size === 0 || litMatch === aLits.size;

  const aToks = new Set(a.tokens);
  const bToks = new Set(b.tokens);
  let tokMatch = 0;
  for (const t of aToks) if (bToks.has(t)) tokMatch++;

  const denom = Math.max(1, Math.min(aToks.size, Math.max(1, bToks.size)));
  const tokRatio = aToks.size === 0 ? 0 : tokMatch / denom;

  if (aLits.size > 0 && aToks.size > 0) {
    return allOldLitsPresent ? 0.45 + 0.55 * tokRatio : 0.3 * (litMatch / aLits.size) + 0.3 * tokRatio;
  }
  if (aLits.size > 0) return litMatch / Math.max(aLits.size, bLits.size);
  return aToks.size >= 2 ? tokRatio * (tokMatch / Math.max(aToks.size, bToks.size)) ** 0.3 : tokRatio * 0.6;
}

function diffByKey(oldArr, newArr) {
  const oldKeys = new Map();
  const newKeys = new Map();
  for (const x of oldArr) oldKeys.set(x.key, [...(oldKeys.get(x.key) || []), x]);
  for (const x of newArr) newKeys.set(x.key, [...(newKeys.get(x.key) || []), x]);
  const onlyOld = [];
  const onlyNew = [];
  const allKeys = new Set([...oldKeys.keys(), ...newKeys.keys()]);

  for (const k of allKeys) {
    const oList = [...(oldKeys.get(k) || [])];
    const nList = [...(newKeys.get(k) || [])];
    const oldCount = oList.length;
    const newCount = nList.length;
    const usedOld = new Set();
    const usedNew = new Set();

    // First pair items with matching normalized scope
    for (let oi = 0; oi < oList.length; oi++) {
      const oScope = normalizeToken(oList[oi].scope || '');
      const ni = nList.findIndex((nItem, idx) => !usedNew.has(idx) && normalizeToken(nItem.scope || '') === oScope);
      if (ni !== -1) {
        usedOld.add(oi);
        usedNew.add(ni);
      }
    }

    // Then greedily pair remaining up to Math.min(oldCount, newCount)
    const remOld = oList.filter((_, idx) => !usedOld.has(idx));
    const remNew = nList.filter((_, idx) => !usedNew.has(idx));
    const pairCount = Math.min(remOld.length, remNew.length);
    const hasCountMismatch = oldCount > 0 && newCount > 0 && oldCount !== newCount;

    for (let i = pairCount; i < remOld.length; i++) {
      onlyOld.push(hasCountMismatch ? { ...remOld[i], countDiff: { oldCount, newCount } } : remOld[i]);
    }
    for (let i = pairCount; i < remNew.length; i++) {
      onlyNew.push(hasCountMismatch ? { ...remNew[i], countDiff: { oldCount, newCount } } : remNew[i]);
    }
  }
  return { onlyOld, onlyNew };
}

function formatCountDiff(x) {
  return x.countDiff ? ` [调用次数: old=${x.countDiff.oldCount}, new=${x.countDiff.newCount}]` : '';
}

function computeModuleDiff(mod, config, rules, ledger, overrideSinceRev = null) {
  const incMap = getIncrementalLineMap(mod.oldPaths, overrideSinceRev || config.sinceRev);
  const oldRes = scanPaths('OLD', mod.oldPaths, config.legacyRoot, rules, incMap);
  const newRes = scanPaths('NEW', mod.newPaths, config.newRoot, rules);

  const pairs = [];
  oldRes.decisions.forEach((od, oi) => {
    newRes.decisions.forEach((nd, ni) => {
      const s = scorePair(od, nd);
      if (s >= 0.35) pairs.push({ oi, ni, s });
    });
  });
  pairs.sort((x, y) => y.s - x.s);

  const matchedOld = new Map();
  const matchedNew = new Set();
  for (const p of pairs) {
    if (p.s >= 0.82 && !matchedOld.has(p.oi) && !matchedNew.has(p.ni)) {
      matchedOld.set(p.oi, p);
      matchedNew.add(p.ni);
    }
  }

  const rawSuspects = [];
  const apiDiff = diffByKey(oldRes.apis, newRes.apis);
  apiDiff.onlyOld.forEach((x, i) =>
    rawSuspects.push({ id: `API-OLD-${i + 1}`, section: 'API-OLD', side: 'OLD', label: `${x.raw}${formatCountDiff(x)}`, ...x })
  );
  apiDiff.onlyNew.forEach((x, i) =>
    rawSuspects.push({ id: `API-NEW-${i + 1}`, section: 'API-NEW', side: 'NEW', label: `${x.raw}${formatCountDiff(x)}`, ...x })
  );

  const effDiff = diffByKey(
    oldRes.effects.filter((e) => e.category !== 'ReduxDispatch'),
    newRes.effects.filter((e) => e.category !== 'ReduxDispatch')
  );
  effDiff.onlyOld.forEach((x, i) =>
    rawSuspects.push({ id: `EFF-OLD-${i + 1}`, section: 'EFF-OLD', side: 'OLD', label: `[${x.category}] ${x.key}${formatCountDiff(x)}`, ...x })
  );
  effDiff.onlyNew.forEach((x, i) =>
    rawSuspects.push({ id: `EFF-NEW-${i + 1}`, section: 'EFF-NEW', side: 'NEW', label: `[${x.category}] ${x.key}${formatCountDiff(x)}`, ...x })
  );

  const reduxActions = oldRes.effects.filter((e) => e.category === 'ReduxDispatch');
  reduxActions.forEach((x, i) =>
    rawSuspects.push({ id: `REDUX-${i + 1}`, section: 'REDUX', side: 'OLD', label: x.key, ...x })
  );

  let decOldIdx = 0;
  oldRes.decisions.forEach((od, oi) => {
    if (!matchedOld.has(oi)) {
      decOldIdx++;
      const candidates = pairs
        .filter((p) => p.oi === oi)
        .slice(0, 2)
        .map((p) => `${newRes.decisions[p.ni].loc} (${newRes.decisions[p.ni].raw})`);
      rawSuspects.push({
        id: `DEC-OLD-${decOldIdx}`,
        section: 'DEC-OLD',
        side: 'OLD',
        label: `[${od.kind}] ${od.raw}`,
        candidates,
        ...od
      });
    }
  });

  let decNewIdx = 0;
  newRes.decisions.forEach((nd, ni) => {
    if (!matchedNew.has(ni)) {
      decNewIdx++;
      rawSuspects.push({
        id: `DEC-NEW-${decNewIdx}`,
        section: 'DEC-NEW',
        side: 'NEW',
        label: `[${nd.kind}] ${nd.raw}`,
        ...nd
      });
    }
  });

  const exempted = [];
  const activeSuspects = [];
  const ledgerItems = (ledger && ledger.fingerprints) || {};

  for (const item of rawSuspects) {
    const entry = ledgerItems[item.fp];
    if (entry && (entry.verdict === 'EQUIVALENT' || entry.verdict === 'ALLOWED_DIFF')) {
      exempted.push({ ...item, ledgerEntry: entry });
    } else {
      activeSuspects.push(item);
    }
  }

  return {
    oldRes,
    newRes,
    autoMatchedCount: matchedOld.size,
    rawSuspects,
    exempted,
    activeSuspects
  };
}

// ============================================================================
// Coverage & State Helpers
// ============================================================================

function computeCoverage(config, modulesDoc) {
  const allLegacyFiles = collectSourceFiles(config.legacyRoot);
  const allNewFiles = collectSourceFiles(config.newRoot);
  const deprecatedSet = new Set(
    (modulesDoc.deprecatedOldFiles || []).map((d) => path.resolve(CWD, typeof d === 'string' ? d : d.path))
  );
  const ignoredNewSet = new Set(
    (modulesDoc.ignoredNewFiles || []).map((d) => path.resolve(CWD, typeof d === 'string' ? d : d.path))
  );

  const coveredLegacy = new Set();
  const coveredNew = new Set();
  const invalidPaths = [];

  for (const m of modulesDoc.modules || []) {
    for (const op of m.oldPaths || []) {
      const abs = path.resolve(CWD, op);
      if (!fs.existsSync(abs)) invalidPaths.push({ module: m.name, side: 'oldPaths', path: op });
      else for (const f of collectSourceFiles(op)) coveredLegacy.add(f);
    }
    for (const np of m.newPaths || []) {
      const abs = path.resolve(CWD, np);
      if (!fs.existsSync(abs)) invalidPaths.push({ module: m.name, side: 'newPaths', path: np });
      else for (const f of collectSourceFiles(np)) coveredNew.add(f);
    }
  }

  const uncoveredLegacy = allLegacyFiles
    .filter((f) => !coveredLegacy.has(f) && !deprecatedSet.has(f))
    .map((f) => toPosixRel(CWD, f));
  const uncoveredNew = allNewFiles
    .filter((f) => !coveredNew.has(f) && !ignoredNewSet.has(f))
    .map((f) => toPosixRel(CWD, f));

  return {
    totalLegacy: allLegacyFiles.length,
    coveredLegacyCount: allLegacyFiles.length - uncoveredLegacy.length,
    uncoveredLegacy,
    totalNew: allNewFiles.length,
    uncoveredNew,
    ignoredNewCount: ignoredNewSet.size,
    invalidPaths
  };
}

function loadAllowedDiffs() {
  const map = new Map();
  if (!fs.existsSync(ALLOWED_DIFFS_PATH)) return map;
  const text = fs.readFileSync(ALLOWED_DIFFS_PATH, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!/^\|\s*DIFF-/i.test(trimmed)) continue;
    const cells = trimmed
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
    if (cells.length < 5) continue;
    const id = cells[0].toUpperCase();
    map.set(id, {
      id,
      module: cells[1],
      oldBehavior: cells[2],
      newBehavior: cells[3],
      reason: cells[4]
    });
  }
  return map;
}

function validateAllowedDiffId(rawDiffId, modName, allowedDiffsMap = null) {
  const diffId = typeof rawDiffId === 'string' ? rawDiffId.trim().toUpperCase() : '';
  if (!diffId) {
    return { ok: false, error: 'ALLOWED_DIFF 必须在 diffId 字段或 evidence 中提供已登记的 DIFF-xxx 编号' };
  }
  const allowedDiffs = allowedDiffsMap || loadAllowedDiffs();
  const entry = allowedDiffs.get(diffId);
  if (!entry) {
    return { ok: false, error: `白名单 .parity/allowed-diffs.md 中未找到 ${diffId}` };
  }
  const modTargets = String(entry.module || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const matchesModule =
    modTargets.includes(String(modName).toLowerCase()) ||
    modTargets.includes('*') ||
    modTargets.includes('all') ||
    modTargets.includes('global');
  if (!matchesModule) {
    return { ok: false, error: `${diffId} 注册于模块 [${entry.module}]，不适用于 [${modName}]` };
  }
  return { ok: true, diffId, entry };
}

function loadDiagnosisJsonl(modName) {
  const p = path.join(PARITY_DIR, 'diagnosis', `${modName}.jsonl`);
  const byFp = new Map();
  const byId = new Map();
  for (const obj of readJsonl(p)) {
    if (!obj || typeof obj !== 'object') continue;
    if (obj.fp) byFp.set(obj.fp, obj);
    if (obj.id) byId.set(obj.id, obj);
  }
  return { byFp, byId };
}

function findDiagnosisRecord(recorded, item) {
  if (!recorded || !item) return null;
  if (item.fp && recorded.byFp.has(item.fp)) {
    return recorded.byFp.get(item.fp);
  }
  if (item.id && recorded.byId.has(item.id)) {
    const rec = recorded.byId.get(item.id);
    if (!rec.fp) return rec;
  }
  return null;
}

function orderedModules(modulesDoc) {
  return [...(modulesDoc.modules || [])].sort((a, b) => (b.layer || 1) - (a.layer || 1));
}

function fileBelongsToPaths(relFilePath, targetPaths) {
  const absFile = path.resolve(CWD, relFilePath);
  return (targetPaths || []).some((tp) => {
    const absTp = path.resolve(CWD, tp);
    return absFile === absTp || absFile.startsWith(absTp + path.sep);
  });
}

function isTestFilePath(relFilePath) {
  const norm = relFilePath.split(path.sep).join('/');
  return /\.(test|spec)\.(?:[jt]sx?|mjs)$/i.test(norm) || /(^|\/)(__tests__|tests?)\//i.test(norm);
}

function fileBelongsToModule(relFilePath, mod) {
  if (!mod) return false;
  if (fileBelongsToPaths(relFilePath, mod.newPaths)) return true;
  if (fileBelongsToPaths(relFilePath, mod.testPaths || [])) return true;

  const normFile = relFilePath.split(path.sep).join('/').replace(/^\.\//, '');
  for (const tp of mod.newPaths || []) {
    const normTp = tp.split(path.sep).join('/').replace(/^\.\//, '');
    const extMatch = normTp.match(SOURCE_EXT_RE);
    if (!extMatch) continue;
    const dir = path.posix.dirname(normTp);
    const base = path.posix.basename(normTp, extMatch[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dirPrefix = dir === '.' ? '' : `${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`;
    const siblingRe = new RegExp(`^${dirPrefix}(?:__tests__/)?${base}\\.(test|spec)\\.(?:[jt]sx?|mjs)$`, 'i');
    if (siblingRe.test(normFile)) return true;
  }
  return false;
}

function getSessionDirtyFiles(mod, modState, allDirty) {
  const preExisting = new Set(modState?.preFixDirtyFiles || []);
  const belongsToMod = (d) =>
    fileBelongsToModule(d.path, mod) || Boolean(d.origPath && fileBelongsToModule(d.origPath, mod));
  if (modState?.status === 'FIXING') {
    return allDirty.filter((d) => !preExisting.has(d.path) && belongsToMod(d));
  }
  return allDirty.filter(belongsToMod);
}

function isAllowedResumeDirtyFile(relFilePath, mod, preExistingSet) {
  if (preExistingSet && preExistingSet.has(relFilePath)) return false;
  if (fileBelongsToModule(relFilePath, mod)) return true;
  if (isTestFilePath(relFilePath)) return true;
  return false;
}

// ============================================================================
// v1 Adoption (Harvest Round 1 modules-map.md, *-audit.md, *-diagnosis.md, rules)
// ============================================================================

function parseV1ModulesMap(mdText) {
  let currentLayer = 1;
  const byName = new Map();

  for (const rawLine of mdText.split('\n')) {
    const line = rawLine.trim();
    if (/^#{1,4}\s*.*(请求与公共服务|第\s*3\s*层|3\.\s*请求)/.test(line)) currentLayer = 3;
    else if (/^#{1,4}\s*.*(状态与业务逻辑|第\s*2\s*层|2\.\s*状态)/.test(line)) currentLayer = 2;
    else if (/^#{1,4}\s*.*(页面与业务模块|第\s*1\s*层|1\.\s*页面)/.test(line)) currentLayer = 1;

    // Match `/parity-1-audit <name> <oldPath> <newPath>` inside table rows
    const cmdMatch = line.match(/\/parity-1-audit\s+([a-zA-Z0-9_-]+)\s+([^\s|`]+)\s+([^\s|`]+)/);
    if (cmdMatch) {
      const [, name, oldP, newP] = cmdMatch;
      const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
      const summary = cells.length >= 3 ? cells[2] : name;
      if (!fs.existsSync(path.resolve(CWD, oldP)) || !fs.existsSync(path.resolve(CWD, newP))) continue;
      if (!byName.has(name)) {
        byName.set(name, {
          name,
          layer: currentLayer,
          summary,
          oldPaths: [oldP],
          newPaths: [newP]
        });
      } else {
        const existing = byName.get(name);
        if (!existing.oldPaths.includes(oldP)) existing.oldPaths.push(oldP);
        if (!existing.newPaths.includes(newP)) existing.newPaths.push(newP);
      }
    }
  }
  return [...byName.values()];
}

function harvestV1Rules(rules) {
  const legacyScript = path.resolve(CWD, 'scripts/parity-audit.mjs');
  if (!fs.existsSync(legacyScript)) return false;
  const src = fs.readFileSync(legacyScript, 'utf8');
  let changed = false;

  // Detect customized URL regex in old parity-audit.mjs
  const urlRegexMatch = src.match(/if\s*\(\s*str\s*&&\s*\/([^/]+)\/[i]*\.test\(str\)\s*\)/);
  if (urlRegexMatch && urlRegexMatch[1] !== '^(\\/api\\/|\\/v\\d+\\/|https?:\\/\\/)') {
    rules.apiUrlRegex = urlRegexMatch[1];
    changed = true;
  }
  if (changed || fs.existsSync(path.join(PARITY_DIR, 'modules-map.md'))) {
    rules.adapted = true;
  }
  return changed;
}

function harvestV1Diagnoses(config, rules, modulesDoc, state, ledger, assumeFixed = false) {
  let harvestedFpCount = 0;
  let adoptedModulesCount = 0;
  let rejectedAllowedDiffCount = 0;
  const rejectedAllowedDiffReasons = [];
  const allowedDiffs = loadAllowedDiffs();

  for (const mod of modulesDoc.modules || []) {
    let moduleRejectedAllowedDiff = false;
    const diagMdPath = path.join(PARITY_DIR, `${mod.name}-diagnosis.md`);
    const auditMdPath = path.join(PARITY_DIR, `${mod.name}-audit.md`);
    if (!fs.existsSync(diagMdPath)) continue;

    adoptedModulesCount++;
    const diagText = fs.readFileSync(diagMdPath, 'utf8');
    const auditText = fs.existsSync(auditMdPath) ? fs.readFileSync(auditMdPath, 'utf8') : '';

    // Parse ID -> raw snippet from v1 audit.md
    const v1AuditById = new Map();
    for (const line of auditText.split('\n')) {
      const m = line.match(/\[([A-Z]+-(?:OLD|NEW)-\d+|REDUX-\d+)\].*?`([^`]+:\d+)`\s*\(([^)]+)\):\s*`([^`]+)`/);
      if (m) {
        v1AuditById.set(m[1], { loc: m[2], scope: m[3], raw: m[4] });
      }
    }

    // Parse verdicts per ID from v1 diagnosis.md
    const verdictById = new Map();
    let currentSectionVerdict = null;
    for (const line of diagText.split('\n')) {
      const trimmedLine = line.trim();
      if (/^#{1,6}\s|^\d+\.\s*\*\*/.test(trimmedLine)) {
        currentSectionVerdict = null;
        if (/EQUIVALENT|等价已核销/.test(trimmedLine)) {
          currentSectionVerdict = 'EQUIVALENT';
        } else if (/MISSING|确认遗漏/.test(trimmedLine)) {
          currentSectionVerdict = 'MISSING';
        } else if (/EXTRA|确认多出/.test(trimmedLine)) {
          currentSectionVerdict = 'EXTRA';
        }
      }

      const idMatches = [...line.matchAll(/\b((?:API|EFF|DEC)-(?:OLD|NEW)-\d+|REDUX-\d+)\b/g)];
      if (!idMatches.length) continue;

      let v = currentSectionVerdict;
      if (/\bALLOWED_DIFF\b/.test(line)) v = 'ALLOWED_DIFF';
      else if (/\bFIXED\b/.test(line)) v = 'FIXED';
      else if (/\bEQUIVALENT\b|🟢|等价/.test(line)) v = 'EQUIVALENT';
      else if (/\bMISSING\b|🔴/.test(line)) v = 'MISSING';
      else if (/\bEXTRA\b|🟠/.test(line)) v = 'EXTRA';

      if (v) {
        for (const m of idMatches) verdictById.set(m[1], { verdict: v, evidence: line.trim().slice(0, 180) });
      }
    }

    // Scan current AST of module to map v1 IDs to stable fingerprints
    const diff = computeModuleDiff(mod, config, rules, { fingerprints: {} });
    for (const item of diff.rawSuspects) {
      let matchedVerdict = verdictById.get(item.id);
      // Also match by (scope + raw) in case indices shifted after Round 1 fix
      if (!matchedVerdict) {
        for (const [v1Id, v1Info] of v1AuditById.entries()) {
          if (
            v1Info.scope === item.scope &&
            (item.label.includes(v1Info.raw) || v1Info.raw.includes(item.raw || item.key || ''))
          ) {
            matchedVerdict = verdictById.get(v1Id);
            if (matchedVerdict) break;
          }
        }
      }
      if (matchedVerdict && (matchedVerdict.verdict === 'EQUIVALENT' || matchedVerdict.verdict === 'ALLOWED_DIFF')) {
        if (matchedVerdict.verdict === 'ALLOWED_DIFF') {
          // 收编同样不得制造永久免审：ALLOWED_DIFF 必须能在 .parity/allowed-diffs.md 找到且归属当前模块
          const diffIdMatch = matchedVerdict.evidence.match(/\bDIFF-[A-Za-z0-9_-]+\b/i);
          const check = validateAllowedDiffId(diffIdMatch ? diffIdMatch[0] : null, mod.name, allowedDiffs);
          if (!check.ok) {
            moduleRejectedAllowedDiff = true;
            rejectedAllowedDiffCount++;
            rejectedAllowedDiffReasons.push(`[${mod.name}] ${item.id}: ${check.error}`);
            continue;
          }
        }
        ledger.fingerprints[item.fp] = {
          verdict: matchedVerdict.verdict,
          module: mod.name,
          evidence: matchedVerdict.evidence,
          adoptedFromV1: true,
          updatedAt: new Date().toISOString()
        };
        harvestedFpCount++;
      }
    }

    // Save baseline snapshot if absent so recheck can run immediately
    const snapPath = path.join(PARITY_DIR, 'snapshots', `${mod.name}-baseline.json`);
    if (!fs.existsSync(snapPath)) {
      writeJson(snapPath, {
        module: mod.name,
        createdAt: new Date().toISOString(),
        suspectFingerprints: diff.rawSuspects.map((s) => s.fp)
      });
    }

    const hasExplicitFixed = /\bFIXED\b/.test(diagText);
    const hasUnfixedMissingOrExtra = [...verdictById.values()].some(
      (x) => x.verdict === 'MISSING' || x.verdict === 'EXTRA'
    );
    const modState = state.modules[mod.name] || {};
    if (modState.status !== 'VERIFIED') {
      modState.status =
        assumeFixed || hasExplicitFixed || (!hasUnfixedMissingOrExtra && !moduleRejectedAllowedDiff)
          ? 'FIXED'
          : 'AUDITED';
      modState.adoptedFromV1 = true;
      modState.lastUpdated = new Date().toISOString();
      state.modules[mod.name] = modState;
    }
  }

  return { adoptedModulesCount, harvestedFpCount, rejectedAllowedDiffCount, rejectedAllowedDiffReasons };
}

// ============================================================================
// Subcommand Implementations
// ============================================================================

function cmdInit(flags) {
  ensureDir(PARITY_DIR);
  ensureToolDirGitignore(PARITY_DIR, 'parity');
  const detected = detectEnvironment(flags);
  const existingConfig = readJson(CONFIG_PATH, {});
  const config = { ...detected, ...existingConfig };
  if (flags.legacy) config.legacyRoot = flags.legacy;
  if (flags.new) config.newRoot = flags.new;
  if (flags.since) config.sinceRev = flags.since;
  if (!config.lastLegacyHead) config.lastLegacyHead = getLegacyHead(config);
  writeJson(CONFIG_PATH, config);

  const rules = { ...DEFAULT_RULES, ...readJson(RULES_PATH, {}) };
  harvestV1Rules(rules);
  writeJson(RULES_PATH, rules);

  if (!fs.existsSync(MODULES_PATH)) writeJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] });
  if (!fs.existsSync(STATE_PATH)) writeJson(STATE_PATH, { modules: {} });
  if (!fs.existsSync(LEDGER_PATH)) writeJson(LEDGER_PATH, { fingerprints: {} });

  appendHistory('INIT', {
    legacyRoot: config.legacyRoot,
    newRoot: config.newRoot,
    sinceRev: config.sinceRev,
    unitFramework: config.unitTest.framework
  });

  console.log('✅ 初始化完成 (.parity/config.json)');
  console.log(`   老分支目录: ${config.legacyRoot} | 新分支目录: ${config.newRoot}`);
  console.log(`   分叉基线: ${config.sinceRev || '(未检出共同祖先，做100%全量双向对比)'}`);
  console.log(`   单测框架: ${config.unitTest.framework} (${config.unitTest.runCmd || '无'}) | 构建: ${config.buildCmd || '无'}`);

  if (fs.existsSync(path.join(PARITY_DIR, 'modules-map.md'))) {
    cmdAdopt(flags);
  }
}

function cmdAdopt(flags) {
  const config = readJson(CONFIG_PATH, detectEnvironment(flags));
  writeJson(CONFIG_PATH, config);
  const rules = { ...DEFAULT_RULES, ...readJson(RULES_PATH, {}) };
  const rulesHarvested = harvestV1Rules(rules);
  writeJson(RULES_PATH, rules);

  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [] });
  const v1MapPath = path.join(PARITY_DIR, 'modules-map.md');
  let importedMapCount = 0;
  if (fs.existsSync(v1MapPath)) {
    const parsed = parseV1ModulesMap(fs.readFileSync(v1MapPath, 'utf8'));
    const existingNames = new Set((modulesDoc.modules || []).map((m) => m.name));
    for (const m of parsed) {
      if (!existingNames.has(m.name)) {
        modulesDoc.modules.push(m);
        existingNames.add(m.name);
        importedMapCount++;
      }
    }
    if (parsed.length > 0) {
      rules.adapted = true;
      writeJson(RULES_PATH, rules);
    }
    writeJson(MODULES_PATH, modulesDoc);
  }

  const state = readJson(STATE_PATH, { modules: {} });
  const ledger = readJson(LEDGER_PATH, { fingerprints: {} });
  const { adoptedModulesCount, harvestedFpCount, rejectedAllowedDiffCount, rejectedAllowedDiffReasons } = harvestV1Diagnoses(
    config,
    rules,
    modulesDoc,
    state,
    ledger,
    Boolean(flags['round1-fixed'])
  );
  writeJson(STATE_PATH, state);
  writeJson(LEDGER_PATH, ledger);

  const cov = computeCoverage(config, modulesDoc);
  appendHistory('ADOPT_V1', {
    importedMapCount,
    totalModules: modulesDoc.modules.length,
    adoptedModulesCount,
    harvestedFpCount,
    rejectedAllowedDiffCount,
    coveredLegacyFiles: cov.coveredLegacyCount,
    totalLegacyFiles: cov.totalLegacy,
    uncoveredLegacyFiles: cov.uncoveredLegacy.length
  });
  if (rejectedAllowedDiffCount > 0) {
    console.warn(`⚠️ 已拒绝 ${rejectedAllowedDiffCount} 条未登记的 ALLOWED_DIFF 免审（需先在 .parity/allowed-diffs.md 登记 DIFF-xxx 且归属该模块）:`);
    for (const reason of rejectedAllowedDiffReasons.slice(0, 20)) {
      console.warn(`   - ${reason}`);
    }
  }
  console.log(`✅ 第一轮成果收编完成:`);
  console.log(`   导入模块映射: +${importedMapCount} 个（当前共 ${modulesDoc.modules.length} 个） | 继承旧脚本自定义正则: ${rulesHarvested ? '是' : '默认/已存'}`);
  console.log(`   收编已有诊断单: ${adoptedModulesCount} 个模块 | 写入无行号免审指纹: +${harvestedFpCount} 条`);
  console.log(`   老分支源码覆盖率: ${cov.coveredLegacyCount}/${cov.totalLegacy} 文件（尚有 ${cov.uncoveredLegacy.length} 个漏网老文件待补映射）`);
}

function cmdVerifyMap(flags = {}) {
  const config = readJson(CONFIG_PATH, detectEnvironment());
  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] });
  const cov = computeCoverage(config, modulesDoc);

  if (cov.invalidPaths.length > 0) {
    console.error(`❌ modules.json 中存在无效路径 (${cov.invalidPaths.length} 处):`);
    for (const p of cov.invalidPaths.slice(0, 20)) {
      console.error(`   - [${p.module}] ${p.side}: ${p.path}`);
    }
    process.exit(2);
  }

  if (cov.uncoveredLegacy.length > 0 || (modulesDoc.modules || []).length === 0) {
    console.error(`❌ 老分支文件覆盖率未达 100% (${cov.coveredLegacyCount}/${cov.totalLegacy})，剩余 ${cov.uncoveredLegacy.length} 个老文件未归入任何模块或 deprecatedOldFiles:`);
    for (const f of cov.uncoveredLegacy.slice(0, 40)) console.error(`   - ${f}`);
    if (cov.uncoveredLegacy.length > 40) console.error(`   ... 及另外 ${cov.uncoveredLegacy.length - 40} 个文件`);
    process.exit(2);
  }

  if (cov.uncoveredNew.length > 0) {
    if (flags['strict-new']) {
      console.error(`❌ 新分支存在 ${cov.uncoveredNew.length} 个未归属源码文件（请并入对应模块 newPaths 或登记到 ignoredNewFiles）:`);
      for (const f of cov.uncoveredNew.slice(0, 20)) console.error(`   - ${f}`);
      if (cov.uncoveredNew.length > 20) console.error(`   ... 及另外 ${cov.uncoveredNew.length - 20} 个文件`);
      process.exit(2);
    }
    console.log(`✅ 模块映射校验通过: 老分支 ${cov.totalLegacy}/${cov.totalLegacy} (100%) 文件已全部覆盖，共 ${modulesDoc.modules.length} 个模块。`);
    console.log(`⚠️ 提示: 新分支有 ${cov.uncoveredNew.length} 个源码文件未关联任何模块（若为业务代码请并入对应模块 newPaths 以防漏查 EXTRA，若为纯框架/构建入口可登记到 modules.json 的 ignoredNewFiles，加 --strict-new 可启用硬拦截）:`);
    for (const f of cov.uncoveredNew.slice(0, 20)) console.log(`   - ${f}`);
    if (cov.uncoveredNew.length > 20) console.log(`   ... 及另外 ${cov.uncoveredNew.length - 20} 个文件`);
    return;
  }

  console.log(`✅ 模块映射校验通过: 老分支 ${cov.totalLegacy}/${cov.totalLegacy} (100%) 文件已全部覆盖，共 ${modulesDoc.modules.length} 个模块。`);
}

function cmdDirtyCheck(flags = {}) {
  assertNoNeutralityTermsInGit(CWD);
  const dirty = getDirtyWorkspaceFiles(CWD);
  if (flags.json) {
    console.log(JSON.stringify({ clean: dirty.length === 0, dirtyFiles: dirty }, null, 2));
  } else if (dirty.length === 0) {
    console.log('✅ 工作区干净（已忽略 .parity/ 与 .migrate/）。');
  } else {
    console.error(`❌ 检测到 ${dirty.length} 个未提交改动文件:`);
    for (const d of dirty) {
      console.error(`   - ${d.status} ${d.origPath ? `${d.origPath} -> ${d.path}` : d.path}`);
    }
  }
  if (dirty.length > 0) process.exit(2);
}

function autoPromoteLegacyBlocked(state, opts = {}) {
  const dryRun = Boolean(opts.dryRun);
  const promoted = [];
  for (const [name, st] of Object.entries(state.modules || {})) {
    if (st && st.status === 'BLOCKED' && !st.quarantineCount && !st.permanentBlocked) {
      if (!dryRun) {
        st.status = 'RETRY_LATER';
        st.quarantineCount = 1;
        st.migratedFromV20Blocked = true;
        st.lastUpdated = new Date().toISOString();
        appendHistory('AUTO_REQUEUE_V20_BLOCKED', {
          module: name,
          previousReason: st.blockReason || null
        });
      }
      promoted.push(name);
    }
  }
  if (!dryRun && promoted.length > 0) {
    writeJson(STATE_PATH, state);
  }
  return promoted;
}

function cmdStatus(flags = {}) {
  const dryRun = !flags.apply;
  const config = readJson(CONFIG_PATH, detectEnvironment());
  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [] });
  const state = readJson(STATE_PATH, { modules: {} });
  const promoted = autoPromoteLegacyBlocked(state, { dryRun });
  const syncRes = syncLegacyUpstream(config, modulesDoc, state, null, { dryRun });
  const ledger = readJson(LEDGER_PATH, { fingerprints: {} });
  const cov = computeCoverage(config, modulesDoc);

  console.log(`📊 迁移对账全局状态看板${dryRun ? '（只读预览，加 --apply 写入状态变更）' : ''}`);
  if (promoted.length > 0) {
    console.log(
      dryRun
        ? `🔄 检测到 ${promoted.length} 个 v2.0 遗留 BLOCKED 模块可迁入 RETRY_LATER 二刷队列（传 --apply 执行）: ${promoted.join(', ')}`
        : `🔄 已自动将 ${promoted.length} 个 v2.0 遗留 BLOCKED 模块一次性迁入 RETRY_LATER 二刷队列: ${promoted.join(', ')}`
    );
  }
  if (syncRes.synced && syncRes.affectedModules?.length) {
    console.log(
      dryRun
        ? `🆕 检测到老分支新增提交，待标记 ${syncRes.affectedModules.length} 个受影响模块（传 --apply 执行）: ${syncRes.affectedModules.join(', ')}`
        : `🆕 检测到老分支新增提交，已自动标记 ${syncRes.affectedModules.length} 个受影响模块待增量同步: ${syncRes.affectedModules.join(', ')}`
    );
  }
  if (syncRes.pendingBaselineInit) {
    console.log(`ℹ️ 老分支水位线 lastLegacyHead 尚未初始化（传 --apply 写入 ${syncRes.legacyHead.slice(0, 7)}）。`);
  }
  console.log(`- 老分支文件覆盖率: ${cov.coveredLegacyCount}/${cov.totalLegacy} (${cov.totalLegacy ? Math.round((cov.coveredLegacyCount / cov.totalLegacy) * 100) : 0}%)`);
  if (cov.uncoveredNew.length > 0 || cov.ignoredNewCount > 0) {
    console.log(`- 新分支未归属文件: ${cov.uncoveredNew.length} 个（已忽略基础设施 ${cov.ignoredNewCount || 0} 个）`);
  }
  console.log(`- 已沉淀无行号免审指纹: ${Object.keys(ledger.fingerprints || {}).length} 条`);

  for (const layer of [3, 2, 1]) {
    const mods = (modulesDoc.modules || []).filter((m) => (m.layer || 1) === layer);
    const counts = {};
    for (const m of mods) {
      const st = (state.modules[m.name] && state.modules[m.name].status) || 'PENDING';
      counts[st] = (counts[st] || 0) + 1;
    }
    const summary = Object.entries(counts).map(([k, v]) => `${k}:${v}`).join(' | ') || '无模块';
    console.log(`- 第 ${layer} 层（共 ${mods.length} 个模块）: ${summary}`);
  }
}

function computeNextAction(flags = {}) {
  const dryRun = Boolean(flags['dry-run']);
  if (!fs.existsSync(CONFIG_PATH)) {
    return { action: 'RUN_INIT', message: '尚未初始化 .parity/config.json，请先运行 init（支持 --round1-fixed 收编第一轮结果）。' };
  }
  const config = readJson(CONFIG_PATH, {});
  const rules = readJson(RULES_PATH, DEFAULT_RULES);
  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [] });
  const state = readJson(STATE_PATH, { modules: {} });
  autoPromoteLegacyBlocked(state, { dryRun });

  // 1. Dirty workspace check
  const dirty = getDirtyWorkspaceFiles();
  const fixingModName = Object.keys(state.modules || {}).find((k) => state.modules[k]?.status === 'FIXING');
  if (dirty.length > 0) {
    if (fixingModName) {
      const mod = (modulesDoc.modules || []).find((m) => m.name === fixingModName);
      const preExistingSet = new Set(state.modules[fixingModName]?.preFixDirtyFiles || []);
      const outside = mod ? dirty.filter((d) => !isAllowedResumeDirtyFile(d.path, mod, preExistingSet)) : dirty;
      if (outside.length === 0 && mod) {
        const { hasCommitMsgHook, recentCommitSubjects } = detectCommitConvention();
        return {
          action: 'RESUME_FIX',
          module: mod,
          dirtyFiles: dirty.map((d) => d.path),
          hasCommitMsgHook,
          recentCommitSubjects,
          referenceDoc: '.github/skills/migration-parity/references/worker-fix.md',
          message: `检测到模块 [${mod.name}] 上次中断在 FIXING 阶段，有 ${dirty.length} 个未提交文件，请继续完成修复与门禁提交（若半成品损坏无法继续，可回滚当前模块重修）。`
        };
      }
    }
    return {
      action: 'DIRTY_WORKSPACE_ALERT',
      activeFixingModule: fixingModName || null,
      dirtyFiles: dirty.map((d) => `${d.status} ${d.path}`),
      message: `工作区存在不属于当前修复模块的未提交改动 (${dirty.length} 个文件)，请先检查提交或清理后再继续流水线。`
    };
  }

  // 1.5. Detect upstream legacy branch updates automatically via lastLegacyHead watermark
  syncLegacyUpstream(config, modulesDoc, state, null, { dryRun });

  // 2. Project adaptation & 100% legacy file coverage gate
  const cov = computeCoverage(config, modulesDoc);
  if (!rules.adapted || (modulesDoc.modules || []).length === 0 || cov.invalidPaths.length > 0 || cov.uncoveredLegacy.length > 0) {
    return {
      action: 'MAP_AND_ADAPT',
      adapted: Boolean(rules.adapted),
      existingModulesCount: (modulesDoc.modules || []).length,
      invalidPaths: cov.invalidPaths,
      legacyDeletedFiles: state.activeLegacySync?.deletedFiles || [],
      uncoveredLegacyCount: cov.uncoveredLegacy.length,
      uncoveredLegacySample: cov.uncoveredLegacy.slice(0, 60),
      uncoveredNewCount: cov.uncoveredNew.length,
      uncoveredNewSample: cov.uncoveredNew.slice(0, 30),
      referenceDoc: '.github/skills/migration-parity/references/worker-map.md',
      message: `需完成项目规则适配与老分支 100% 文件归属映射（当前剩余 ${cov.uncoveredLegacy.length} 个老文件未覆盖，${cov.invalidPaths.length} 处无效路径）。`
    };
  }

  const commitConvention = detectCommitConvention();

  // 3. Strictly Layer 3 -> Layer 2 -> Layer 1 scheduling (Main Pass skips RETRY_LATER & BLOCKED)
  const mods = orderedModules(modulesDoc);
  for (const layer of [3, 2, 1]) {
    const layerMods = mods.filter((m) => (m.layer || 1) === layer);

    // Priority A inside layer: FIXED -> independent cross-validation Recheck!
    const toRecheck = layerMods.find((m) => state.modules[m.name]?.status === 'FIXED');
    if (toRecheck) {
      return {
        action: 'RUN_RECHECK',
        layer,
        module: toRecheck,
        referenceDoc: '.github/skills/migration-parity/references/worker-recheck.md',
        message: `[第 ${layer} 层] 对已修复模块 [${toRecheck.name}] 执行独立裁判极速二轮交叉复审 (recheck)。`
      };
    }

    // Priority B inside layer: REOPENED / FIXING / AUDITED -> Fix + Unit Test + Atomic Commit
    const toFix = layerMods.find((m) =>
      ['REOPENED', 'FIXING', 'AUDITED'].includes(state.modules[m.name]?.status)
    );
    if (toFix) {
      return {
        action: 'RUN_FIX',
        layer,
        module: toFix,
        status: state.modules[toFix.name]?.status,
        hasCommitMsgHook: commitConvention.hasCommitMsgHook,
        recentCommitSubjects: commitConvention.recentCommitSubjects,
        referenceDoc: '.github/skills/migration-parity/references/worker-fix.md',
        message: `[第 ${layer} 层] 对模块 [${toFix.name}] (状态: ${state.modules[toFix.name]?.status}) 执行 1:1 修复、同步新分支单测并原子 commit。`
      };
    }

    // Priority C inside layer: AUDITING / PENDING -> Audit & 100% ID diagnosis
    const toAudit = layerMods.find((m) => {
      const st = state.modules[m.name]?.status || 'PENDING';
      return st === 'AUDITING' || st === 'PENDING';
    });
    if (toAudit) {
      return {
        action: 'RUN_AUDIT',
        layer,
        module: toAudit,
        status: state.modules[toAudit.name]?.status || 'PENDING',
        referenceDoc: '.github/skills/migration-parity/references/worker-audit.md',
        message: `[第 ${layer} 层] 对模块 [${toAudit.name}] 执行 AST 对账与 100% 疑点 ID 核查。`
      };
    }
  }

  // 4. Automatic Retry Pass: after all regular modules finish, retry RETRY_LATER modules in 3 -> 2 -> 1 order
  for (const layer of [3, 2, 1]) {
    const layerMods = mods.filter((m) => (m.layer || 1) === layer);
    const toRetry = layerMods.find((m) => state.modules[m.name]?.status === 'RETRY_LATER');
    if (toRetry) {
      const st = state.modules[toRetry.name] || {};
      return {
        action: 'RUN_RETRY_FIX',
        layer,
        module: toRetry,
        patchFile: st.patchFile || null,
        untrackedBackupDir: st.untrackedBackupDir || null,
        lastBlockReason: st.blockReason || null,
        hasCommitMsgHook: commitConvention.hasCommitMsgHook,
        recentCommitSubjects: commitConvention.recentCommitSubjects,
        referenceDoc: '.github/skills/migration-parity/references/worker-fix.md',
        message: `[收尾二刷攻坚 · 第 ${layer} 层] 常规模块已全部跑完，现使用全新上下文对挂起模块 [${toRetry.name}] 二刷攻坚（可调用 restore-patch 恢复上次半成品补丁）。`
      };
    }
  }

  const blocked = mods.filter((m) => state.modules[m.name]?.status === 'BLOCKED').map((m) => m.name);
  if (!dryRun) {
    if (state.activeLegacySync) {
      const completedSync = state.activeLegacySync;
      config.lastLegacyHead = completedSync.toRev;
      writeJson(CONFIG_PATH, config);
      appendHistory('LEGACY_SYNC_COMPLETED', {
        fromRev: completedSync.fromRev,
        toRev: completedSync.toRev,
        affectedModules: completedSync.affectedModules || []
      });
      delete state.activeLegacySync;
      writeJson(STATE_PATH, state);
    }
    generateSummaryReport();
  }
  return {
    action: 'ALL_DONE',
    totalModules: mods.length,
    verifiedCount: mods.filter((m) => state.modules[m.name]?.status === 'VERIFIED').length,
    blockedModules: blocked,
    blockedReport: blocked.length ? '.parity/blocked-report.md' : null,
    summaryReport: '.parity/SUMMARY.md',
    message: `🎉 全项目流水线执行完毕！已通过交叉验证: ${mods.length - blocked.length}/${mods.length} 个模块，隔离阻塞: ${blocked.length} 个模块。复盘总结已写入 .parity/SUMMARY.md。`
  };
}

function cmdNext(flags) {
  assertNoNeutralityTermsInGit(CWD);
  const res = computeNextAction(flags);
  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(`▶️ 下一步动作: ${res.action}`);
  console.log(`   说明: ${res.message}`);
  if (res.module) {
    console.log(`   模块: ${res.module.name} (第 ${res.module.layer} 层 — ${res.module.summary || ''})`);
    console.log(`   老路径: ${res.module.oldPaths.join(', ')}`);
    console.log(`   新路径: ${res.module.newPaths.join(', ')}`);
  }
  if (res.referenceDoc) console.log(`   子代理执行手册: ${res.referenceDoc}`);
  if (typeof res.hasCommitMsgHook === 'boolean') {
    console.log(`   commit-msg hook: ${res.hasCommitMsgHook ? '存在（严禁 --no-verify）' : '未检出'}`);
  }
  if (res.recentCommitSubjects?.length) {
    console.log(`   最近提交格式参考: ${res.recentCommitSubjects[0]}`);
  }
  if (res.patchFile) console.log(`   上次半成品补丁: ${res.patchFile} (可用 restore-patch ${res.module.name} 一键恢复)`);
  if (res.lastBlockReason) console.log(`   上次失败原因: ${res.lastBlockReason}`);
  if (res.uncoveredLegacySample?.length) {
    console.log(`   待归属老文件示例 (前 ${res.uncoveredLegacySample.length} 个):\n     ${res.uncoveredLegacySample.join('\n     ')}`);
  }
  if (res.dirtyFiles?.length) {
    console.log(`   未提交文件:\n     ${res.dirtyFiles.join('\n     ')}`);
  }
}

function requireModule(modName) {
  const modulesDoc = readJson(MODULES_PATH, { modules: [] });
  const mod = (modulesDoc.modules || []).find((m) => m.name === modName);
  if (!mod) {
    console.error(`❌ 在 .parity/modules.json 中未找到模块: ${modName}`);
    process.exit(1);
  }
  return mod;
}

function cmdAudit(modName) {
  const mod = requireModule(modName);
  const config = readJson(CONFIG_PATH, detectEnvironment());
  const rules = readJson(RULES_PATH, DEFAULT_RULES);
  const ledger = readJson(LEDGER_PATH, { fingerprints: {} });
  const state = readJson(STATE_PATH, { modules: {} });

  const modState = state.modules[mod.name] || {};
  const deltaRange = modState.legacyDeltaRange || null;
  const diff = computeModuleDiff(mod, config, rules, ledger, deltaRange ? deltaRange.fromRev : null);
  const legacyDiffPaths = [...new Set([...(mod.oldPaths || []), ...(modState.legacyDeletedOldFiles || [])])];
  const legacyDiff = deltaRange
    ? getLegacyGitDiffForPaths(config, deltaRange.fromRev, deltaRange.toRev, legacyDiffPaths)
    : { patch: '', truncated: false, truncatedFiles: [], commands: [] };
  if (deltaRange && legacyDiff.patch) {
    const diffFp = `LEGACY-DIFF:${mod.name}:${deltaRange.fromRev.slice(0, 8)}:${deltaRange.toRev.slice(0, 8)}`;
    if (!(ledger.fingerprints || {})[diffFp]) {
      diff.activeSuspects.push({
        id: 'LEGACY-DIFF-1',
        section: 'LEGACY-DIFF',
        side: 'OLD',
        loc: legacyDiffPaths.join(', '),
        scope: '(legacy-diff)',
        label: `核对老分支新增提交 ${deltaRange.fromRev.slice(0, 7)}..${deltaRange.toRev.slice(0, 7)} 全部改动（含文案/公式/入参/样式/删除文件）`,
        fp: diffFp,
        inc: true
      });
    }
  }
  const snapPath = path.join(PARITY_DIR, 'snapshots', `${mod.name}-baseline.json`);
  if (!fs.existsSync(snapPath)) {
    writeJson(snapPath, {
      module: mod.name,
      createdAt: new Date().toISOString(),
      suspectFingerprints: diff.rawSuspects.map((s) => s.fp)
    });
  }

  // Persist current active suspect list so verify-diagnosis checks 100% ID coverage
  const activeRunPath = path.join(PARITY_DIR, 'snapshots', `${mod.name}-active-audit.json`);
  writeJson(activeRunPath, {
    module: mod.name,
    generatedAt: new Date().toISOString(),
    items: diff.activeSuspects
  });

  const recorded = loadDiagnosisJsonl(mod.name);
  const pendingItems = diff.activeSuspects.filter((x) => !findDiagnosisRecord(recorded, x));
  const tag = (x) => (x.inc ? '🔥**[老分支增量]** ' : '');

  const reportPath = path.join(PARITY_DIR, `${mod.name}-audit.md`);
  const lines = [
    `# 模块双向对账清单：${mod.name}（第 ${mod.layer || 1} 层）`,
    `- 老分支路径：\`${mod.oldPaths.join(', ')}\`（${diff.oldRes.filesCount} 个文件，${diff.oldRes.decisions.length} 个分支点）`,
    `- 新分支路径：\`${mod.newPaths.join(', ')}\`（${diff.newRes.filesCount} 个文件，${diff.newRes.decisions.length} 个分支点）`,
    `- 自动高置信核销：${diff.autoMatchedCount} 处 | 账本指纹继承免审：${diff.exempted.length} 处 | 已增量记录：${diff.activeSuspects.length - pendingItems.length} 处 | **本次待核查疑点 ID：${pendingItems.length} 条**`,
    ''
  ];

  const sections = [
    ['API-OLD', '一、老有新无 API（疑似漏调或 URL 变化）'],
    ['API-NEW', '二、新有老无 API（疑似多余调用或新封装）'],
    ['EFF-OLD', '三、老有新无 弹窗/Storage/全局副作用'],
    ['EFF-NEW', '四、新有老无 弹窗/Storage/全局副作用'],
    ['REDUX', '五、老分支 Redux Dispatch（核对 Zustand 方法与联动）'],
    ['DEC-OLD', '六、老分支未匹配业务条件（疑似漏逻辑）'],
    ['DEC-NEW', '七、新分支多出业务条件（疑似擅自新增逻辑）'],
    ...(deltaRange ? [['LEGACY-DIFF', '八、🔥 老分支本次增量 Git Diff 核对（含文案/公式/入参/样式）']] : [])
  ];

  for (const [secKey, title] of sections) {
    const secItems = pendingItems.filter((x) => x.section === secKey);
    lines.push(`## ${title}（待核查 ${secItems.length} 条）`);
    if (!secItems.length) {
      lines.push('- 无');
    } else {
      for (const x of secItems) {
        const hint = x.candidates?.length ? `\n  - 最近似新代码候选: ${x.candidates.join(' | ')}` : '';
        lines.push(`- [ ] [${x.id}] ${tag(x)}\`${x.loc}\` (${x.scope}): \`${x.label}\`${hint}`);
      }
    }
    if (secKey === 'LEGACY-DIFF' && legacyDiff.patch) {
      if (legacyDiff.truncated) {
        lines.push('', `> ⚠️ 老分支增量 diff 已截断，未完整展示文件: \`${legacyDiff.truncatedFiles.join('`, `')}\``);
      }
      lines.push('', '```diff', legacyDiff.patch, '```');
    }
    lines.push('');
  }

  fs.writeFileSync(reportPath, lines.join('\n') + '\n', 'utf8');

  if (diff.activeSuspects.length === 0) {
    state.modules[mod.name] = {
      ...(state.modules[mod.name] || {}),
      status: 'FIXED',
      zeroSuspectAudit: true,
      missingCount: 0,
      extraCount: 0,
      equivalentCount: diff.exempted.length,
      autoMatchedCount: diff.autoMatchedCount,
      note: 'AST 与指纹账本 100% 匹配零疑点，待独立裁判 recheck 复审封板',
      lastUpdated: new Date().toISOString()
    };
    writeJson(STATE_PATH, state);
    appendHistory('AUDIT_ZERO_SUSPECT_FIXED', {
      module: mod.name,
      layer: mod.layer || 1,
      autoMatched: diff.autoMatchedCount,
      ledgerExempted: diff.exempted.length
    });
    console.log(`✅ [${mod.name}] 零待查疑点（自动匹配 ${diff.autoMatchedCount} + 账本免审 ${diff.exempted.length}），已标记为 FIXED 等待独立裁判 RUN_RECHECK 复审封板。`);
    return;
  }

  state.modules[mod.name] = {
    ...(state.modules[mod.name] || {}),
    status: 'AUDITING',
    autoMatchedCount: diff.autoMatchedCount,
    totalSuspects: diff.activeSuspects.length,
    remainingSuspects: pendingItems.length,
    lastUpdated: new Date().toISOString()
  };
  writeJson(STATE_PATH, state);
  appendHistory('AUDIT_RUN', {
    module: mod.name,
    layer: mod.layer || 1,
    autoMatched: diff.autoMatchedCount,
    ledgerExempted: diff.exempted.length,
    activeSuspects: diff.activeSuspects.length,
    pendingSuspects: pendingItems.length
  });

  console.log(`✅ 对账清单已生成: ${reportPath}`);
  console.log(`   总活跃疑点: ${diff.activeSuspects.length} | 已增量保存: ${diff.activeSuspects.length - pendingItems.length} | 剩余待判: ${pendingItems.length}`);
}

function cmdDiagnose(modName, flags) {
  requireModule(modName);
  const inputFile = flags.input;
  if (!inputFile || !fs.existsSync(path.resolve(CWD, inputFile))) {
    console.error('用法: node .github/skills/migrate-core/scripts/parity.mjs diagnose <module> --input <batch.json|jsonl>');
    process.exit(1);
  }
  const activeRunPath = path.join(PARITY_DIR, 'snapshots', `${modName}-active-audit.json`);
  const activeAudit = readJson(activeRunPath, { items: [] });
  const itemById = new Map(activeAudit.items.map((x) => [x.id, x]));
  const itemByFp = new Map(activeAudit.items.filter((x) => x.fp).map((x) => [x.fp, x]));
  const allowedDiffs = loadAllowedDiffs();

  const rawText = fs.readFileSync(path.resolve(CWD, inputFile), 'utf8').trim();
  let entries = [];
  if (rawText.startsWith('[')) {
    try {
      const parsed = JSON.parse(rawText);
      if (!Array.isArray(parsed)) throw new Error('JSON 根节点必须是数组');
      entries = parsed;
    } catch (err) {
      console.error(`❌ 诊断 JSON 解析失败 (${inputFile}): ${err.message}`);
      process.exit(2);
    }
  } else {
    const lines = rawText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      try {
        entries.push(JSON.parse(trimmed));
      } catch (err) {
        console.error(`❌ 诊断 JSONL 第 ${i + 1} 行解析失败 (${inputFile}): ${err.message}`);
        process.exit(2);
      }
    }
  }

  const validated = [];
  for (const e of entries) {
    if (!e || typeof e !== 'object' || (!e.id && !e.fp) || !VALID_VERDICTS.has(e.verdict)) {
      console.error(`❌ 条目格式非法（需含 id/fp 与 verdict ∈ MISSING|EXTRA|EQUIVALENT|ALLOWED_DIFF）: ${JSON.stringify(e)}`);
      process.exit(2);
    }
    if (!e.evidence || String(e.evidence).trim().length < 3) {
      console.error(`❌ 条目 [${e.id || e.fp}] 缺少代码位置证据 (evidence 字段必填文件:行号)`);
      process.exit(2);
    }
    const srcItem = (e.fp && itemByFp.get(e.fp)) || (e.id && itemById.get(e.id)) || null;
    if (!srcItem) {
      console.error(`❌ 条目 [${e.id || e.fp}] 未匹配到当前模块 [${modName}] 的任何活跃疑点`);
      process.exit(2);
    }
    let resolvedDiffId = null;
    if (e.verdict === 'ALLOWED_DIFF') {
      const candidateId =
        (typeof e.diffId === 'string' && e.diffId.trim()) ||
        (String(e.evidence).match(/\b(DIFF-\d+)\b/i)?.[1] || '');
      const check = validateAllowedDiffId(candidateId, modName, allowedDiffs);
      if (!check.ok) {
        console.error(`❌ 条目 [${e.id || srcItem.id}] ALLOWED_DIFF 校验失败: ${check.error}`);
        process.exit(2);
      }
      resolvedDiffId = check.diffId;
    }
    validated.push({ e, srcItem, resolvedDiffId });
  }

  const jsonlPath = path.join(PARITY_DIR, 'diagnosis', `${modName}.jsonl`);
  ensureDir(path.dirname(jsonlPath));
  const ledger = readJson(LEDGER_PATH, { fingerprints: {} });

  let appended = 0;
  for (const { e, srcItem, resolvedDiffId } of validated) {
    const rec = {
      ...e,
      fp: srcItem.fp,
      ...(resolvedDiffId ? { diffId: resolvedDiffId } : {}),
      recordedAt: new Date().toISOString()
    };
    fs.appendFileSync(jsonlPath, JSON.stringify(rec) + '\n', 'utf8');
    appended++;

    if (e.verdict === 'EQUIVALENT' || e.verdict === 'ALLOWED_DIFF') {
      ledger.fingerprints[srcItem.fp] = {
        verdict: e.verdict,
        module: modName,
        evidence: e.evidence,
        ...(resolvedDiffId ? { diffId: resolvedDiffId } : {}),
        updatedAt: new Date().toISOString()
      };
    }
  }
  writeJson(LEDGER_PATH, ledger);
  console.log(`✅ 已增量写入 ${appended} 条诊断结果至 .parity/diagnosis/${modName}.jsonl（免审指纹已同步落盘）。`);
}

function cmdVerifyDiagnosis(modName) {
  requireModule(modName);
  const activeRunPath = path.join(PARITY_DIR, 'snapshots', `${modName}-active-audit.json`);
  if (!fs.existsSync(activeRunPath)) {
    console.error(`❌ 尚未对模块 [${modName}] 运行 audit。`);
    process.exit(2);
  }
  const activeAudit = readJson(activeRunPath, { items: [] });
  const recorded = loadDiagnosisJsonl(modName);

  const missingIds = activeAudit.items.filter((x) => !findDiagnosisRecord(recorded, x)).map((x) => x.id);
  if (missingIds.length > 0) {
    console.error(`❌ 诊断覆盖率未达 100%！仍有 ${missingIds.length}/${activeAudit.items.length} 条疑点 ID 未提交结论:`);
    console.error(`   缺失 ID: ${missingIds.join(', ')}`);
    process.exit(2);
  }

  const byVerdict = { MISSING: [], EXTRA: [], EQUIVALENT: [], ALLOWED_DIFF: [] };
  for (const item of activeAudit.items) {
    const rec = findDiagnosisRecord(recorded, item);
    if (!rec || !VALID_VERDICTS.has(rec.verdict)) {
      console.error(`❌ 条目 [${item.id}] 的诊断结论 verdict 非法: ${JSON.stringify(rec?.verdict)}`);
      process.exit(2);
    }
    byVerdict[rec.verdict].push({ item, rec });
  }

  const diagMdPath = path.join(PARITY_DIR, `${modName}-diagnosis.md`);
  const md = [
    `# 模块差异确诊单：${modName}`,
    `- 核查总条数：${activeAudit.items.length}（100% ID 已核销）`,
    `- 🔴 确认遗漏 (MISSING)：${byVerdict.MISSING.length} | 🟠 确认多出 (EXTRA)：${byVerdict.EXTRA.length} | 🟢 等价已核销 (EQUIVALENT)：${byVerdict.EQUIVALENT.length} | ⚪ 白名单豁免 (ALLOWED_DIFF)：${byVerdict.ALLOWED_DIFF.length}`,
    '',
    `## 1. 🔴 确认遗漏（MISSING，共 ${byVerdict.MISSING.length} 条）`,
    ...(byVerdict.MISSING.length
      ? byVerdict.MISSING.map(({ item, rec }) => `- [ ] [${item.id}] \`${item.loc}\` | 证据: ${rec.evidence} | 修复方案: ${rec.plan || '按老分支 1:1 补齐'}`)
      : ['- 无']),
    '',
    `## 2. 🟠 确认多出（EXTRA，共 ${byVerdict.EXTRA.length} 条）`,
    ...(byVerdict.EXTRA.length
      ? byVerdict.EXTRA.map(({ item, rec }) => `- [ ] [${item.id}] \`${item.loc}\` | 证据: ${rec.evidence} | 清理方案: ${rec.plan || '按老分支清理删除'}`)
      : ['- 无']),
    '',
    `## 3. 🟢 等价已核销 & 豁免（共 ${byVerdict.EQUIVALENT.length + byVerdict.ALLOWED_DIFF.length} 条）`,
    ...[...byVerdict.EQUIVALENT, ...byVerdict.ALLOWED_DIFF].map(
      ({ item, rec }) => `- [x] [${item.id}] (${rec.verdict}) \`${item.loc}\` <-> ${rec.evidence}`
    )
  ];
  fs.writeFileSync(diagMdPath, md.join('\n') + '\n', 'utf8');

  const state = readJson(STATE_PATH, { modules: {} });
  const needsCodeFix = byVerdict.MISSING.length + byVerdict.EXTRA.length > 0;
  state.modules[modName] = {
    ...(state.modules[modName] || {}),
    status: needsCodeFix ? 'AUDITED' : 'FIXED',
    needsCodeFix,
    missingCount: byVerdict.MISSING.length,
    extraCount: byVerdict.EXTRA.length,
    equivalentCount: byVerdict.EQUIVALENT.length,
    allowedDiffCount: byVerdict.ALLOWED_DIFF.length,
    lastUpdated: new Date().toISOString()
  };
  writeJson(STATE_PATH, state);
  appendHistory('DIAGNOSIS_VERIFIED', {
    module: modName,
    totalChecked: activeAudit.items.length,
    missing: byVerdict.MISSING.length,
    extra: byVerdict.EXTRA.length,
    equivalent: byVerdict.EQUIVALENT.length,
    allowedDiff: byVerdict.ALLOWED_DIFF.length,
    nextStatus: state.modules[modName].status
  });

  console.log(`✅ [${modName}] 100% 疑点 ID 核销校验通过 -> ${diagMdPath}`);
  console.log(
    `   状态流转: ${
      needsCodeFix
        ? `AUDITED (待修 MISSING:${byVerdict.MISSING.length}, EXTRA:${byVerdict.EXTRA.length})`
        : 'FIXED (全量等价/豁免，待独立裁判 RUN_RECHECK 复审封板)'
    }`
  );
}

const SHELL_METACHAR_RE = /[;&|^()<>%!`\r\n]|\$\(/;

function tokenizeCommand(cmdStr) {
  const tokens = [];
  let cur = '';
  let quote = null;
  let escaped = false;
  for (let i = 0; i < cmdStr.length; i++) {
    const ch = cmdStr[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (quote) throw makeCliError('测试命令存在未闭合引号', 1);
  if (cur) tokens.push(cur);
  return tokens;
}

function stripAnsiCodes(str) {
  return String(str || '').replace(/\x1b\[[0-9;]*m/g, '');
}

function parsePassedTestCount(outputText) {
  const clean = stripAnsiCodes(outputText);
  const patterns = [
    /Tests:\s*.*?\b(\d+)\s+passed\b/i,
    /\bTests\s+.*?\b(\d+)\s+passed\b/i,
    /\bPassed\s+(\d+)\s+tests?\b/i,
    /test files?\s*\|\s*(\d+)\s+passed\b/i,
    /^(?:#|ℹ)\s*pass\s+(\d+)\b/im,
    /\b(\d+)\s+passing\b/i
  ];
  for (const re of patterns) {
    const m = clean.match(re);
    if (m) return Number(m[1]);
  }
  return 0;
}

function cmdRunTests(modName, flags = {}, passthrough = []) {
  requireModule(modName);
  let argv = [];
  if (Array.isArray(passthrough) && passthrough.length > 0) {
    argv = [...passthrough];
  } else if (typeof flags.cmd === 'string' && flags.cmd.trim()) {
    if (SHELL_METACHAR_RE.test(flags.cmd)) {
      throw makeCliError('拒绝执行含 shell 元字符的 --cmd 命令（禁止 ; & | ^ ( ) < > % ! ` $( 换行）', 1);
    }
    argv = tokenizeCommand(flags.cmd.trim());
  } else {
    throw makeCliError("用法: parity.mjs run-tests <module> --cmd '<command>' 或 parity.mjs run-tests <module> -- <argv...>", 1);
  }
  if (argv.length === 0) {
    throw makeCliError('测试命令不能为空', 1);
  }

  let bin = argv[0];
  let args = argv.slice(1);
  const needsWinCmdWrap =
    process.platform === 'win32' && /\.(cmd|bat)$|^(npm|npx)$/i.test(bin);
  if (needsWinCmdWrap) {
    for (const tok of argv) {
      if (SHELL_METACHAR_RE.test(tok)) {
        throw makeCliError('拒绝在 Windows ComSpec 中传递含 shell 元字符的参数', 1);
      }
    }
    const comSpec = process.env.ComSpec || 'cmd.exe';
    args = ['/d', '/s', '/c', bin, ...args];
    bin = comSpec;
  }

  const res = spawnSync(bin, args, {
    cwd: CWD,
    shell: false,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024
  });
  if (res.error) {
    throw makeCliError(`执行测试命令失败: ${res.error.message}`, 1);
  }
  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);

  const exitCode = typeof res.status === 'number' ? res.status : 1;
  const passedCount = parsePassedTestCount(`${stdout}\n${stderr}`);
  const head = tryGit(['rev-parse', 'HEAD']) || null;
  const receiptPath = path.join(PARITY_DIR, 'snapshots', `${modName}-test-receipt.json`);
  const receipt = {
    module: modName,
    head,
    command: argv.join(' '),
    exitCode,
    passedCount,
    ranAt: new Date().toISOString()
  };
  writeJson(receiptPath, receipt);
  appendHistory('TEST_RECEIPT_RECORDED', {
    module: modName,
    head,
    exitCode,
    passedCount
  });

  if (exitCode !== 0) {
    console.error(`❌ [${modName}] 测试命令退出码非零 (${exitCode})，回执已写入 ${receiptPath}`);
    process.exit(exitCode);
  }
  if (passedCount === 0) {
    console.error(`❌ [${modName}] 未检测到通过的测试用例 (passedCount=0)，回执已写入 ${receiptPath}`);
    process.exit(2);
  }
  console.log(`✅ [${modName}] 测试通过 (${passedCount} passed)，回执已写入 .parity/snapshots/${modName}-test-receipt.json`);
}

function cmdStartFix(modName) {
  const mod = requireModule(modName);
  const state = readJson(STATE_PATH, { modules: {} });
  const head = tryGit(['rev-parse', 'HEAD']) || null;
  const prev = state.modules[modName] || {};
  const continuingCycle = prev.status === 'FIXING' || prev.status === 'REOPENED';
  const baseHeadBeforeFix = continuingCycle && prev.baseHeadBeforeFix ? prev.baseHeadBeforeFix : head;
  const knownModFiles = new Set(prev.rolledBackFiles || []);
  const preFixDirtyFiles =
    prev.status === 'FIXING' && Array.isArray(prev.preFixDirtyFiles)
      ? prev.preFixDirtyFiles
      : getDirtyWorkspaceFiles()
          .map((d) => d.path)
          .filter((p) => !fileBelongsToModule(p, mod) && !knownModFiles.has(p));
  const nextState = {
    ...prev,
    status: 'FIXING',
    baseHeadBeforeFix,
    preFixDirtyFiles,
    lastUpdated: new Date().toISOString()
  };
  if (!continuingCycle) {
    delete nextState.lastFixRange;
  }
  state.modules[modName] = nextState;
  writeJson(STATE_PATH, state);
  console.log(`🔧 [${modName}] 已标记为 FIXING（基线 commit: ${baseHeadBeforeFix || 'N/A'}）`);
}

function cmdMarkFixed(modName, flags) {
  assertNoNeutralityTermsInGit(CWD);
  const mod = requireModule(modName);
  const state = readJson(STATE_PATH, { modules: {} });
  const prev = state.modules[modName] || {};
  const dirty = getSessionDirtyFiles(mod, prev, getDirtyWorkspaceFiles());
  if (dirty.length > 0) {
    console.error(`❌ 模块 [${modName}] 仍有未提交的改动文件，请先通过门禁并执行原子 git commit 后再调用 mark-fixed:`);
    for (const d of dirty) console.error(`   - ${d.status} ${d.path}`);
    process.exit(2);
  }
  const fullHead = tryGit(['rev-parse', 'HEAD']) || null;
  const shortHead = flags.commit || tryGit(['rev-parse', '--short', 'HEAD']) || null;
  const hasNewCommit = Boolean(prev.baseHeadBeforeFix && fullHead && prev.baseHeadBeforeFix !== fullHead);
  const nextFixCommits = [...(prev.fixCommits || [])];
  let lastFixRange = null;
  let reportedCommit = null;

  if (hasNewCommit) {
    lastFixRange = { from: prev.baseHeadBeforeFix, to: fullHead };
    if (shortHead && !nextFixCommits.includes(shortHead)) nextFixCommits.push(shortHead);
    reportedCommit = shortHead;
  } else if (flags.commit) {
    if (!nextFixCommits.includes(flags.commit)) nextFixCommits.push(flags.commit);
    reportedCommit = flags.commit;
  }

  state.modules[modName] = {
    ...prev,
    status: 'FIXED',
    fixCommits: nextFixCommits,
    lastFixRange,
    preFixDirtyFiles: null,
    lastUpdated: new Date().toISOString()
  };
  writeJson(STATE_PATH, state);
  appendHistory('FIX_COMMITTED', { module: modName, commit: reportedCommit });
  console.log(`✅ [${modName}] 已标记为 FIXED（最新 commit: ${reportedCommit || '无新增代码提交'}），下一步将由独立裁判执行 recheck 交叉复审。`);
}

function cmdRecheck(modName) {
  const mod = requireModule(modName);
  const config = readJson(CONFIG_PATH, detectEnvironment());
  const rules = readJson(RULES_PATH, DEFAULT_RULES);
  const ledger = readJson(LEDGER_PATH, { fingerprints: {} });
  const state = readJson(STATE_PATH, { modules: {} });
  const modState = state.modules[modName] || {};

  const diff = computeModuleDiff(mod, config, rules, ledger);
  const snapPath = path.join(PARITY_DIR, 'snapshots', `${modName}-baseline.json`);
  const baselineFps = new Set(readJson(snapPath, { suspectFingerprints: [] }).suspectFingerprints || []);

  const newlyIntroduced = diff.activeSuspects.filter((x) => x.side === 'NEW' && !baselineFps.has(x.fp));
  const residualUnresolved = diff.activeSuspects.filter((x) => !newlyIntroduced.includes(x));

  // Extract git diff of the fix for cross-validation judge (4-level fallback, includes out-of-newPaths tests)
  const currentHead = tryGit(['rev-parse', 'HEAD']) || null;
  let gitDiffStat = '';
  let rawGitDiff = '';
  let diffCmdBuilder = (file) => `git diff -- ${file}`;

  if (modState.lastFixRange?.from && modState.lastFixRange?.to && modState.lastFixRange.from !== modState.lastFixRange.to) {
    const range = `${modState.lastFixRange.from}..${modState.lastFixRange.to}`;
    gitDiffStat = tryGit(['diff', '--stat', range, '--', '.', ':!.parity']) || '';
    rawGitDiff = tryGit(['diff', range, '--', '.', ':!.parity']) || '';
    diffCmdBuilder = (file) => `git diff ${range.slice(0, 7)}..${modState.lastFixRange.to.slice(0, 7)} -- ${file}`;
  } else if (modState.baseHeadBeforeFix && currentHead && modState.baseHeadBeforeFix !== currentHead) {
    const range = `${modState.baseHeadBeforeFix}..HEAD`;
    gitDiffStat = tryGit(['diff', '--stat', range, '--', '.', ':!.parity']) || '';
    rawGitDiff = tryGit(['diff', range, '--', '.', ':!.parity']) || '';
    diffCmdBuilder = (file) => `git diff ${modState.baseHeadBeforeFix.slice(0, 7)}..HEAD -- ${file}`;
  } else if (modState.fixCommits?.length) {
    const lastSha = modState.fixCommits[modState.fixCommits.length - 1];
    if (lastSha && tryGit(['rev-parse', '--verify', lastSha])) {
      gitDiffStat = tryGit(['show', '--stat', '--format=%h %s', lastSha, '--', '.', ':!.parity']) || '';
      rawGitDiff = tryGit(['show', '--format=', lastSha, '--', '.', ':!.parity']) || '';
      diffCmdBuilder = (file) => `git show ${lastSha} -- ${file}`;
    }
  } else {
    const lastTouch = tryGit(['log', '-n', '1', '--format=%H', '--', ...mod.newPaths]);
    if (lastTouch) {
      const touchedFiles = (tryGit(['show', '--name-only', '--format=', lastTouch]) || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const pathspec = touchedFiles.length <= 25 ? ['.', ':!.parity'] : [...mod.newPaths];
      gitDiffStat = tryGit(['show', '--stat', '--format=%h %s', lastTouch, '--', ...pathspec]) || '';
      rawGitDiff = tryGit(['show', '--format=', lastTouch, '--', ...pathspec]) || '';
      diffCmdBuilder = (file) => `git show ${lastTouch.slice(0, 7)} -- ${file}`;
    }
  }
  const formattedDiff = formatDiffWithTruncation(rawGitDiff, 24000, diffCmdBuilder);

  const legacyDiffPaths = [...new Set([...(mod.oldPaths || []), ...(modState.legacyDeletedOldFiles || [])])];
  const legacyDiff = modState.legacyDeltaRange
    ? getLegacyGitDiffForPaths(config, modState.legacyDeltaRange.fromRev, modState.legacyDeltaRange.toRev, legacyDiffPaths)
    : { patch: '', truncated: false, truncatedFiles: [], commands: [] };
  const recheckPath = path.join(PARITY_DIR, `${modName}-recheck.md`);
  const lines = [
    `# 二轮独立交叉复审单（Delta Recheck）：${modName}`,
    `- 自动 AST 匹配：${diff.autoMatchedCount} 处 | **无行号账本继承免审（跳过）：${diff.exempted.length} 处**`,
    `- 🚨 **修复后新引入的异常差异（Regression）：${newlyIntroduced.length} 处**`,
    `- 🔴 **尚未通过 AST 销项的残余条目：${residualUnresolved.length} 处**`,
    '',
    `## 一、🚨 修复后新冒出的差异（重点排查“修 A 坏 B”或夹带私货，共 ${newlyIntroduced.length} 处）`,
    ...(newlyIntroduced.length
      ? newlyIntroduced.map((x) => `- [ ] [${x.id}] \`${x.loc}\` (${x.scope}): \`${x.label}\``)
      : ['- 无']),
    '',
    `## 二、🔴 AST 仍未自动对齐的残余项（需核对是否已由等价结构实现，或属于漏修/假修复，共 ${residualUnresolved.length} 处）`,
    ...(residualUnresolved.length
      ? residualUnresolved.map((x) => `- [ ] [${x.id}] \`${x.loc}\` (${x.scope}): \`${x.label}\``)
      : ['- 无']),
    '',
    `## 三、本次修复 Git Diff 摘要（反向核对条件方向、接口 query/body 入参字段及单测真实性）`,
    ...(formattedDiff.truncated
      ? [
          `> ⚠️ **DIFF 已截断**：以下 ${formattedDiff.truncatedFiles.length} 个文件未完整展示，裁判裁决前必须逐个运行对应命令补读：\`${formattedDiff.truncatedFiles.join('`, `')}\``,
          ...formattedDiff.commands.map((c) => `> - \`${c}\``),
          ''
        ]
      : []),
    '```text',
    gitDiffStat || '(未检出针对本模块路径的近期提交 diff，请对照 .parity/' + modName + '-diagnosis.md 抽检关键修复点)',
    '```',
    ...(formattedDiff.patch ? ['```diff', formattedDiff.patch, '```'] : []),
    ...(legacyDiff.patch
      ? [
          '',
          `## 四、🔥 老分支本次增量 Git Diff（${modState.legacyDeltaRange.fromRev.slice(0, 7)}..${modState.legacyDeltaRange.toRev.slice(0, 7)}，供裁判逐行核对新需求是否完整同步）`,
          ...(legacyDiff.truncated
            ? [
                `> ⚠️ 老分支增量 diff 已截断，未完整展示文件: \`${legacyDiff.truncatedFiles.join('`, `')}\``,
                ...legacyDiff.commands.map((c) => `> - \`${c}\``),
                ''
              ]
            : []),
          '```diff',
          legacyDiff.patch,
          '```'
        ]
      : [])
  ];

  fs.writeFileSync(recheckPath, lines.join('\n') + '\n', 'utf8');

  // Save recheck active items so newly verified equivalent fixes can be committed to ledger on mark-verified
  writeJson(path.join(PARITY_DIR, 'snapshots', `${modName}-active-recheck.json`), {
    module: modName,
    generatedAt: new Date().toISOString(),
    head: currentHead,
    newlyIntroduced,
    residualUnresolved,
    items: diff.activeSuspects
  });
  appendHistory('RECHECK_SCAN', {
    module: modName,
    ledgerSkipped: diff.exempted.length,
    newlyIntroduced: newlyIntroduced.length,
    residual: residualUnresolved.length,
    diffTruncated: formattedDiff.truncated
  });

  console.log(`✅ 极速二轮复审单已生成: ${recheckPath}`);
  console.log(`   已靠指纹账本免审跳过: ${diff.exempted.length} 条 | 新引入异常: ${newlyIntroduced.length} 条 | 待复核残余: ${residualUnresolved.length} 条`);
  if (formattedDiff.truncated) {
    console.log(`   ⚠️ 修复 diff 已截断，待补读文件: ${formattedDiff.truncatedFiles.join(', ')}`);
  }
}

function cmdMarkVerified(modName, flags = {}) {
  requireModule(modName);
  const dirty = getDirtyWorkspaceFiles();
  if (dirty.length > 0) {
    console.error(`❌ 工作区存在未提交文件，禁止盖章 VERIFIED:`);
    for (const d of dirty) console.error(`   - ${d.status} ${d.path}`);
    process.exit(2);
  }

  const config = readJson(CONFIG_PATH, detectEnvironment());
  const state = readJson(STATE_PATH, { modules: {} });
  const prevState = state.modules[modName] || {};
  if (prevState.status !== 'FIXED') {
    console.error(`❌ [${modName}] 当前状态为 [${prevState.status || 'PENDING'}]，mark-verified 硬要求状态必须为 FIXED。`);
    process.exit(2);
  }

  const currentHead = tryGit(['rev-parse', 'HEAD']) || null;
  const recheckSnapPath = path.join(PARITY_DIR, 'snapshots', `${modName}-active-recheck.json`);
  if (!fs.existsSync(recheckSnapPath)) {
    console.error(`❌ 尚未找到 [${modName}] 的 recheck 快照，请先运行 parity.mjs recheck ${modName}。`);
    process.exit(2);
  }

  const recheckSnap = readJson(recheckSnapPath, { items: [], newlyIntroduced: [], residualUnresolved: [] });
  if (currentHead && (!recheckSnap.head || recheckSnap.head !== currentHead)) {
    console.error(`❌ [${modName}] 的 recheck 快照已过期（快照 HEAD: ${recheckSnap.head ? recheckSnap.head.slice(0, 7) : 'missing'}，当前 HEAD: ${currentHead.slice(0, 7)}），请重新运行 parity.mjs recheck ${modName}。`);
    process.exit(2);
  }

  if (config.unitTest?.framework && config.unitTest.framework !== 'none') {
    const receiptPath = flags['test-receipt']
      ? path.resolve(CWD, flags['test-receipt'])
      : path.join(PARITY_DIR, 'snapshots', `${modName}-test-receipt.json`);
    if (!fs.existsSync(receiptPath)) {
      console.error(`❌ [${modName}] 缺少单测执行回执 (${receiptPath})，请先运行 parity.mjs run-tests ${modName} --cmd '<test-cmd>'。`);
      process.exit(2);
    }
    const receipt = readJson(receiptPath, {});
    if (
      receipt.module !== modName ||
      (currentHead && receipt.head !== currentHead) ||
      receipt.exitCode !== 0 ||
      !(typeof receipt.passedCount === 'number' && receipt.passedCount > 0)
    ) {
      console.error(
        `❌ [${modName}] 单测回执校验失败: module=${receipt.module}, head=${receipt.head || 'missing'} (期望 ${currentHead || 'any'}), exitCode=${receipt.exitCode}, passedCount=${receipt.passedCount}`
      );
      process.exit(2);
    }
  }

  const newlyIntro = recheckSnap.newlyIntroduced || [];
  const ackNew = typeof flags['ack-new'] === 'string' ? flags['ack-new'].trim() : '';
  const explicitDiffId = typeof flags['diff-id'] === 'string' ? flags['diff-id'].trim() : '';
  if (explicitDiffId || /\bALLOWED_DIFF\b/i.test(ackNew)) {
    const candidateDiffId = explicitDiffId || (ackNew.match(/\b(DIFF-\d+)\b/i)?.[1] || '');
    const check = validateAllowedDiffId(candidateDiffId, modName, loadAllowedDiffs());
    if (!check.ok) {
      console.error(`❌ [${modName}] ALLOWED_DIFF 白名单校验失败: ${check.error}`);
      process.exit(2);
    }
  }

  if (newlyIntro.length > 0 && ackNew.length < 3) {
    const ids = newlyIntro.map((x) => x.id).join(', ');
    console.error(`❌ recheck 检测到 ${newlyIntro.length} 处修复后新冒出的差异 (${ids})；若确认为老分支等价实现或已豁免，请传 --ack-new '<具体原因与证据>'，否则请运行 reopen 打回补修。`);
    process.exit(2);
  }

  // Persist remaining verified post-fix fingerprints in ledger so future rechecks stay 0-noise
  const newlyFpSet = new Set(newlyIntro.map((x) => x.fp));
  const ledger = readJson(LEDGER_PATH, { fingerprints: {} });
  const itemsToPersist = [
    ...(recheckSnap.residualUnresolved || []),
    ...newlyIntro,
    ...(recheckSnap.items || [])
  ];
  for (const item of itemsToPersist) {
    if (!item?.fp || ledger.fingerprints[item.fp]) continue;
    if (newlyFpSet.has(item.fp)) {
      ledger.fingerprints[item.fp] = {
        verdict: 'EQUIVALENT',
        module: modName,
        evidence: `Judge acknowledged new AST node: ${ackNew}`,
        recheckHead: currentHead,
        updatedAt: new Date().toISOString()
      };
    } else {
      ledger.fingerprints[item.fp] = {
        verdict: 'EQUIVALENT',
        module: modName,
        evidence: 'Verified by independent Round-2 cross-validation judge',
        recheckHead: currentHead,
        updatedAt: new Date().toISOString()
      };
    }
  }
  writeJson(LEDGER_PATH, ledger);

  const recoveredOnRetry = Boolean((prevState.quarantineCount || 0) >= 1 || prevState.recoveredOnRetry);
  const updatedModState = {
    ...prevState,
    status: 'VERIFIED',
    recoveredOnRetry,
    authBlocked: false,
    verifiedAt: new Date().toISOString(),
    lastUpdated: new Date().toISOString()
  };
  delete updatedModState.legacyDeltaRange;
  delete updatedModState.legacyDeletedOldFiles;
  delete updatedModState.baseHeadBeforeFix;
  delete updatedModState.lastFixRange;
  delete updatedModState.preFixDirtyFiles;
  state.modules[modName] = updatedModState;
  writeJson(STATE_PATH, state);

  // Clean up obsolete quarantine patch once verified
  const stalePatch = path.join(QUARANTINE_DIR, `${modName}.patch`);
  const staleUntracked = path.join(QUARANTINE_DIR, `${modName}-untracked`);
  if (fs.existsSync(stalePatch)) fs.rmSync(stalePatch, { force: true });
  if (fs.existsSync(staleUntracked)) fs.rmSync(staleUntracked, { recursive: true, force: true });

  appendHistory('CROSS_VERIFIED', {
    module: modName,
    fixCommits: state.modules[modName].fixCommits || [],
    reopenAttempts: state.modules[modName].reopenAttempts || 0,
    recoveredOnRetry,
    ...(newlyIntro.length > 0 ? { ackNew } : {})
  });
  syncBlockedReport(state, readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] }));
  generateSummaryReport();
  console.log(`🎉 [${modName}] 已通过独立交叉验证，正式封板 VERIFIED！（复盘报告已同步更新至 .parity/SUMMARY.md）`);
}

function cmdReopen(modName, flags) {
  requireModule(modName);
  const reason = flags.reason || '二轮交叉验证发现未对齐残留项或回归缺陷';
  const state = readJson(STATE_PATH, { modules: {} });
  const prev = state.modules[modName] || {};
  const attempts = (prev.reopenAttempts || 0) + 1;

  if (attempts > 2) {
    console.warn(`⚠️ [${modName}] 已连续打回超过 2 次，自动转为永久隔离阻塞 (BLOCKED) 防止死循环。`);
    cmdQuarantine(modName, { reason: `连续 ${attempts} 次未通过交叉验证: ${reason}`, permanent: true });
    return;
  }

  const diagMdPath = path.join(PARITY_DIR, `${modName}-diagnosis.md`);
  const appendBlock = `\n## 🔄 二轮交叉复审打回补修（第 ${attempts} 次）\n- [ ] [REOPEN-${attempts}] ${reason}\n`;
  fs.appendFileSync(diagMdPath, appendBlock, 'utf8');

  state.modules[modName] = {
    ...prev,
    status: 'REOPENED',
    reopenAttempts: attempts,
    lastReopenReason: reason,
    lastUpdated: new Date().toISOString()
  };
  writeJson(STATE_PATH, state);
  appendHistory('REOPENED_BY_JUDGE', { module: modName, attempt: attempts, reason });
  console.log(`🔄 [${modName}] 已打回 REOPENED（第 ${attempts}/2 次），原因已追加至 ${diagMdPath}`);
}

function collectFilesRecursive(dirPath, rootDir = dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const out = [];
  for (const item of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, item.name);
    if (item.isDirectory()) out.push(...collectFilesRecursive(full, rootDir));
    else out.push(toPosixRel(rootDir, full));
  }
  return out;
}

function cmdQuarantine(modName, flags) {
  // 提交拦截层：暂存/未跟踪处理前先确认没有任何内部名称清单文件进入 git
  assertNoNeutralityTermsInGit(CWD);
  const mod = requireModule(modName);
  const reason = flags.reason || '连续门禁失败或物理硬阻塞';
  ensureDir(QUARANTINE_DIR);

  const state = readJson(STATE_PATH, { modules: {} });
  const prev = state.modules[modName] || {};
  const allDirty = getSessionDirtyFiles(mod, prev, getDirtyWorkspaceFiles());
  const stagedNew = allDirty.filter((d) => d.status[0] === 'A');
  const trackedModified = allDirty.filter((d) => d.status !== '??' && d.status[0] !== 'A');
  const untrackedOnly = allDirty.filter((d) => d.status === '??');

  const trackedPathsSet = new Set();
  const renameDestToRemove = [];
  for (const d of trackedModified) {
    if (d.origPath) {
      trackedPathsSet.add(d.origPath);
      trackedPathsSet.add(d.path);
      if (d.path !== d.origPath) renameDestToRemove.push(d.path);
    } else {
      trackedPathsSet.add(d.path);
    }
  }
  const trackedPaths = [...trackedPathsSet];

  const patchAbs = path.join(QUARANTINE_DIR, `${modName}.patch`);
  const patchTmp = `${patchAbs}.new`;
  let savedPatch = null;
  if (trackedPaths.length > 0) {
    const diffPatch = requireGit(['diff', 'HEAD', '--', ...trackedPaths]);
    if (diffPatch) {
      fs.writeFileSync(patchTmp, diffPatch + '\n', 'utf8');
      fs.renameSync(patchTmp, patchAbs);
      savedPatch = `.parity/quarantine/${modName}.patch`;
    }
  }

  const allUntracked = [...stagedNew, ...untrackedOnly];
  const backupRoot = path.join(QUARANTINE_DIR, `${modName}-untracked`);
  const backupNew = `${backupRoot}.new`;
  const backupOld = `${backupRoot}.old`;
  let savedUntrackedDir = null;
  if (allUntracked.length > 0) {
    fs.rmSync(backupNew, { recursive: true, force: true });
    ensureDir(backupNew);
    try {
      for (const u of allUntracked) {
        const absSrc = path.resolve(CWD, u.path);
        const absDest = path.join(backupNew, u.path);
        if (fs.existsSync(absSrc)) {
          ensureDir(path.dirname(absDest));
          fs.cpSync(absSrc, absDest, { recursive: true });
        }
      }
      fs.rmSync(backupOld, { recursive: true, force: true });
      const hadOldBackup = fs.existsSync(backupRoot);
      if (hadOldBackup) fs.renameSync(backupRoot, backupOld);
      try {
        fs.renameSync(backupNew, backupRoot);
      } catch (swapErr) {
        if (hadOldBackup && fs.existsSync(backupOld)) fs.renameSync(backupOld, backupRoot);
        throw swapErr;
      }
      fs.rmSync(backupOld, { recursive: true, force: true });
      savedUntrackedDir = `.parity/quarantine/${modName}-untracked`;
    } catch (err) {
      fs.rmSync(backupNew, { recursive: true, force: true });
      throw err;
    }
  }

  // Stale patch & untracked backup hygiene
  let effectivePatchFile = savedPatch;
  if (!effectivePatchFile && prev.patchFile) {
    const prevPatchAbs = path.resolve(CWD, prev.patchFile);
    if (fs.existsSync(prevPatchAbs) && tryGit(['apply', '--check', prevPatchAbs]) !== null) {
      effectivePatchFile = prev.patchFile;
    }
  }

  let effectiveUntrackedDir = savedUntrackedDir;
  if (!effectiveUntrackedDir && prev.untrackedBackupDir) {
    const prevDirAbs = path.resolve(CWD, prev.untrackedBackupDir);
    if (fs.existsSync(prevDirAbs)) {
      const relFiles = collectFilesRecursive(prevDirAbs);
      const hasUntrackedEntry = relFiles.some((rel) => tryGit(['ls-files', '--error-unmatch', rel]) === null);
      if (hasUntrackedEntry) {
        effectiveUntrackedDir = prev.untrackedBackupDir;
      }
    }
  }

  const currentHead = tryGit(['rev-parse', 'HEAD']) || null;
  const resetBaseHead = !prev.baseHeadBeforeFix || prev.baseHeadBeforeFix === currentHead;
  const isAuthBlocked = Boolean(flags['auth-blocked']);
  const rolledBackFiles = allDirty.map((d) => d.path);

  const qCount = isAuthBlocked ? prev.quarantineCount || 1 : (prev.quarantineCount || 0) + 1;
  const isFinalBlocked = !isAuthBlocked && (Boolean(flags.permanent) || qCount >= 2);
  const nextStatus = isAuthBlocked ? 'RETRY_LATER' : isFinalBlocked ? 'BLOCKED' : 'RETRY_LATER';

  const blockHistory = [
    ...(prev.blockHistory || []),
    {
      attempt: qCount,
      status: nextStatus,
      ...(isAuthBlocked ? { authBlocked: true } : {}),
      reason,
      at: new Date().toISOString()
    }
  ];

  // Persist state.json atomically BEFORE destructive git reset/checkout/rmSync
  state.modules[modName] = {
    ...prev,
    status: nextStatus,
    quarantineCount: qCount,
    permanentBlocked: isAuthBlocked ? false : Boolean(flags.permanent),
    authBlocked: isAuthBlocked,
    blockReason: reason,
    blockHistory,
    patchFile: effectivePatchFile,
    untrackedBackupDir: effectiveUntrackedDir,
    rolledBackFiles,
    preFixDirtyFiles: null,
    ...(resetBaseHead ? { baseHeadBeforeFix: null } : {}),
    lastUpdated: new Date().toISOString()
  };
  writeJson(STATE_PATH, state);

  // Destructive workspace rollback (uses requireGit so failures are never swallowed)
  if (trackedPaths.length > 0) {
    requireGit(['reset', 'HEAD', '--', ...trackedPaths]);
    const headTrackedOut = requireGit(['ls-tree', '--name-only', 'HEAD', '--', ...trackedPaths]);
    const headTracked = headTrackedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (headTracked.length > 0) {
      requireGit(['checkout', 'HEAD', '--', ...headTracked]);
    }
    const headSet = new Set(headTracked);
    for (const relDest of renameDestToRemove) {
      if (!headSet.has(relDest)) {
        fs.rmSync(path.resolve(CWD, relDest), { recursive: true, force: true });
      }
    }
  }

  if (stagedNew.length > 0) {
    requireGit(['reset', 'HEAD', '--', ...stagedNew.map((d) => d.path)]);
  }

  for (const u of allUntracked) {
    const absSrc = path.resolve(CWD, u.path);
    if (fs.existsSync(absSrc)) {
      fs.rmSync(absSrc, { recursive: true, force: true });
    }
  }

  // Clean up truly stale backups only after rollback succeeded
  if (!savedPatch && !effectivePatchFile && prev.patchFile) {
    const prevPatchAbs = path.resolve(CWD, prev.patchFile);
    if (fs.existsSync(prevPatchAbs)) fs.rmSync(prevPatchAbs, { force: true });
  }
  if (!savedUntrackedDir && !effectiveUntrackedDir && prev.untrackedBackupDir) {
    const prevDirAbs = path.resolve(CWD, prev.untrackedBackupDir);
    if (fs.existsSync(prevDirAbs)) fs.rmSync(prevDirAbs, { recursive: true, force: true });
  }

  if (isAuthBlocked) {
    appendHistory('AUTH_BLOCKED_DEFERRED', {
      module: modName,
      attempt: qCount,
      patchFile: effectivePatchFile,
      untrackedBackupDir: effectiveUntrackedDir,
      reason,
      rolledBackFiles
    });
    const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] });
    syncBlockedReport(state, modulesDoc);
    console.log(
      `🔐 [${modName}] 外部鉴权/hook 失效（AUTH_BLOCKED）：已无损备份补丁（${effectivePatchFile || effectiveUntrackedDir || '无未提交改动'}）并保持 RETRY_LATER，请总控立即停止循环等待用户恢复登录！`
    );
    return;
  }

  appendHistory(isFinalBlocked ? 'QUARANTINED_FINAL' : 'DEFERRED_FOR_RETRY', {
    module: modName,
    attempt: qCount,
    nextStatus,
    patchFile: effectivePatchFile,
    untrackedBackupDir: effectiveUntrackedDir,
    reason,
    rolledBackFiles
  });

  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] });
  syncBlockedReport(state, modulesDoc);

  if (!isFinalBlocked) {
    console.log(
      `⏸️ [${modName}] 未提交改动已备份至 ${effectivePatchFile || effectiveUntrackedDir || '记录'} 并回滚保持工作区全绿；状态设为 RETRY_LATER，待常规模块跑完后将自动开启全新上下文二刷攻坚！`
    );
    return;
  }

  generateSummaryReport();
  console.log(`🛡️ [${modName}] 主轮与收尾二刷均未通过，已备份补丁并最终标记为 BLOCKED（详见 .parity/blocked-report.md）。`);
}

function syncBlockedReport(state, modulesDoc) {
  ensureDir(PARITY_DIR);
  const mods = orderedModules(modulesDoc || { modules: [] });
  const liveBlocked = mods.filter((m) => state.modules?.[m.name]?.status === 'BLOCKED');
  const retryLater = mods.filter((m) => state.modules?.[m.name]?.status === 'RETRY_LATER');
  const archivedVerified = mods.filter((m) => {
    const st = state.modules?.[m.name];
    return st && st.status === 'VERIFIED' && ((st.blockHistory || []).length > 0 || (st.quarantineCount || 0) > 0);
  });

  const lines = [
    '# 阻塞隔离模块清单（实时同步自 .parity/state.json）',
    '',
    `- 更新时间：\`${new Date().toISOString()}\``,
    `- **当前仍处于 BLOCKED（需解封）**：**${liveBlocked.length}** 个 | 待收尾二刷 (RETRY_LATER)：${retryLater.length} 个 | 历史曾阻塞现已 VERIFIED 归档：${archivedVerified.length} 个`,
    '',
    `## 一、当前仍处于 BLOCKED 的模块（需解封，共 ${liveBlocked.length} 个）`
  ];

  if (liveBlocked.length === 0) {
    lines.push('- 当前无 BLOCKED 模块（已全部清零）。');
  } else {
    for (const m of liveBlocked) {
      const st = state.modules[m.name] || {};
      const history = (st.blockHistory || []).length
        ? st.blockHistory.map((h) => `    - 第 ${h.attempt} 次 (${h.at}): ${h.reason}`).join('\n')
        : `    - 原因: ${st.blockReason || '未记录'}`;
      const patchPath = st.patchFile || (fs.existsSync(path.join(QUARANTINE_DIR, `${m.name}.patch`)) ? `.parity/quarantine/${m.name}.patch` : null);
      const patchHint = patchPath
        ? `\`node .github/skills/migrate-core/scripts/parity.mjs restore-patch ${m.name}\` (补丁: \`${patchPath}\`)`
        : '无未提交补丁';
      lines.push(
        `- **[${m.name}]** (第 ${m.layer || 1} 层, \`${(m.newPaths || []).join(', ')}\`)`,
        `  - 历次阻塞记录:\n${history}`,
        `  - 恢复半成品命令: ${patchHint}`,
        `  - 重入队列命令: \`node .github/skills/migrate-core/scripts/parity.mjs retry ${m.name}\``
      );
    }
  }

  lines.push('', `## 二、历史曾阻塞、现已解决（VERIFIED）归档（共 ${archivedVerified.length} 个，已解决，无需重修）`);
  if (archivedVerified.length === 0) {
    lines.push('- 无');
  } else {
    for (const m of archivedVerified) {
      const st = state.modules[m.name] || {};
      lines.push(`- ~~**[${m.name}]**~~ (第 ${m.layer || 1} 层) — 已于 \`${st.verifiedAt || st.lastUpdated || '-'}\` 封板 VERIFIED（已解决，无需重修）`);
    }
  }

  fs.writeFileSync(BLOCKED_REPORT_PATH, lines.join('\n') + '\n', 'utf8');
  return { liveBlocked, retryLater, archivedVerified };
}

function cmdUnblockPlan(flags) {
  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] });
  const state = readJson(STATE_PATH, { modules: {} });
  const { liveBlocked, retryLater, archivedVerified } = syncBlockedReport(state, modulesDoc);
  const dirty = getDirtyWorkspaceFiles();
  const dirtyFiles = dirty.map((d) => `${d.status} ${d.path}`);

  const inProgress = orderedModules(modulesDoc)
    .filter((m) => ['FIXING', 'FIXED', 'REOPENED'].includes(state.modules?.[m.name]?.status))
    .map((m) => {
      const st = state.modules[m.name] || {};
      return {
        name: m.name,
        status: st.status,
        layer: m.layer || 1,
        summary: m.summary || '',
        oldPaths: m.oldPaths || [],
        newPaths: m.newPaths || [],
        lastReopenReason: st.lastReopenReason || null,
        blockReason: st.blockReason || ''
      };
    });

  const fixingModEntry = inProgress.find((m) => m.status === 'FIXING') || null;
  let dirtyWorkspaceAlert = false;
  let resumeAction = null;
  let resumeModule = null;
  if (dirty.length > 0) {
    if (fixingModEntry) {
      const preExistingSet = new Set(state.modules[fixingModEntry.name]?.preFixDirtyFiles || []);
      const outside = dirty.filter((d) => !isAllowedResumeDirtyFile(d.path, fixingModEntry, preExistingSet));
      if (outside.length === 0) {
        resumeAction = 'RESUME_FIX';
        resumeModule = fixingModEntry.name;
      } else {
        dirtyWorkspaceAlert = true;
      }
    } else {
      dirtyWorkspaceAlert = true;
    }
  }

  const pendingUnblock = orderedModules(modulesDoc).filter((m) => {
    const st = state.modules?.[m.name]?.status;
    return st === 'BLOCKED' || st === 'RETRY_LATER';
  });

  const { hasCommitMsgHook, recentCommitSubjects } = detectCommitConvention();

  const queues = {
    ENV_OR_HOOK_WITH_PATCH: [],
    SHARED_TEST_OR_TYPE: [],
    DEEP_LOGIC: []
  };

  for (const mod of pendingUnblock) {
    const st = state.modules[mod.name] || {};
    const patchFile =
      st.patchFile && fs.existsSync(path.resolve(CWD, st.patchFile))
        ? st.patchFile
        : fs.existsSync(path.join(QUARANTINE_DIR, `${mod.name}.patch`))
          ? `.parity/quarantine/${mod.name}.patch`
          : null;
    const untrackedBackupDir =
      st.untrackedBackupDir && fs.existsSync(path.resolve(CWD, st.untrackedBackupDir))
        ? st.untrackedBackupDir
        : fs.existsSync(path.join(QUARANTINE_DIR, `${mod.name}-untracked`))
          ? `.parity/quarantine/${mod.name}-untracked`
          : null;
    const reasonBlob = [st.blockReason || '', ...(st.blockHistory || []).map((h) => h.reason || '')].join('\n');

    const entry = {
      name: mod.name,
      status: st.status,
      layer: mod.layer || 1,
      summary: mod.summary || '',
      oldPaths: mod.oldPaths || [],
      newPaths: mod.newPaths || [],
      patchFile,
      untrackedBackupDir,
      blockReason: st.blockReason || '',
      blockHistory: st.blockHistory || []
    };

    if (
      patchFile ||
      untrackedBackupDir ||
      /hook|commit-msg|(?<![:\d])(?:401|403)(?![:\d])|idp|oidc|sso|auth|(?:auth|access|id|bearer)[ _-]?token|条件访问|鉴权/i.test(reasonBlob)
    ) {
      queues.ENV_OR_HOOK_WITH_PATCH.push(entry);
    } else if (/模块外|out-of-module|jest|vitest|tsc|type|setup|spec\.|test\.|\bF[1-9]\b|单测|类型/i.test(reasonBlob)) {
      queues.SHARED_TEST_OR_TYPE.push(entry);
    } else {
      queues.DEEP_LOGIC.push(entry);
    }
  }

  const plan = {
    dirtyWorkspaceAlert,
    dirtyFiles,
    resumeAction,
    resumeModule,
    inProgressCount: inProgress.length,
    inProgress,
    liveBlockedCount: liveBlocked.length,
    retryLaterCount: retryLater.length,
    totalUnblockCount: inProgress.length + pendingUnblock.length,
    alreadyVerifiedArchivedCount: archivedVerified.length,
    hasCommitMsgHook,
    recentCommitSubjects,
    queues
  };

  if (flags.json) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  console.log(`🧭 实时清障计划已生成（.parity/blocked-report.md 已同步去重）`);
  if (dirtyWorkspaceAlert) {
    console.log(`- 🚨 脏工作区拦截: 存在不属于当前 FIXING 模块的未提交文件 (${dirtyFiles.join(', ')})`);
  } else if (resumeAction === 'RESUME_FIX') {
    console.log(`- 🔁 检测到断点续修模块: ${resumeModule} (${dirtyFiles.length} 个未提交文件)`);
  }
  if (inProgress.length > 0) {
    console.log(`- 进行中待收尾 (FIXING/FIXED/REOPENED): ${inProgress.map((x) => `${x.name}(${x.status})`).join(', ')}`);
  }
  console.log(`- 当前待解封: ${plan.totalUnblockCount} 个（进行中: ${plan.inProgressCount}, BLOCKED: ${plan.liveBlockedCount}, RETRY_LATER: ${plan.retryLaterCount}） | 已 VERIFIED 归档（跳过）: ${plan.alreadyVerifiedArchivedCount} 个`);
  console.log(`- commit-msg hook: ${hasCommitMsgHook ? '存在（严禁 --no-verify）' : '未检出'}`);
  console.log(`- 队列 1 [ENV_OR_HOOK_WITH_PATCH]: ${queues.ENV_OR_HOOK_WITH_PATCH.map((x) => x.name).join(', ') || '无'}`);
  console.log(`- 队列 2 [SHARED_TEST_OR_TYPE]: ${queues.SHARED_TEST_OR_TYPE.map((x) => x.name).join(', ') || '无'}`);
  console.log(`- 队列 3 [DEEP_LOGIC]: ${queues.DEEP_LOGIC.map((x) => x.name).join(', ') || '无'}`);
}

/**
 * restore-patch 专用包装：守卫本身一字不改、绝不跳过，只在它拒绝时追加一句可操作指引。
 * 正常流程下 cmdQuarantine 入口的守卫已挡住清单文件进入隔离备份；
 * 只有历史或手动备份里已含清单文件时才会命中，此时拒绝仍是 fail-closed 的正确行为。
 */
function assertNoNeutralityTermsInGitWithRestoreHint() {
  try {
    return assertNoNeutralityTermsInGit(CWD);
  } catch (err) {
    // 只有「确实命中清单文件」这一种拒绝才追加备份目录指引；
    // git 调用失败等 fail-closed 拒绝保持原样，不改写、不弱化。
    if (!err?.leaks) throw err;
    const hint =
      '。可操作指引：若隔离备份目录 .parity/quarantine/<module>-untracked/ 里含有内部名称清单文件，' +
      '请先把该清单文件从备份目录中移出（不要再放回工作区），再重新执行 restore-patch。';
    const wrapped = new Error((err.message || String(err)) + hint);
    wrapped.exitCode = err.exitCode;
    wrapped.leaks = err.leaks;
    throw wrapped;
  }
}

function cmdRestorePatch(modName, flags = {}) {
  requireModule(modName);
  // 提交拦截层：恢复补丁或复制未跟踪备份前先跑同一守卫，命中即拒绝（fail-closed）
  assertNoNeutralityTermsInGitWithRestoreHint();
  const patchAbs = path.join(QUARANTINE_DIR, `${modName}.patch`);
  const backupRoot = path.join(QUARANTINE_DIR, `${modName}-untracked`);
  let restoredSomething = false;

  // Check for conflicting untracked destination files BEFORE mutating workspace
  if (fs.existsSync(backupRoot) && !flags.force) {
    const conflicts = [];
    for (const rel of collectFilesRecursive(backupRoot)) {
      const srcAbs = path.join(backupRoot, rel);
      const destAbs = path.resolve(CWD, rel);
      if (fs.existsSync(destAbs)) {
        const srcBuf = fs.readFileSync(srcAbs);
        const destBuf = fs.readFileSync(destAbs);
        if (!srcBuf.equals(destBuf)) conflicts.push(rel);
      }
    }
    if (conflicts.length > 0) {
      console.error(`❌ 恢复未跟踪备份存在文件冲突（目标文件已存在且内容不同），已中止避免静默覆盖:`);
      for (const c of conflicts) console.error(`   - ${c}`);
      console.error(`   如需强制覆盖，请追加 --force 参数。`);
      process.exit(3);
    }
  }

  if (fs.existsSync(patchAbs)) {
    if (tryGit(['apply', '--reverse', '--check', patchAbs]) !== null) {
      fs.rmSync(patchAbs, { force: true });
      const state = readJson(STATE_PATH, { modules: {} });
      if (state.modules?.[modName]) {
        state.modules[modName].patchFile = null;
        state.modules[modName].lastUpdated = new Date().toISOString();
        writeJson(STATE_PATH, state);
      }
      console.log(`ℹ️ 补丁内容已存在于当前分支，跳过重复应用并清理过期补丁: .parity/quarantine/${modName}.patch`);
      restoredSomething = true;
    } else if (tryGit(['apply', '--check', patchAbs]) !== null) {
      execFileSync('git', ['apply', patchAbs], { cwd: CWD, stdio: 'inherit' });
      console.log(`✅ 已恢复代码补丁: .parity/quarantine/${modName}.patch`);
      restoredSomething = true;
    } else {
      try {
        execFileSync('git', ['apply', '--3way', patchAbs], { cwd: CWD, stdio: 'pipe' });
        console.log(`✅ 已通过三方合并恢复代码补丁: .parity/quarantine/${modName}.patch`);
        restoredSomething = true;
      } catch (err) {
        const unmerged = (tryGit(['diff', '--name-only', '--diff-filter=U']) || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        const statusLines = tryGit(['status', '--porcelain']) || '';
        console.error(`❌ 补丁 [${modName}.patch] 三方合并存在冲突或无法应用！`);
        if (unmerged.length > 0) console.error(`   冲突文件: ${unmerged.join(', ')}`);
        if (statusLines) console.error(`   当前状态:\n${statusLines}`);
        console.error(`   恢复指引: 1) 以 ../legacy-ref 为唯一基准手工解决 <<<<<<< 冲突标记；或 2) 执行 git checkout -- <冲突文件> 丢弃半成品后对照 .parity/${modName}-diagnosis.md 重新干净修复。`);
        process.exit(3);
      }
    }
  }

  if (fs.existsSync(backupRoot)) {
    // 复制未跟踪备份会直接落进工作区，复制前再跑一次同一守卫
    assertNoNeutralityTermsInGitWithRestoreHint();
    fs.cpSync(backupRoot, CWD, { recursive: true });
    console.log(`✅ 已恢复新增未跟踪文件: .parity/quarantine/${modName}-untracked/`);
    restoredSomething = true;
  }

  if (!restoredSomething) {
    console.log(`ℹ️ 模块 [${modName}] 没有已保存的半成品补丁文件。`);
  }
}

function cmdRetry(modName, flags = {}) {
  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] });
  const state = readJson(STATE_PATH, { modules: {} });

  if (flags['all-blocked']) {
    const excludeSet = new Set(
      typeof flags.exclude === 'string'
        ? flags.exclude.split(',').map((s) => s.trim()).filter(Boolean)
        : []
    );
    const targets = orderedModules(modulesDoc)
      .filter((m) => state.modules?.[m.name]?.status === 'BLOCKED' && !excludeSet.has(m.name))
      .map((m) => m.name);

    for (const name of targets) {
      const prev = state.modules[name] || {};
      state.modules[name] = {
        ...prev,
        status: 'RETRY_LATER',
        quarantineCount: 1,
        permanentBlocked: false,
        authBlocked: false,
        reopenAttempts: 0,
        baseHeadBeforeFix: null,
        lastFixRange: null,
        preFixDirtyFiles: null,
        lastUpdated: new Date().toISOString()
      };
      appendHistory('MANUAL_RETRY_QUEUED', { module: name, batch: true });
    }
    writeJson(STATE_PATH, state);
    syncBlockedReport(state, modulesDoc);
    console.log(`🔄 已批量将 ${targets.length} 个 BLOCKED 模块重入 RETRY_LATER 队列: ${targets.join(', ') || '无'}`);
    return;
  }

  if (!modName) {
    console.error('用法: parity.mjs retry <module> 或 parity.mjs retry --all-blocked [--exclude a,b]');
    process.exit(1);
  }
  requireModule(modName);
  const prev = state.modules[modName] || {};
  state.modules[modName] = {
    ...prev,
    status: 'RETRY_LATER',
    quarantineCount: 1,
    permanentBlocked: false,
    authBlocked: false,
    reopenAttempts: 0,
    baseHeadBeforeFix: null,
    lastFixRange: null,
    preFixDirtyFiles: null,
    lastUpdated: new Date().toISOString()
  };
  writeJson(STATE_PATH, state);
  syncBlockedReport(state, modulesDoc);
  appendHistory('MANUAL_RETRY_QUEUED', { module: modName });
  console.log(`🔄 [${modName}] 已重新放入 RETRY_LATER 二刷队列（保留原有补丁备份），运行 /parity-auto 即可继续攻坚。`);
}

function generateSummaryReport() {
  const config = readJson(CONFIG_PATH, detectEnvironment());
  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [] });
  const state = readJson(STATE_PATH, { modules: {} });
  const ledger = readJson(LEDGER_PATH, { fingerprints: {} });
  const history = readHistory();
  const cov = computeCoverage(config, modulesDoc);
  const mods = orderedModules(modulesDoc);

  let totalMissing = 0;
  let totalExtra = 0;
  let totalReopens = 0;
  let verifiedCount = 0;
  let retryLaterCount = 0;
  let retryRecoveredCount = 0;
  let blockedCount = 0;

  const rows = mods.map((m, idx) => {
    const st = state.modules[m.name] || {};
    const status = st.status || 'PENDING';
    if (status === 'VERIFIED') verifiedCount++;
    if (status === 'RETRY_LATER') retryLaterCount++;
    if (st.recoveredOnRetry && status === 'VERIFIED') retryRecoveredCount++;
    if (status === 'BLOCKED') blockedCount++;
    const miss = st.missingCount ?? '-';
    const extra = st.extraCount ?? '-';
    const reopens = st.reopenAttempts || 0;
    if (typeof miss === 'number') totalMissing += miss;
    if (typeof extra === 'number') totalExtra += extra;
    totalReopens += reopens;
    const commits = (st.fixCommits || []).join(', ') || '-';
    return `| ${idx + 1} | L${m.layer || 1} | \`${m.name}\` | ${status} | ${miss} | ${extra} | ${reopens} | ${commits} |`;
  });

  const recentEvents = history
    .slice(-40)
    .map((e) => {
      const { ts, action, ...rest } = e;
      return `- \`${ts}\` **${action}** ${JSON.stringify(rest)}`;
    });

  const lines = [
    '# 重构双分支对账与交叉验证复盘报告（SUMMARY）',
    '',
    `- 生成时间：\`${new Date().toISOString()}\``,
    `- 老分支目录：\`${config.legacyRoot}\` | 新分支目录：\`${config.newRoot}\` | 分叉基线：\`${config.sinceRev || '全量对比'}\``,
    `- **老分支文件覆盖率**：**${cov.coveredLegacyCount}/${cov.totalLegacy}** (${cov.totalLegacy ? Math.round((cov.coveredLegacyCount / cov.totalLegacy) * 100) : 0}%，标记废弃老文件 ${(modulesDoc.deprecatedOldFiles || []).length} 个)`,
    `- **新分支未归属文件**：**${cov.uncoveredNew.length}** 个（已忽略基础设施 ${cov.ignoredNewCount || 0} 个）`,
    `- **模块交叉验证完成度**：**${verifiedCount}/${mods.length} VERIFIED**（其中收尾二刷自动救回 **${retryRecoveredCount}** 个） | 待收尾二刷：${retryLaterCount} 个 | 最终阻塞隔离：${blockedCount} 个`,
    `- **累计揪出并修复遗漏逻辑 (MISSING)**：**${totalMissing}** 处 | **累计清理擅自新增逻辑 (EXTRA)**：**${totalExtra}** 处`,
    `- **二轮独立裁判打回返工次数 (REOPENED)**：**${totalReopens}** 次 | **累计沉淀无行号免审指纹**：**${Object.keys(ledger.fingerprints || {}).length}** 条`,
    '',
    '## 一、按三层（3→2→1）模块核销与提交台账',
    '',
    '| # | 层级 | 模块名 | 当前状态 | 检出漏迁(MISSING) | 检出多出(EXTRA) | 二轮打回次数 | 关联修复 Commit |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...(rows.length ? rows : ['| - | - | 暂无模块 | - | - | - | - | - |']),
    '',
    '## 二、标记废弃的老分支文件记录',
    ...((modulesDoc.deprecatedOldFiles || []).length
      ? modulesDoc.deprecatedOldFiles.map((d) =>
          typeof d === 'string' ? `- \`${d}\`` : `- \`${d.path}\`：${d.reason || '已废弃'}`
        )
      : ['- 无']),
    '',
    '## 三、全流程执行留痕时间线（最近 40 条，全量见 `.parity/history.jsonl`）',
    ...(recentEvents.length ? recentEvents : ['- 暂无历史记录'])
  ];

  fs.writeFileSync(SUMMARY_REPORT_PATH, lines.join('\n') + '\n', 'utf8');
  return SUMMARY_REPORT_PATH;
}

function cmdSyncLegacy(flags) {
  const config = readJson(CONFIG_PATH, detectEnvironment());
  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [] });
  const state = readJson(STATE_PATH, { modules: {} });
  const explicitFrom = typeof flags.from === 'string' ? flags.from : null;
  const res = syncLegacyUpstream(config, modulesDoc, state, explicitFrom);
  if (!res.synced) {
    if (res.initializedBaseline) {
      console.log(`✅ 已初始化老分支水位线 lastLegacyHead = ${res.legacyHead.slice(0, 7)}（如需补同步此前的老分支新提交，可传 --from <旧commit>）。`);
    } else if (res.upToDate) {
      console.log(`✅ 老分支无新增提交（当前水位线: ${res.legacyHead.slice(0, 7)}）。`);
    } else {
      console.log(`ℹ️ 无法检测老分支增量（${res.reason || 'unknown'}）。`);
    }
    return;
  }
  console.log(`🔄 老分支增量同步检测完成 (${res.fromRev.slice(0, 7)}..${res.toRev.slice(0, 7)}):`);
  console.log(`   受影响待同步模块 (${res.affectedModules.length}): ${res.affectedModules.join(', ') || '无'}`);
  console.log(`   改动老文件: ${res.changedFiles.length} 个 | 删除/重命名老文件: ${res.deletedFiles.length} 个`);
  if (res.uncoveredLegacyCount) console.log(`   新增未归属老文件: ${res.uncoveredLegacyCount} 个（请发 /parity-auto 自动补映射）`);
  if (res.invalidPathsCount) console.log(`   ⚠️ 发现 ${res.invalidPathsCount} 处已删除/失效路径，请核对新分支是否同步清理。`);
  console.log('   下一步：新开对话发 /parity-auto 即可自动增量同步受影响模块。');
}

const SENSITIVE_KEY_EXACT_RE =
  /^(?:authorization|cookie|set-cookie|x-auth-token|x-csrf-token|x-xsrf-token|password|passwd|secret|token|access_token|refresh_token|id_token|apikey|api_key)$/i;
const SENSITIVE_KEY_BROAD_RE =
  /(?:authorization|cookie|set-cookie|x-auth-token|x-csrf-token|x-xsrf-token|password|passwd|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token)/i;

function isSensitiveKey(key) {
  const k = String(key || '').trim();
  return SENSITIVE_KEY_EXACT_RE.test(k) || SENSITIVE_KEY_BROAD_RE.test(k);
}

function extractMultipartBoundary(contentType, rawBody) {
  if (contentType) {
    const m = String(contentType).match(
      /(?:^|;)\s*boundary\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s;"'\r\n]+))/i
    );
    const declared = (m?.[1] || m?.[2] || m?.[3] || '').trim();
    if (declared) return declared;
  }
  if (rawBody) {
    const leadMatch = String(rawBody).match(/^(?:[ \t]*\r?\n)*--([^\r\n]+?)[ \t]*(?:\r?\n|$)/);
    const candidate = (leadMatch?.[1] || '').trim();
    if (candidate && !candidate.endsWith('--')) return candidate;
  }
  return null;
}

function redactPlainSensitiveText(raw) {
  if (raw === null || raw === undefined) return '';
  const kvKey =
    '[A-Za-z0-9_.-]*(?:authorization|set-cookie|cookie|x-auth-token|x-csrf-token|x-xsrf-token|password|passwd|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token)[A-Za-z0-9_.-]*';
  const quotedKvRe = new RegExp(`(['"]?)\\b(${kvKey})\\1(\\s*[:=]\\s*)(['"])(?:\\\\.|(?!\\4)[^\\\\])*\\4`, 'gi');
  const unquotedKvRe = new RegExp(
    `\\b(${kvKey})(\\s*[:=]\\s*)(?!['"]|\\[REDACTED\\]|Bearer\\s+\\[REDACTED\\])[^\\s,;)}\\]&"']+`,
    'gi'
  );
  return String(raw)
    .replace(/\bBearer\s+[^\s'",;)}\]]+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b/g, '[REDACTED]')
    .replace(quotedKvRe, '$1$2$1$3$4[REDACTED]$4')
    .replace(
      /(^|[ \t])(authorization|set-cookie|cookie|x-auth-token|x-csrf-token|x-xsrf-token)(\s*:\s*)(?!['"])([^\r\n'"]+)/gim,
      (_m, lead, key, sep, val) => {
        const trimmed = val.trim();
        if (/^Bearer\s+\[REDACTED\]$/i.test(trimmed)) return `${lead}${key}${sep}Bearer [REDACTED]`;
        return `${lead}${key}${sep}[REDACTED]`;
      }
    )
    .replace(unquotedKvRe, '$1$2[REDACTED]');
}

function parseMultipartPartHeaders(headerBlock, strict = false) {
  const lines = String(headerBlock || '').split(/\r?\n/);
  const unfolded = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    if (/^[ \t]+/.test(line) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += ` ${line.trim()}`;
    } else {
      unfolded.push(line);
    }
  }
  let contentType = '';
  let dispositionName = '';
  const sanitizedLines = [];
  for (const line of unfolded) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) {
      if (strict) throw new Error(`Malformed multipart part header: ${line.slice(0, 80)}`);
      sanitizedLines.push(redactPlainSensitiveText(line));
      continue;
    }
    const headerName = line.slice(0, colonIdx).trim();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(headerName)) {
      if (strict) throw new Error(`Malformed multipart header name: ${headerName.slice(0, 80)}`);
      sanitizedLines.push(redactPlainSensitiveText(line));
      continue;
    }
    const headerValue = line.slice(colonIdx + 1).trim();
    const lowerName = headerName.toLowerCase();
    if (lowerName === 'content-type') {
      contentType = headerValue;
    } else if (lowerName === 'content-disposition') {
      const nameMatch = headerValue.match(/\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s\r\n]+))/i);
      dispositionName = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? '').trim();
    }
    const safeVal = isSensitiveKey(headerName) ? '[REDACTED]' : redactPlainSensitiveText(headerValue);
    sanitizedLines.push(`${headerName}: ${safeVal}`);
  }
  const eol = String(headerBlock || '').includes('\r\n') ? '\r\n' : '\n';
  return { headersText: sanitizedLines.join(eol), contentType, dispositionName };
}

function redactMultipartText(raw, contentType = undefined, opts = {}) {
  if (raw === null || raw === undefined) return '';
  const strict = Boolean(opts.strict);
  const depth = opts.depth ?? 0;
  const maxDepth = opts.maxDepth ?? 8;
  if (depth > maxDepth) {
    throw new Error(`Multipart nesting exceeded max depth (${maxDepth})`);
  }
  const text = String(raw);
  const boundary = extractMultipartBoundary(contentType, text);
  if (!boundary) {
    if (strict) throw new Error('Multipart payload missing declared boundary');
    return redactPlainSensitiveText(text);
  }
  const delimRe = new RegExp(`(^|\\r?\\n)(--${escapeRegExp(boundary)}(--)?[ \\t]*)(?=\\r?\\n|$)`, 'g');
  const openMatches = [];
  let closingMatch = null;
  let m;
  while ((m = delimRe.exec(text)) !== null) {
    const entry = { start: m.index, end: m.index + m[0].length, lead: m[1], marker: m[2] };
    if (m[3] === '--') {
      closingMatch = entry;
      break;
    }
    openMatches.push(entry);
  }
  if (openMatches.length === 0 || !closingMatch) {
    if (strict) throw new Error(`Multipart payload missing opening or closing boundary (${boundary})`);
    return redactPlainSensitiveText(text);
  }
  const parts = [];
  const preamble = text.slice(0, openMatches[0].start);
  if (preamble) parts.push(redactPlainSensitiveText(preamble));
  for (let i = 0; i < openMatches.length; i++) {
    const cur = openMatches[i];
    const next = i + 1 < openMatches.length ? openMatches[i + 1] : closingMatch;
    parts.push(`${cur.lead}${cur.marker}`);
    const afterMarker = text.slice(cur.end, next.start);
    const lbMatch = afterMarker.match(/^(\r?\n)/);
    if (!lbMatch) {
      if (strict) throw new Error(`Malformed multipart part after boundary (${boundary})`);
      parts.push(redactPlainSensitiveText(afterMarker));
      continue;
    }
    const openEol = lbMatch[1];
    const partRaw = afterMarker.slice(openEol.length);
    const sepMatch = partRaw.match(/\r?\n\r?\n/);
    if (!sepMatch || sepMatch.index === undefined) {
      if (strict) throw new Error(`Malformed multipart part missing header/body separator (${boundary})`);
      parts.push(`${openEol}${redactPlainSensitiveText(partRaw)}`);
      continue;
    }
    const headerBlock = partRaw.slice(0, sepMatch.index);
    const sep = sepMatch[0];
    const partBody = partRaw.slice(sepMatch.index + sep.length);
    const parsedHeaders = parseMultipartPartHeaders(headerBlock, strict);
    let safeBody;
    if (isSensitiveKey(parsedHeaders.dispositionName)) {
      safeBody = '[REDACTED]';
    } else if (/^multipart\//i.test(parsedHeaders.contentType.trim())) {
      safeBody = redactMultipartText(partBody, parsedHeaders.contentType, {
        strict,
        depth: depth + 1,
        maxDepth
      });
    } else {
      safeBody = redactPlainSensitiveText(partBody);
    }
    parts.push(`${openEol}${parsedHeaders.headersText}${sep}${safeBody}`);
  }
  parts.push(`${closingMatch.lead}${closingMatch.marker}`);
  const epilogue = text.slice(closingMatch.end);
  if (epilogue) parts.push(redactPlainSensitiveText(epilogue));
  return parts.join('');
}

function redactSensitiveText(raw) {
  if (raw === null || raw === undefined) return '';
  const text = String(raw);
  if (/^(?:[ \t]*\r?\n)*--[^\r\n]+\r?\n/.test(text) && /Content-(?:Disposition|Type)\s*:/i.test(text)) {
    return redactMultipartText(text, undefined, { strict: false, depth: 0, maxDepth: 8 });
  }
  return redactPlainSensitiveText(text);
}

function redactSensitiveObject(val, seen = new WeakSet()) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') return redactSensitiveText(val);
  if (typeof val !== 'object') return val;
  if (seen.has(val)) return '[Circular]';
  seen.add(val);
  if (Array.isArray(val)) return val.map((item) => redactSensitiveObject(item, seen));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = isSensitiveKey(k) ? '[REDACTED]' : redactSensitiveObject(v, seen);
  }
  return out;
}

function redactSensitiveSnippet(raw) {
  return redactSensitiveText(raw);
}

function cmdPreflight(flags = {}) {
  const ts = loadTypeScript();
  const config = readJson(CONFIG_PATH, detectEnvironment());
  const rules = readJson(RULES_PATH, DEFAULT_RULES);
  const modulesDoc = readJson(MODULES_PATH, { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] });
  const httpCalleeRe = new RegExp(rules.httpCalleeRegex, 'i');
  const detectedStack = detectStack(CWD);
  const detectedFrameworks =
    Array.isArray(detectedStack.frameworks) && detectedStack.frameworks.length
      ? detectedStack.frameworks
      : [detectedStack.framework];
  const requestedList = (
    typeof flags.stack === 'string' && flags.stack.trim()
      ? flags.stack.split(',')
      : detectedFrameworks
  )
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const requestedStackSet = new Set(requestedList);
  const requestedStack = requestedList.join(',') || detectedStack.framework;
  const runAll = requestedStackSet.has('all');
  const runReactRules = runAll || requestedStackSet.has('react') || requestedStackSet.has('vanilla');
  const runVueRules = runAll || requestedStackSet.has('vue');
  const runOpenWcRules = runAll || requestedStackSet.has('openwc');

  const fileToModule = new Map();
  for (const m of modulesDoc.modules || []) {
    for (const np of m.newPaths || []) {
      for (const f of collectSourceFiles(np)) {
        fileToModule.set(f, { name: m.name, layer: m.layer || 1 });
      }
    }
  }

  let files = [];
  if (flags.module) {
    const mod = requireModule(flags.module);
    const set = new Set();
    for (const np of mod.newPaths || []) {
      for (const f of collectSourceFiles(np)) set.add(f);
    }
    files = [...set].sort();
  } else {
    files = collectSourceFiles(config.newRoot);
  }

  const findings = [];
  const pushFinding = (info) =>
    findings.push({
      ...info,
      snippet: redactSensitiveSnippet(info.snippet).replace(/\s+/g, ' ').slice(0, 120)
    });

  const unwrap = (n) => {
    let cur = n;
    while (cur && (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur))) cur = cur.expression;
    return cur;
  };

  const returnsObjOrArray = (fnNode) => {
    if (!fnNode.body) return false;
    if (!ts.isBlock(fnNode.body)) {
      const expr = unwrap(fnNode.body);
      return ts.isObjectLiteralExpression(expr) || ts.isArrayLiteralExpression(expr);
    }
    let found = false;
    const walk = (n) => {
      if (found) return;
      if (ts.isReturnStatement(n) && n.expression) {
        const expr = unwrap(n.expression);
        if (ts.isObjectLiteralExpression(expr) || ts.isArrayLiteralExpression(expr)) {
          found = true;
        }
        return;
      }
      if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n)) return;
      ts.forEachChild(n, walk);
    };
    walk(fnNode.body);
    return found;
  };

  const getLeadingStatementComment = (sf, code, node) => {
    let target = node;
    while (target.parent && !ts.isSourceFile(target.parent) && !ts.isBlock(target.parent)) {
      if (ts.isExpressionStatement(target)) break;
      target = target.parent;
    }
    const pos = target.getFullStart();
    const start = target.getStart(sf);
    const leadingText = code.slice(pos, start);
    const lineIdx = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
    const prevLine = lineIdx > 0 ? code.split('\n')[lineIdx - 1] || '' : '';
    return `${leadingText}\n${prevLine}`;
  };

  const MUTATING_METHODS = new Set(['push', 'splice', 'sort', 'reverse', 'pop', 'shift', 'unshift']);

  for (const absFile of files) {
    const code = fs.readFileSync(absFile, 'utf8');
    const ext = path.extname(absFile).toLowerCase();
    const relFile = toPosixRel(CWD, absFile);
    const modInfo = fileToModule.get(absFile) || { name: '(unmapped)', layer: null };
    const isContractFile =
      modInfo.layer === 3 ||
      modInfo.layer === 2 ||
      (modInfo.layer === null && /(store|service|api|http|util)/i.test(relFile));

    if (runVueRules && (ext === '.vue' || /\.(js|ts|mjs)$/.test(ext))) {
      for (const vf of vueSfc.scanVuePreflight(code, relFile, modInfo, ts)) pushFinding(vf);
    }

    const scanUnits = [];
    if (ext === '.vue') {
      const sfc = vueSfc.parseVueSfc(code);
      for (const blk of sfc.scripts) {
        scanUnits.push({
          text: blk.content,
          lineOffset: blk.startLine - 1,
          kind: blk.isTs ? ts.ScriptKind.TS : ts.ScriptKind.JS,
          isVueScript: true,
          isSetup: Boolean(blk.isSetup)
        });
      }
    } else {
      const kind = ext === '.ts' ? ts.ScriptKind.TS : ext === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
      scanUnits.push({ text: code, lineOffset: 0, kind, isVueScript: false, isSetup: false });
    }

    for (const unit of scanUnits) {
      const sf = ts.createSourceFile(absFile, unit.text, ts.ScriptTarget.Latest, true, unit.kind);

      if (!unit.isVueScript && runOpenWcRules) {
        for (const ofind of scanOpenWcPreflight(ts, sf, unit.text, relFile, modInfo)) pushFinding(ofind);
      }

      const makeBase = (node, rule, severity, advice) => {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 + unit.lineOffset;
        return {
          rule,
          severity,
          file: relFile,
          line,
          loc: `${relFile}:${line}`,
          module: modInfo.name,
          layer: modInfo.layer,
          snippet: redactSensitiveSnippet(node.getText(sf)).replace(/\s+/g, ' ').slice(0, 120),
          advice
        };
      };

      const stateVarScopes = [new Set()];
      const hasStateVar = (name) => stateVarScopes.some((s) => s.has(name));

      const inspectContractCandidate = (fnName, fnNode, anchorNode) => {
        if (!isContractFile || !fnNode || !fnNode.body) return;
        const startLine = sf.getLineAndCharacterOfPosition(anchorNode.getStart(sf)).line + 1;
        const endLine = sf.getLineAndCharacterOfPosition(fnNode.getEnd()).line + 1;
        if (endLine - startLine + 1 < 4) return;

        let decisionCount = 0;
        let hasObjOrMathOrHttp = false;
        const walk = (n) => {
          if (
            ts.isIfStatement(n) ||
            ts.isConditionalExpression(n) ||
            ts.isCaseClause(n) ||
            ts.isCatchClause(n)
          ) {
            decisionCount++;
          } else if (ts.isObjectLiteralExpression(n)) {
            hasObjOrMathOrHttp = true;
          } else if (
            ts.isBinaryExpression(n) &&
            [
              ts.SyntaxKind.AsteriskToken,
              ts.SyntaxKind.SlashToken,
              ts.SyntaxKind.PlusToken,
              ts.SyntaxKind.MinusToken
            ].includes(n.operatorToken.kind)
          ) {
            hasObjOrMathOrHttp = true;
          } else if (ts.isCallExpression(n)) {
            const c = n.expression.getText(sf).replace(/\s+/g, '');
            if (httpCalleeRe.test(c)) hasObjOrMathOrHttp = true;
          }
          ts.forEachChild(n, walk);
        };
        walk(fnNode.body);

        if (decisionCount === 0 && hasObjOrMathOrHttp) {
          pushFinding({
            ...makeBase(
              anchorNode,
              'CONTRACT_HOTSPOT_CANDIDATE',
              'INFO',
              `无分支纯组装/计算/请求函数 [${fnName}]（${endLine - startLine + 1} 行），建议补 Golden Input→Output 契约单测校验字段名、类型与公式`
            ),
            snippet: fnName
          });
        }
      };

      const isPiniaDefineStoreCall = (n) =>
        Boolean(n && ts.isCallExpression(n) && /(^|\.)defineStore$/.test(n.expression.getText(sf).replace(/\s+/g, '')));

      const visit = (node) => {
        const isFnScope =
          ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node);
        if (isFnScope) stateVarScopes.push(new Set());

        if (!unit.isVueScript) {
          // Track local React state & Zustand store variables inside current scope
          if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer)) {
            const initCallee = node.initializer.expression.getText(sf).replace(/\s+/g, '');
            if (/^(?:React\.)?useState$/.test(initCallee) && ts.isArrayBindingPattern(node.name)) {
              const first = node.name.elements[0];
              if (first && ts.isBindingElement(first) && ts.isIdentifier(first.name)) {
                stateVarScopes[stateVarScopes.length - 1].add(first.name.text);
              }
            } else if (/^(?:.*\.)?use[A-Z]\w*Store$/.test(initCallee) && ts.isIdentifier(node.name)) {
              stateVarScopes[stateVarScopes.length - 1].add(node.name.text);
            }
          }

          if (runReactRules && ts.isCallExpression(node)) {
            const callee = node.expression.getText(sf).replace(/\s+/g, '');

            // Rule 1: ZUSTAND_UNSHALLOW_OBJECT_SELECTOR (HIGH)
            if (/^(?:.*\.)?use[A-Z]\w*Store$/.test(callee) && node.arguments.length === 1) {
              const sel = unwrap(node.arguments[0]);
              if ((ts.isArrowFunction(sel) || ts.isFunctionExpression(sel)) && returnsObjOrArray(sel)) {
                pushFinding(
                  makeBase(
                    node,
                    'ZUSTAND_UNSHALLOW_OBJECT_SELECTOR',
                    'HIGH',
                    'Zustand selector 返回新对象/数组字面量且未包裹 useShallow 或传比较器，React 18 下极易引发无限重渲染'
                  )
                );
              }
            }

            // Rules 2, 3, 4: useEffect / useLayoutEffect checks
            if (/^(?:React\.)?(?:useEffect|useLayoutEffect)$/.test(callee) && node.arguments.length >= 1) {
              const cb = unwrap(node.arguments[0]);
              if (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) {
                const cbBodyText = cb.body.getText(sf);
                let hasAsyncOrSub = false;
                let hasWriteHttpOrSideEffect = false;
                let hasStateOrHttp = false;
                let hasCleanup = false;
                const hasCancelFlag =
                  cbBodyText.includes('AbortController') ||
                  /\b(cancelled|canceled|ignore|ignored|isMounted|mounted|aborted|active)\b/i.test(cbBodyText);
                const hasRefGuard = /\.current\b/.test(cbBodyText);

                const walkCb = (n, inNestedFn) => {
                  if (!inNestedFn && ts.isReturnStatement(n) && n.expression) {
                    const re = unwrap(n.expression);
                    if (
                      ts.isArrowFunction(re) ||
                      ts.isFunctionExpression(re) ||
                      ts.isIdentifier(re) ||
                      ts.isCallExpression(re)
                    ) {
                      hasCleanup = true;
                    }
                  }
                  const nextNested =
                    inNestedFn ||
                    ts.isFunctionDeclaration(n) ||
                    ts.isFunctionExpression(n) ||
                    ts.isArrowFunction(n);
                  if (ts.isAwaitExpression(n)) hasAsyncOrSub = true;
                  if (ts.isCallExpression(n)) {
                    const c = n.expression.getText(sf).replace(/\s+/g, '');
                    if (httpCalleeRe.test(c)) {
                      hasAsyncOrSub = true;
                      hasStateOrHttp = true;
                    }
                    if (/\.(post|put|delete|patch)$/i.test(c) || /^(?:window\.)?open$|^Modal\.confirm$/.test(c)) {
                      hasWriteHttpOrSideEffect = true;
                    }
                    if (/\.then$/.test(c) || /^(?:window\.)?(?:addEventListener|setInterval|setTimeout)$/.test(c)) {
                      hasAsyncOrSub = true;
                    }
                    if (/^set[A-Z]\w*$/.test(c) || /(^|\.)dispatch$/.test(c)) {
                      hasStateOrHttp = true;
                    }
                  }
                  ts.forEachChild(n, (child) => walkCb(child, nextNested));
                };
                walkCb(cb.body, false);

                // Rule 2: EFFECT_UNSTABLE_OR_MISSING_DEPS (HIGH)
                const commentText = getLeadingStatementComment(sf, unit.text, node);
                if (/eslint-disable/i.test(commentText) && /exhaustive-deps/i.test(commentText)) {
                  pushFinding(
                    makeBase(
                      node,
                      'EFFECT_UNSTABLE_OR_MISSING_DEPS',
                      'HIGH',
                      '手动屏蔽了 react-hooks/exhaustive-deps，请核对是否漏监听老分支 prop 变化或存在过期闭包'
                    )
                  );
                } else if (node.arguments.length === 1 && hasStateOrHttp) {
                  pushFinding(
                    makeBase(
                      node,
                      'EFFECT_UNSTABLE_OR_MISSING_DEPS',
                      'HIGH',
                      'useEffect 缺少依赖数组且内部含请求/状态更新，每次渲染都会重复触发'
                    )
                  );
                } else if (node.arguments.length >= 2 && ts.isArrayLiteralExpression(node.arguments[1])) {
                  const hasUnstable = node.arguments[1].elements.some((el) => {
                    const u = unwrap(el);
                    return (
                      ts.isObjectLiteralExpression(u) ||
                      ts.isArrayLiteralExpression(u) ||
                      ts.isArrowFunction(u) ||
                      ts.isFunctionExpression(u)
                    );
                  });
                  if (hasUnstable) {
                    pushFinding(
                      makeBase(
                        node,
                        'EFFECT_UNSTABLE_OR_MISSING_DEPS',
                        'HIGH',
                        '依赖数组含内联对象/数组/函数字面量，每次渲染引用变化易引发死循环或重复请求'
                      )
                    );
                  }
                }

                // Rule 3: EFFECT_ASYNC_STALE_CLOSURE_OR_NO_CLEANUP (HIGH)
                if (/^(?:React\.)?useEffect$/.test(callee) && hasAsyncOrSub && !hasCleanup && !hasCancelFlag) {
                  pushFinding(
                    makeBase(
                      node,
                      'EFFECT_ASYNC_STALE_CLOSURE_OR_NO_CLEANUP',
                      'HIGH',
                      'useEffect 含异步请求/订阅/定时器但无 cleanup 函数或取消/mounted 标记，易引发卸载更新或竞态串数据'
                    )
                  );
                }

                // Rule 4: EFFECT_STRICTMODE_NON_IDEMPOTENT (MEDIUM)
                if (
                  /^(?:React\.)?useEffect$/.test(callee) &&
                  node.arguments.length >= 2 &&
                  hasWriteHttpOrSideEffect &&
                  !hasRefGuard &&
                  !hasCleanup
                ) {
                  pushFinding(
                    makeBase(
                      node,
                      'EFFECT_STRICTMODE_NON_IDEMPOTENT',
                      'MEDIUM',
                      'useEffect 内含写请求/弹窗副作用且无 ref 守卫或清理逻辑，React 18 StrictMode 开发态会双触发'
                    )
                  );
                }
              }
            }

            // Rule 5: DIRECT_STATE_MUTATION_IN_HANDLER (MEDIUM)
            if (
              ts.isPropertyAccessExpression(node.expression) &&
              MUTATING_METHODS.has(node.expression.name.text) &&
              ts.isIdentifier(node.expression.expression) &&
              hasStateVar(node.expression.expression.text)
            ) {
              pushFinding(
                makeBase(
                  node,
                  'DIRECT_STATE_MUTATION_IN_HANDLER',
                  'MEDIUM',
                  `直接原地修改 state/store 引用 [${node.expression.expression.text}.${node.expression.name.text}]，React 18 浅比较可能跳过重渲染`
                )
              );
            }
          }
        }

        // Rule 6: CONTRACT_HOTSPOT_CANDIDATE (INFO)
        const isExported = Boolean(
          node.modifiers && node.modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        );
        const isPiniaSetupFn =
          node.parent &&
          ts.isBlock(node.parent) &&
          node.parent.parent &&
          (ts.isArrowFunction(node.parent.parent) || ts.isFunctionExpression(node.parent.parent)) &&
          isPiniaDefineStoreCall(node.parent.parent.parent);
        const isPiniaSetupVar =
          node.parent &&
          ts.isVariableDeclarationList(node.parent) &&
          node.parent.parent &&
          ts.isVariableStatement(node.parent.parent) &&
          node.parent.parent.parent &&
          ts.isBlock(node.parent.parent.parent) &&
          node.parent.parent.parent.parent &&
          (ts.isArrowFunction(node.parent.parent.parent.parent) || ts.isFunctionExpression(node.parent.parent.parent.parent)) &&
          isPiniaDefineStoreCall(node.parent.parent.parent.parent.parent);
        const isPiniaOptionsSection = (objParent) => {
          const propAssign = objParent?.parent;
          if (!propAssign || !ts.isPropertyAssignment(propAssign)) return false;
          const secName = ts.isIdentifier(propAssign.name) ? propAssign.name.text : '';
          if (secName !== 'actions' && secName !== 'getters') return false;
          const storeObj = propAssign.parent;
          return Boolean(storeObj && ts.isObjectLiteralExpression(storeObj) && isPiniaDefineStoreCall(storeObj.parent));
        };
        const isVueSetupTopFn = unit.isVueScript && unit.isSetup && node.parent && ts.isSourceFile(node.parent);
        const isVueSetupTopVar =
          unit.isVueScript &&
          unit.isSetup &&
          node.parent &&
          ts.isVariableDeclarationList(node.parent) &&
          node.parent.parent &&
          ts.isVariableStatement(node.parent.parent) &&
          node.parent.parent.parent &&
          ts.isSourceFile(node.parent.parent.parent);

        if (ts.isFunctionDeclaration(node) && node.name && (isExported || isPiniaSetupFn || isVueSetupTopFn)) {
          inspectContractCandidate(node.name.text, node, node);
        } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
          const init = unwrap(node.initializer);
          if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
            const stmtExported = Boolean(
              node.parent?.parent &&
                ts.isVariableStatement(node.parent.parent) &&
                node.parent.parent.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
            );
            if (stmtExported || isPiniaSetupVar || isVueSetupTopVar) {
              inspectContractCandidate(node.name.text, init, node);
            }
          }
        } else if (
          ts.isPropertyAssignment(node) &&
          (ts.isArrowFunction(unwrap(node.initializer)) || ts.isFunctionExpression(unwrap(node.initializer))) &&
          node.parent &&
          ts.isObjectLiteralExpression(node.parent)
        ) {
          const parentObj = node.parent;
          const grand = parentObj.parent;
          const isStoreOrExportObj =
            (grand && ts.isExportAssignment(grand)) ||
            (grand &&
              ts.isCallExpression(grand) &&
              /create$/.test(grand.expression.getText(sf).replace(/\s+/g, ''))) ||
            (grand &&
              ts.isArrowFunction(grand) &&
              grand.parent &&
              ts.isCallExpression(grand.parent) &&
              /create$/.test(grand.parent.expression.getText(sf).replace(/\s+/g, ''))) ||
            isPiniaOptionsSection(parentObj);
          if (isStoreOrExportObj) {
            const pName =
              ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : '(method)';
            inspectContractCandidate(pName, unwrap(node.initializer), node);
          }
        } else if (ts.isMethodDeclaration(node) && node.parent && ts.isObjectLiteralExpression(node.parent)) {
          const grand = node.parent.parent;
          const isStoreOrExportObj =
            (grand && ts.isExportAssignment(grand)) ||
            (grand &&
              ts.isArrowFunction(grand) &&
              grand.parent &&
              ts.isCallExpression(grand.parent) &&
              /create$/.test(grand.parent.expression.getText(sf).replace(/\s+/g, ''))) ||
            isPiniaOptionsSection(node.parent);
          if (isStoreOrExportObj && node.name) {
            inspectContractCandidate(node.name.getText(sf), node, node);
          }
        }

        ts.forEachChild(node, visit);
        if (isFnScope) stateVarScopes.pop();
      };

      visit(sf);
    }
  }

  const high = findings.filter((f) => f.severity === 'HIGH');
  const medium = findings.filter((f) => f.severity === 'MEDIUM');
  const hotspots = findings.filter((f) => f.severity === 'INFO');

  ensureDir(PARITY_DIR);
  const reportPath = path.join(PARITY_DIR, 'preflight-report.md');
  const fmtList = (arr) =>
    arr.length
      ? arr.map((f) => `- **[${f.rule}]** \`${f.loc}\` (模块: \`${f.module}\`)\n  - 片段: \`${f.snippet}\`\n  - 建议: ${f.advice}`)
      : ['- 无'];
  const reportLines = [
    `# 提测前终检报告（Preflight · 技术栈: ${requestedStack}）`,
    '',
    `- 生成时间：\`${new Date().toISOString()}\``,
    `- 目标技术栈：\`${requestedStack}\`（自动探测：\`${detectedStack.framework}\`）`,
    `- 扫描范围：\`${flags.module ? `模块 ${flags.module}` : config.newRoot}\`（共 ${files.length} 个源码文件）`,
    `- 检出统计：**HIGH ${high.length}** | **MEDIUM ${medium.length}** | 契约单测热点 (INFO) **${hotspots.length}**`,
    '',
    `## 一、HIGH 高危运行时隐患（共 ${high.length} 处）`,
    ...fmtList(high),
    '',
    `## 二、MEDIUM 中危隐患（共 ${medium.length} 处）`,
    ...fmtList(medium),
    '',
    `## 三、契约单测热点候选（Layer 3 / Layer 2 无分支纯组装与计算，共 ${hotspots.length} 处）`,
    ...fmtList(hotspots)
  ];
  fs.writeFileSync(reportPath, reportLines.join('\n') + '\n', 'utf8');

  appendHistory('PREFLIGHT_SCAN', {
    stack: requestedStack,
    scope: flags.module || config.newRoot,
    scannedFiles: files.length,
    high: high.length,
    medium: medium.length,
    contractHotspots: hotspots.length
  });

  const result = {
    stack: requestedStack,
    scannedFiles: files.length,
    summary: { high: high.length, medium: medium.length, contractHotspots: hotspots.length },
    findings,
    reportPath: '.parity/preflight-report.md'
  };

  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`✅ 提测前终检完成（扫描 ${files.length} 个文件）-> .parity/preflight-report.md`);
  console.log(`   HIGH: ${high.length} | MEDIUM: ${medium.length} | 契约单测热点: ${hotspots.length}`);
}

const E2E_AUTH_PROFILE_PATH = path.join(PARITY_DIR, 'e2e-auth-profile.json');
const E2E_REPORT_PATH = path.join(PARITY_DIR, 'e2e-report.md');
const E2E_DEFAULT_LOGIN_HOSTS = ['login.microsoftonline.com', 'auth0.com', 'okta.com'];
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeE2eError(code, status, message, exitCode, historyAction = null) {
  const err = makeCliError(message, exitCode);
  err.code = code;
  err.e2eStatus = status;
  err.historyAction = historyAction;
  return err;
}

function canonicalizeWithMissingTail(targetPath) {
  let cur = path.resolve(targetPath);
  const missingSegments = [];
  while (true) {
    if (fs.existsSync(cur)) {
      try {
        const realExisting = fs.realpathSync(cur);
        return missingSegments.length > 0 ? path.join(realExisting, ...missingSegments) : realExisting;
      } catch {
        return path.resolve(targetPath);
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return path.resolve(targetPath);
    }
    missingSegments.unshift(path.basename(cur));
    cur = parent;
  }
}

function resolveTargetDirInfo(dirArg, baseDir = CWD) {
  const targetDir = path.resolve(baseDir, dirArg || '../parity-e2e');
  const checkPair = (a, b) => {
    const rel = path.relative(a, b);
    const isSame = rel === '';
    const isOutside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
    return { rel, isSame, isInside: isSame || !isOutside };
  };
  let info = checkPair(baseDir, targetDir);
  if (!info.isInside) {
    const realBase = canonicalizeWithMissingTail(baseDir);
    const realTarget = canonicalizeWithMissingTail(targetDir);
    const realInfo = checkPair(realBase, realTarget);
    if (realInfo.isInside) info = realInfo;
  }
  return {
    targetDir,
    relTarget: info.rel || targetDir,
    isSameAsCwd: info.isSame,
    isInsideRepo: info.isInside
  };
}

function findExecutableInPath(candidates) {
  const pathEnv = process.env.PATH || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const bin of candidates) {
    for (const dir of dirs) {
      const full = path.join(dir, bin);
      try {
        if (fs.statSync(full).isFile()) {
          fs.accessSync(full, fs.constants.X_OK);
          return full;
        }
      } catch {}
    }
  }
  return null;
}

function detectLocalBrowserChannel() {
  const explicitPath = process.env.PARITY_BROWSER_PATH;
  if (explicitPath && fs.existsSync(explicitPath)) {
    if (/msedge|edge/i.test(explicitPath)) return 'msedge';
    if (/chromium/i.test(explicitPath)) return 'chromium';
    return 'chrome';
  }
  if (process.platform === 'darwin') {
    if (fs.existsSync('/Applications/Google Chrome.app')) return 'chrome';
    if (fs.existsSync('/Applications/Microsoft Edge.app')) return 'msedge';
  } else if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LocalAppData].filter(Boolean);
    for (const r of roots) {
      if (fs.existsSync(path.join(r, 'Google/Chrome/Application/chrome.exe'))) return 'chrome';
    }
    for (const r of roots) {
      if (fs.existsSync(path.join(r, 'Microsoft/Edge/Application/msedge.exe'))) return 'msedge';
    }
  } else {
    if (findExecutableInPath(['google-chrome', 'google-chrome-stable'])) return 'chrome';
    if (findExecutableInPath(['chromium', 'chromium-browser'])) return 'chromium';
    if (findExecutableInPath(['microsoft-edge'])) return 'msedge';
  }
  return 'chrome';
}

function deriveE2eApiRegex(rules, authProfile = null) {
  let raw = (rules && rules.apiUrlRegex) || DEFAULT_RULES.apiUrlRegex;
  let cleaned = raw
    .replace(/^\^/, '')
    .replace(/\|https\?:\\?\/\\?\/(?=[\)|]|$)/gi, '')
    .replace(/https\?:\\?\/\\?\/\|/gi, '')
    .trim();
  if (!cleaned || cleaned === '()' || cleaned === '(?:)') {
    cleaned = '(\\/api\\/|\\/v\\d+\\/)';
  }
  try {
    new RegExp(cleaned, 'i');
  } catch {
    cleaned = '(\\/api\\/|\\/v\\d+\\/)';
  }
  const extraCandidates = [
    ...new Set([
      ...((authProfile && authProfile.devProxyPrefixes) || []),
      ...((authProfile && authProfile.authEndpoints) || [])
    ])
  ];
  const extraPrefixes = extraCandidates.filter((p) => {
    try {
      return typeof p === 'string' && p.startsWith('/') && p.length > 1 && !new RegExp(cleaned, 'i').test(`${p}/test`);
    } catch {
      return false;
    }
  });
  if (extraPrefixes.length > 0) {
    cleaned = `(?:${cleaned}|${extraPrefixes.map(escapeRegExp).join('|')})`;
  }
  return cleaned;
}

function resolveProjectRootFromSourceDir(srcDir) {
  const abs = path.resolve(CWD, srcDir);
  if (fs.existsSync(path.join(abs, 'package.json'))) return abs;
  const parent = path.dirname(abs);
  if (fs.existsSync(path.join(parent, 'package.json'))) return parent;
  return parent;
}

function extractConfigHints(projectDir) {
  const proxyPrefixes = new Set();
  let port = null;
  const configNames = [
    'vite.config.ts',
    'vite.config.js',
    'vite.config.mjs',
    'vite.config.cjs',
    'webpack.config.js',
    'webpack.config.ts',
    'webpack.config.cjs',
    'webpack.config.mjs'
  ];
  for (const name of configNames) {
    const full = path.join(projectDir, name);
    if (!fs.existsSync(full)) continue;
    let text = '';
    try {
      text = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    if (port === null) {
      const portMatch = text.match(/\bport\s*:\s*(\d{2,5})\b/);
      if (portMatch) port = Number(portMatch[1]);
    }
    const proxyIdx = text.search(/\bproxy\s*:\s*\{/);
    if (proxyIdx !== -1) {
      const slice = text.slice(proxyIdx, proxyIdx + 1600);
      const re = /['"](\/[a-zA-Z0-9_-][^'"]*)['"]\s*:\s*(?:\{|['"])/g;
      let m;
      while ((m = re.exec(slice)) !== null) {
        const prefix = m[1].replace(/^\^/, '');
        if (prefix.length > 1) proxyPrefixes.add(prefix);
      }
    }
  }
  const pkgPath = path.join(projectDir, 'package.json');
  const pkg = fs.existsSync(pkgPath) ? readJson(pkgPath, {}) : {};
  const scriptsText = `${pkg.scripts?.dev || ''} ${pkg.scripts?.start || ''}`;
  if (port === null) {
    const m = scriptsText.match(/(?:--port[= ]|PORT=)(\d{2,5})/);
    if (m) port = Number(m[1]);
  }
  return {
    port,
    proxyPrefixes: [...proxyPrefixes],
    deps: { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
  };
}

function detectProjectAuthProfile(config, { refresh = false } = {}) {
  const rawExisting = refresh ? {} : readJson(E2E_AUTH_PROFILE_PATH, {});
  const existing = rawExisting && typeof rawExisting === 'object' && !Array.isArray(rawExisting) ? rawExisting : {};
  const baseProfile = refresh ? {} : structuredClone(existing);
  const seedSet = (arr, filterFn = null) => {
    const s = new Set();
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === 'string' && item.trim() && (!filterFn || filterFn(item))) {
          s.add(item);
        }
      }
    }
    return s;
  };
  const mergeProfileArray = (existingArr, detectedSet, { dropNoneWhenNonEmpty = false } = {}) => {
    const nonStrings = Array.isArray(existingArr) ? existingArr.filter((x) => typeof x !== 'string') : [];
    const strSet = new Set();
    if (Array.isArray(existingArr)) {
      for (const item of existingArr) {
        if (typeof item === 'string' && item.trim()) strSet.add(item);
      }
    }
    for (const item of detectedSet) {
      if (typeof item === 'string' && item.trim()) strSet.add(item);
    }
    let strings = [...strSet];
    if (dropNoneWhenNonEmpty) {
      const nonNone = strings.filter((x) => x !== 'none');
      if (nonNone.length > 0 || nonStrings.length > 0) strings = nonNone;
      else if (strings.length === 0) strings = ['none'];
    }
    strings.sort();
    return [...strings, ...nonStrings];
  };
  const mechanisms = seedSet(existing.mechanisms, (m) => m !== 'none');
  let usesCookies = Boolean(existing.usesCookies);
  let hasFormLoginRoute = false;
  const localStorageKeys = seedSet(existing.localStorageKeys);
  const sessionStorageKeys = seedSet(existing.sessionStorageKeys);
  const authRoutes = seedSet(existing.authRoutes);
  const customAuthRoutes = seedSet(existing.customAuthRoutes);
  const authEndpoints = seedSet(existing.authEndpoints);
  const loginHosts = seedSet(existing.loginHosts);
  const devProxyPrefixes = seedSet(existing.devProxyPrefixes);

  const newHints = extractConfigHints(CWD);
  newHints.proxyPrefixes.forEach((p) => devProxyPrefixes.add(p));

  const legacyProjectDir = resolveProjectRootFromSourceDir(config.legacyRoot);
  const legacyHints = fs.existsSync(legacyProjectDir)
    ? extractConfigHints(legacyProjectDir)
    : { port: null, proxyPrefixes: [], deps: {} };
  legacyHints.proxyPrefixes.forEach((p) => devProxyPrefixes.add(p));

  const allDepNames = [...Object.keys(newHints.deps), ...Object.keys(legacyHints.deps)].join(' ');
  if (/msal|oidc|keycloak|auth0|okta|saml/i.test(allDepNames)) {
    mechanisms.add('oauth-sso');
  }

  const rules = fs.existsSync(RULES_PATH) ? readJson(RULES_PATH, DEFAULT_RULES) : DEFAULT_RULES;
  const normalizeAuthRoute = (raw) => {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    const clean = withSlash.replace(/\/+$/, '');
    return clean.length > 1 ? clean : null;
  };
  const defaultAuthRoutes = DEFAULT_RULES.authRoutePatterns.map(normalizeAuthRoute).filter(Boolean);
  const defaultAuthRouteSet = new Set(defaultAuthRoutes.map((r) => r.toLowerCase()));
  const configuredAuthRoutes = (Array.isArray(rules?.authRoutePatterns) ? rules.authRoutePatterns : defaultAuthRoutes)
    .map(normalizeAuthRoute)
    .filter(Boolean);
  const existingCustomAuthRoutes = (Array.isArray(existing.customAuthRoutes) ? existing.customAuthRoutes : [])
    .map(normalizeAuthRoute)
    .filter(Boolean);
  const allAuthRoutePatterns = [...new Set([...defaultAuthRoutes, ...configuredAuthRoutes, ...existingCustomAuthRoutes])]
    .sort((a, b) => b.length - a.length);
  const extraAuthRoutePatterns = [...new Set([...configuredAuthRoutes, ...existingCustomAuthRoutes])]
    .filter((r) => !defaultAuthRouteSet.has(r.toLowerCase()))
    .sort((a, b) => b.length - a.length);
  const allPatternBodies = allAuthRoutePatterns.map((p) => escapeRegExp(p.slice(1)));
  const extraPatternBodies = extraAuthRoutePatterns.map((p) => escapeRegExp(p.slice(1)));
  const oauthSsoRe =
    extraPatternBodies.length > 0
      ? new RegExp(
          `\\/oauth|\\/sso\\b|msal|oidc|keycloak|saml|login\\.microsoftonline|\\/(?:${extraPatternBodies.join('|')})(?=[/'"\`?\\s]|$)`,
          'i'
        )
      : /\/oauth|\/sso\b|msal|oidc|keycloak|saml|login\.microsoftonline/i;
  const routeReSource = `['"](\\/(?:${allPatternBodies.join('|')})(?:\\/[a-zA-Z0-9_-]+)?)['"]`;
  const epPatternBodies = [
    ...extraPatternBodies,
    'oauth\\/token',
    'oauth\\/authorize',
    'refresh',
    'logout',
    'current-?user',
    'me'
  ];
  const epReSource = `['"](\\/(?:[^'"\\s]{1,78}\\/)?(?:${epPatternBodies.join('|')}))['"]`;

  const AUTH_KEY_RE = /token|auth|user|session|csrf|xsrf|jwt|sso|oauth|tenant|role|perm/i;
  const filesToScan = [
    ...collectSourceFiles(config.newRoot),
    ...(fs.existsSync(path.resolve(CWD, config.legacyRoot)) ? collectSourceFiles(config.legacyRoot) : [])
  ];

  // Strictly scan source files only — never read .env* secret values
  for (const absFile of filesToScan) {
    let text = '';
    try {
      text = fs.readFileSync(absFile, 'utf8');
    } catch {
      continue;
    }
    if (oauthSsoRe.test(text)) {
      mechanisms.add('oauth-sso');
    }
    if (/withCredentials\s*:\s*true|credentials\s*:\s*['"]include['"]|document\.cookie|Cookies\.get|X-CSRF-Token|X-XSRF-TOKEN/i.test(text)) {
      mechanisms.add('cookie-session');
      usesCookies = true;
    }
    if (/Authorization|Bearer\s+|x-auth-token/i.test(text)) {
      mechanisms.add('token-storage');
    }

    let m;
    const lsRe = /\blocalStorage\.(?:getItem|setItem)\(\s*['"]([^'"]+)['"]/g;
    while ((m = lsRe.exec(text)) !== null) {
      if (AUTH_KEY_RE.test(m[1])) {
        localStorageKeys.add(m[1]);
        mechanisms.add('token-storage');
      }
    }
    const ssRe = /\bsessionStorage\.(?:getItem|setItem)\(\s*['"]([^'"]+)['"]/g;
    while ((m = ssRe.exec(text)) !== null) {
      if (AUTH_KEY_RE.test(m[1])) {
        sessionStorageKeys.add(m[1]);
        mechanisms.add('token-storage');
      }
    }
    const routeRe = new RegExp(routeReSource, 'gi');
    while ((m = routeRe.exec(text)) !== null) {
      authRoutes.add(m[1]);
      if (/^\/(?:login|signin)$/i.test(m[1])) hasFormLoginRoute = true;
    }
    const epRe = new RegExp(epReSource, 'gi');
    while ((m = epRe.exec(text)) !== null) {
      authEndpoints.add(m[1]);
    }
    const hostRe = /https?:\/\/([a-zA-Z0-9.-]*(?:login\.microsoftonline\.com|auth0\.com|okta\.com|sso\.[a-zA-Z0-9.-]+|keycloak\.[a-zA-Z0-9.-]+))(?=[/"'`\s]|$)/gi;
    while ((m = hostRe.exec(text)) !== null) {
      loginHosts.add(m[1]);
    }
  }

  if (hasFormLoginRoute && !mechanisms.has('oauth-sso')) {
    mechanisms.add('form-login');
  }
  const mergedMechanisms = mergeProfileArray(baseProfile.mechanisms, mechanisms, { dropNoneWhenNonEmpty: true });
  const existingPorts =
    baseProfile.detectedPorts && typeof baseProfile.detectedPorts === 'object' && !Array.isArray(baseProfile.detectedPorts)
      ? baseProfile.detectedPorts
      : {};
  const mergedPorts = {
    ...existingPorts,
    oldPort: existingPorts.oldPort !== undefined && existingPorts.oldPort !== null ? existingPorts.oldPort : legacyHints.port,
    newPort: existingPorts.newPort !== undefined && existingPorts.newPort !== null ? existingPorts.newPort : newHints.port
  };
  const hasManualNeedsAuth = !refresh && typeof baseProfile.manualNeedsAuth === 'boolean';
  const profile = {
    ...baseProfile,
    detectedAt: new Date().toISOString(),
    mechanisms: mergedMechanisms,
    needsAuth: hasManualNeedsAuth ? baseProfile.manualNeedsAuth : mergedMechanisms.some((x) => x !== 'none'),
    usesCookies,
    localStorageKeys: mergeProfileArray(baseProfile.localStorageKeys, localStorageKeys),
    sessionStorageKeys: mergeProfileArray(baseProfile.sessionStorageKeys, sessionStorageKeys),
    authRoutes: mergeProfileArray(baseProfile.authRoutes, authRoutes),
    customAuthRoutes: mergeProfileArray(baseProfile.customAuthRoutes, customAuthRoutes),
    authEndpoints: mergeProfileArray(baseProfile.authEndpoints, authEndpoints),
    loginHosts: mergeProfileArray(baseProfile.loginHosts, loginHosts),
    devProxyPrefixes: mergeProfileArray(baseProfile.devProxyPrefixes, devProxyPrefixes),
    detectedPorts: mergedPorts,
    readySelector: baseProfile.readySelector !== undefined ? baseProfile.readySelector : null
  };

  ensureDir(PARITY_DIR);
  writeJson(E2E_AUTH_PROFILE_PATH, profile);
  return profile;
}

function isUrlReachable(urlStr, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    try {
      const u = new URL(urlStr);
      const client = u.protocol === 'https:' ? https : http;
      const req = client.get(u, { timeout: timeoutMs }, (res) => {
        res.resume();
        const code = res.statusCode || 0;
        finish((code >= 200 && code < 400) || code === 401 || code === 403);
      });
      req.on('error', () => finish(false));
      req.on('timeout', () => {
        req.destroy();
        finish(false);
      });
    } catch {
      finish(false);
    }
  });
}

function probeRuntimeAuth(urlStr, authProfile = null, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };
    try {
      const u = new URL(urlStr);
      const client = u.protocol === 'https:' ? https : http;
      const loginHosts = [...new Set([...E2E_DEFAULT_LOGIN_HOSTS, ...((authProfile && authProfile.loginHosts) || [])])];
      const authRoutes = [
        ...new Set([
          ...DEFAULT_RULES.authRoutePatterns,
          ...((authProfile && authProfile.authRoutes) || []),
          ...((authProfile && authProfile.customAuthRoutes) || [])
        ])
      ];
      const req = client.get(u, { timeout: timeoutMs }, (res) => {
        const code = res.statusCode || 0;
        const loc = typeof res.headers.location === 'string' ? res.headers.location : null;
        res.resume();
        if (code === 401 || code === 403) {
          finish({ requiresAuth: true, reason: `HTTP ${code}`, location: loc });
          return;
        }
        if (code >= 300 && code < 400 && loc) {
          try {
            const locUrl = new URL(loc, urlStr);
            const hostLower = locUrl.hostname.toLowerCase();
            const pathLower = locUrl.pathname.toLowerCase();
            const hostHit = loginHosts.some((h) => h && hostLower.includes(h.toLowerCase()));
            const routeHit = authRoutes.some((r) => {
              const nr = String(r || '').toLowerCase();
              return nr && (pathLower === nr || pathLower.startsWith(`${nr}/`));
            });
            if (hostHit || routeHit) {
              finish({ requiresAuth: true, reason: `HTTP ${code} -> ${locUrl.pathname}`, location: locUrl.href });
              return;
            }
          } catch {}
        }
        finish({ requiresAuth: false, reason: null, location: null });
      });
      req.on('error', () => finish({ requiresAuth: false, reason: null, location: null }));
      req.on('timeout', () => {
        req.destroy();
        finish({ requiresAuth: false, reason: null, location: null });
      });
    } catch {
      finish({ requiresAuth: false, reason: null, location: null });
    }
  });
}

async function waitForUrl(urlStr, timeoutMs = 45000, getEarlyFailure = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const early = getEarlyFailure ? getEarlyFailure() : null;
    if (early) return { ok: false, failure: early };
    if (await isUrlReachable(urlStr, 1500)) return { ok: true, failure: null };
    const afterProbe = getEarlyFailure ? getEarlyFailure() : null;
    if (afterProbe) return { ok: false, failure: afterProbe };
    await new Promise((r) => setTimeout(r, 500));
    const afterSleep = getEarlyFailure ? getEarlyFailure() : null;
    if (afterSleep) return { ok: false, failure: afterSleep };
  }
  return { ok: false, failure: null };
}

function detectDevStartCommand(projectDir, preferredPort) {
  const pkgPath = path.join(projectDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  const pkg = readJson(pkgPath, {});
  const scripts = pkg.scripts || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  if (scripts.dev) {
    const isVite = Boolean(deps.vite || scripts.dev.includes('vite'));
    return isVite ? `npm run dev -- --port ${preferredPort}` : 'npm run dev';
  }
  if (scripts.start) return 'npm run start';
  return null;
}

function parseCommandArgv(cmdStr) {
  if (typeof cmdStr !== 'string' || !cmdStr.trim()) {
    throw makeCliError('启动命令不能为空', 2);
  }
  if (SHELL_METACHAR_RE.test(cmdStr)) {
    throw makeCliError('拒绝执行含 shell 元字符的启动命令（禁止 ; & | ^ ( ) < > % ! ` $( 换行）', 2);
  }
  let argv;
  try {
    argv = tokenizeCommand(cmdStr.trim());
  } catch (err) {
    throw makeCliError(err.message || '启动命令存在未闭合引号', 2);
  }
  if (argv.length === 0) {
    throw makeCliError('启动命令不能为空', 2);
  }
  return argv;
}

function quoteWinCmdArg(tok) {
  const s = String(tok);
  if (SHELL_METACHAR_RE.test(s) || s.includes('"')) {
    throw makeCliError('拒绝在 Windows ComSpec 中传递含 shell 元字符或双引号的参数', 2);
  }
  if (s.length === 0 || /[\s\t]/.test(s)) {
    const escaped = s.replace(/(\\+)$/, '$1$1');
    return `"${escaped}"`;
  }
  return s;
}

function resolveSafeSpawnTarget(bin, args = [], opts = {}) {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  if (platform !== 'win32') {
    return { bin, args, windowsVerbatimArguments: false };
  }
  if (
    /^npm(?:\.cmd)?$/i.test(bin) &&
    env.npm_execpath &&
    /\.(?:m?c?js)$/i.test(env.npm_execpath)
  ) {
    return { bin: process.execPath, args: [env.npm_execpath, ...args], windowsVerbatimArguments: false };
  }
  if (/\.(?:cmd|bat)$|^(?:npm|npx|yarn|pnpm)$/i.test(bin)) {
    const innerCmd = [bin, ...args].map(quoteWinCmdArg).join(' ');
    return {
      bin: env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${innerCmd}"`],
      windowsVerbatimArguments: true
    };
  }
  return { bin, args, windowsVerbatimArguments: false };
}

function spawnDetachedServer(cmdStr, cwd, port) {
  const [rawBin, ...rawArgs] = parseCommandArgv(cmdStr);
  const target = resolveSafeSpawnTarget(rawBin, rawArgs);
  const logLines = [];
  const pushLog = (chunk) => {
    const lines = String(chunk).split('\n').filter((l) => l.trim());
    logLines.push(...lines);
    if (logLines.length > 20) logLines.splice(0, logLines.length - 20);
  };
  let spawnError = null;
  let exited = false;
  let exitCode = null;
  let exitSignal = null;
  const child = spawn(target.bin, target.args, {
    cwd,
    shell: false,
    detached: true,
    ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), BROWSER: 'none' }
  });
  child.on('error', (err) => {
    spawnError = err;
    pushLog(`spawn error (${err.code || 'ERROR'}): ${err.message}`);
  });
  child.on('exit', (code, signal) => {
    exited = true;
    exitCode = code;
    exitSignal = signal;
  });
  child.stdout?.on('data', pushLog);
  child.stderr?.on('data', pushLog);
  const getFailure = () => {
    if (spawnError) {
      return {
        code: 'SERVER_SPAWN_ERROR',
        message: `进程启动失败 (${spawnError.code || 'ERROR'}): ${spawnError.message}`
      };
    }
    if (exited) {
      return {
        code: 'SERVER_EXITED_EARLY',
        message: `进程在端口就绪前提前退出 (code=${exitCode}, signal=${exitSignal || 'none'})`
      };
    }
    return null;
  };
  let killed = false;
  const kill = async () => {
    if (killed || !child.pid || spawnError || exited) return;
    killed = true;
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        try { child.kill(); } catch {}
      }
      return;
    }
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  };
  return { child, getFailure, getLogs: () => redactSensitiveText(logLines.slice(-15).join('\n')), kill };
}

function buildAuthCaptureScript(channel, oldUrl, newUrl = '') {
  return `import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const AUTH_SIDE = (process.env.AUTH_SIDE || '').toLowerCase();
const DEFAULT_OLD_URL = process.env.OLD_URL || ${JSON.stringify(oldUrl)};
const DEFAULT_NEW_URL = process.env.NEW_URL || ${JSON.stringify(newUrl || oldUrl)};
const TARGET_URL = process.env.TARGET_URL || (AUTH_SIDE === 'new' ? DEFAULT_NEW_URL : DEFAULT_OLD_URL);
const CHANNEL = process.env.PW_CHANNEL || ${JSON.stringify(channel)};
const BROWSER_PATH = process.env.PARITY_BROWSER_PATH || '';
const DATA_DIR = process.env.PARITY_DATA_DIR || '.parity';
const PROFILE_PATH = path.join(DATA_DIR, 'auth-profile.json');
const AUTH_FILE_NAME = AUTH_SIDE === 'old' ? 'auth-old.json' : AUTH_SIDE === 'new' ? 'auth-new.json' : 'auth.json';
const SESSION_FILE_NAME =
  AUTH_SIDE === 'old' ? 'auth-session-old.json' : AUTH_SIDE === 'new' ? 'auth-session-new.json' : 'auth-session.json';
const SIDE_SUFFIX = AUTH_SIDE === 'old' ? '-old' : AUTH_SIDE === 'new' ? '-new' : '';
const AUTH_PATH = path.join(DATA_DIR, AUTH_FILE_NAME);
const SESSION_PATH = path.join(DATA_DIR, SESSION_FILE_NAME);
const SHARED_AUTH_PATH = path.join(DATA_DIR, 'auth.json');
const SHARED_SESSION_PATH = path.join(DATA_DIR, 'auth-session.json');

function lockFilePermissions(filePath) {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Windows NTFS does not support POSIX chmod bits
  }
}

fs.mkdirSync(DATA_DIR, { recursive: true });
let profile = {};
try {
  if (fs.existsSync(PROFILE_PATH)) profile = JSON.parse(fs.readFileSync(PROFILE_PATH, 'utf8'));
} catch {}

console.log('🔐 检测到项目鉴权画像:', JSON.stringify({
  side: AUTH_SIDE || 'shared',
  targetUrl: TARGET_URL,
  mechanisms: profile.mechanisms || ['unknown'],
  localStorageKeys: profile.localStorageKeys || [],
  sessionStorageKeys: profile.sessionStorageKeys || []
}));
console.log('👉 请在弹出的浏览器窗口中完成登录，进入业务首页后直接关闭窗口，认证态会自动保存并继续流水线。');

const targetOrigin = new URL(TARGET_URL).origin;
const launchOpts = { headless: false };
if (BROWSER_PATH && fs.existsSync(BROWSER_PATH)) {
  launchOpts.executablePath = BROWSER_PATH;
} else {
  launchOpts.channel = CHANNEL;
}
const browser = await chromium.launch(launchOpts);
const context = await browser.newContext();
const page = await context.newPage();

let saving = false;
async function snapshotAuth() {
  if (saving || page.isClosed()) return;
  saving = true;
  try {
    const curUrl = page.url();
    if (!curUrl || !curUrl.startsWith(targetOrigin)) return;
    await context.storageState({ path: AUTH_PATH });
    lockFilePermissions(AUTH_PATH);
    if (!SIDE_SUFFIX || !fs.existsSync(SHARED_AUTH_PATH)) {
      fs.copyFileSync(AUTH_PATH, SHARED_AUTH_PATH);
      lockFilePermissions(SHARED_AUTH_PATH);
    }
    const storeDump = await page.evaluate(() => {
      const ls = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        ls[k] = localStorage.getItem(k);
      }
      const ss = {};
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        ss[k] = sessionStorage.getItem(k);
      }
      return { origin: window.location.origin, localStorage: ls, sessionStorage: ss, capturedAt: new Date().toISOString() };
    });
    const payload = JSON.stringify(storeDump, null, 2) + '\\n';
    fs.writeFileSync(SESSION_PATH, payload, 'utf8');
    lockFilePermissions(SESSION_PATH);
    if (!SIDE_SUFFIX || !fs.existsSync(SHARED_SESSION_PATH)) {
      fs.writeFileSync(SHARED_SESSION_PATH, payload, 'utf8');
      lockFilePermissions(SHARED_SESSION_PATH);
    }
  } catch {
  } finally {
    saving = false;
  }
}

page.on('load', () => { void snapshotAuth(); });
page.on('framenavigated', () => { void snapshotAuth(); });
const timer = setInterval(() => { void snapshotAuth(); }, 1500);

await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});

await new Promise((resolve) => {
  page.on('close', resolve);
  browser.on('disconnected', resolve);
});
clearInterval(timer);
await browser.close().catch(() => {});
console.log('✅ 认证态采集完成:', fs.existsSync(AUTH_PATH) ? AUTH_PATH : '(未检测到目标域名 Cookie/Storage)');
`;
}

function buildRunE2eScript() {
  return `import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SHELL_METACHAR_RE = /[;&|^()<>%!\`\\r\\n]|\\$\\(/;
const action = process.argv[2] || '';
const extraArgs = process.argv.slice(3);
const configPath = path.resolve('.parity', 'e2e-config.json');

if (!fs.existsSync(configPath)) {
  console.error('❌ 缺少 .parity/e2e-config.json，请先在业务仓库运行 parity.mjs e2e-init');
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

function quoteWinCmdArg(tok) {
  const s = String(tok);
  if (SHELL_METACHAR_RE.test(s) || s.includes('"')) {
    console.error('❌ 拒绝在 Windows ComSpec 中传递含 shell 元字符或双引号的参数');
    process.exit(2);
  }
  if (s.length === 0 || /[\\s\\t]/.test(s)) {
    const escaped = s.replace(/(\\\\+)$/, '$1$1');
    return \`"\${escaped}"\`;
  }
  return s;
}

function resolveSpawn(bin, args) {
  if (process.platform !== 'win32') return { bin, args, windowsVerbatimArguments: false };
  if (
    /^npm(?:\\.cmd)?$/i.test(bin) &&
    process.env.npm_execpath &&
    /\\.(?:m?c?js)$/i.test(process.env.npm_execpath)
  ) {
    return { bin: process.execPath, args: [process.env.npm_execpath, ...args], windowsVerbatimArguments: false };
  }
  if (/\\.(?:cmd|bat)$|^(?:npm|npx|yarn|pnpm)$/i.test(bin)) {
    const innerCmd = [bin, ...args].map(quoteWinCmdArg).join(' ');
    return {
      bin: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', \`"\${innerCmd}"\`],
      windowsVerbatimArguments: true
    };
  }
  return { bin, args, windowsVerbatimArguments: false };
}

function runPlaywright(pwArgs, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  const cliCandidates = [
    path.resolve('node_modules/@playwright/test/cli.js'),
    path.resolve('node_modules/playwright/cli.js')
  ];
  for (const cliJs of cliCandidates) {
    if (fs.existsSync(cliJs)) {
      const res = spawnSync(process.execPath, [cliJs, ...pwArgs], { stdio: 'inherit', shell: false, env });
      process.exit(res.status ?? 1);
    }
  }
  const target = resolveSpawn('npx', ['playwright', ...pwArgs]);
  const res = spawnSync(target.bin, target.args, {
    stdio: 'inherit',
    shell: false,
    ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    env
  });
  process.exit(res.status ?? 1);
}

const baseEnv = {
  OLD_URL: process.env.OLD_URL || config.oldUrl,
  NEW_URL: process.env.NEW_URL || config.newUrl,
  PW_CHANNEL: process.env.PW_CHANNEL || config.channel,
  PARITY_API_REGEX: process.env.PARITY_API_REGEX || config.apiRegex
};

switch (action) {
  case 'install': {
    const target = resolveSpawn('npm', [
      'install',
      '-D',
      '@playwright/test',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund'
    ]);
    const res = spawnSync(target.bin, target.args, {
      stdio: 'inherit',
      shell: false,
      ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' }
    });
    process.exit(res.status ?? 1);
    break;
  }
  case 'auth': {
    const side = (process.env.AUTH_SIDE || 'old').toLowerCase();
    const targetUrl = process.env.TARGET_URL || (side === 'new' ? baseEnv.NEW_URL : baseEnv.OLD_URL);
    const res = spawnSync(process.execPath, ['auth-capture.mjs', ...extraArgs], {
      stdio: 'inherit',
      shell: false,
      env: { ...baseEnv, AUTH_SIDE: side, TARGET_URL: targetUrl }
    });
    process.exit(res.status ?? 1);
    break;
  }
  case 'codegen': {
    const storagePath = fs.existsSync('.parity/auth-old.json') ? '.parity/auth-old.json' : '.parity/auth.json';
    const pwArgs = ['codegen', \`--channel=\${baseEnv.PW_CHANNEL}\`];
    if (fs.existsSync(storagePath)) pwArgs.push(\`--load-storage=\${storagePath}\`);
    pwArgs.push(baseEnv.OLD_URL, ...extraArgs);
    runPlaywright(pwArgs, baseEnv);
    break;
  }
  case 'record': {
    runPlaywright(['test', ...extraArgs], { ...baseEnv, PARITY_MODE: 'record' });
    break;
  }
  case 'verify': {
    runPlaywright(['test', ...extraArgs], { ...baseEnv, PARITY_MODE: 'verify' });
    break;
  }
  case 'verify:headed': {
    runPlaywright(['test', '--headed', ...extraArgs], {
      ...baseEnv,
      PARITY_MODE: 'verify',
      PARITY_HEADED: '1'
    });
    break;
  }
  default:
    console.error('用法: node run-e2e.mjs <install|auth|codegen|record|verify|verify:headed>');
    process.exit(1);
}
`;
}

function validateE2eUrl(urlStr, label, allowRemote = false) {
  let u;
  try {
    u = new URL(urlStr);
  } catch {
    throw makeCliError(`无效的 ${label} URL: ${urlStr}`, 2);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw makeCliError(`${label} 仅支持 http: 或 https: 协议: ${urlStr}`, 2);
  }
  const host = u.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host) && !allowRemote) {
    throw makeCliError(
      `拒绝访问非回环地址 ${label}: ${urlStr}（默认仅允许 localhost / 127.0.0.1 / ::1；如确需远程地址，请显式传 --allow-remote-url）`,
      2
    );
  }
  return urlStr;
}

function resolveDefaultUrls(flags, authProfile) {
  const oldPort = authProfile?.detectedPorts?.oldPort || 3000;
  let newPort = authProfile?.detectedPorts?.newPort || 5173;
  if (newPort === oldPort) newPort = oldPort === 5173 ? 5174 : 5173;
  const allowRemote = Boolean(flags['allow-remote-url']);
  const oldUrl = validateE2eUrl(flags['old-url'] || `http://localhost:${oldPort}`, '--old-url', allowRemote);
  const newUrl = validateE2eUrl(flags['new-url'] || `http://localhost:${newPort}`, '--new-url', allowRemote);
  return { oldUrl, newUrl };
}

function cmdE2eInit(flags = {}) {
  const dirInfo = resolveTargetDirInfo(flags.dir || '../parity-e2e', CWD);
  const { targetDir, relTarget, isSameAsCwd, isInsideRepo } = dirInfo;
  if (isSameAsCwd) {
    throw makeCliError('拒绝将 E2E 目录初始化到当前业务仓库根目录（--dir 不能为 .）', 2);
  }
  if (isInsideRepo && !flags['allow-inside-repo']) {
    throw makeCliError(
      `拒绝将 E2E 目录初始化到业务仓库内部 (${relTarget})；请使用仓库外目录（如 ../parity-e2e）或显式传 --allow-inside-repo`,
      2
    );
  }

  const pkgPath = path.join(targetDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    let existingPkg;
    try {
      existingPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch {
      throw makeCliError(`目标目录已存在无法解析的 package.json，拒绝覆盖: ${pkgPath}`, 2);
    }
    const isParityE2ePkg =
      Boolean(existingPkg && existingPkg.$parityE2e === true) ||
      Boolean(existingPkg && existingPkg.name === 'parity-e2e-runner');
    if (!isParityE2ePkg) {
      throw makeCliError(
        `目标目录已存在业务 package.json（缺少 "$parityE2e": true 且 name 不是 "parity-e2e-runner"），即使使用 --force 也拒绝覆盖: ${pkgPath}`,
        2
      );
    }
  }

  const config = readJson(CONFIG_PATH, detectEnvironment());
  const rules = readJson(RULES_PATH, DEFAULT_RULES);
  const authProfile = detectProjectAuthProfile(config, {
    refresh: Boolean(flags['refresh-auth-profile'])
  });
  const derivedApiRegex = deriveE2eApiRegex(rules, authProfile);
  const channel = flags.channel || detectLocalBrowserChannel();
  const { oldUrl, newUrl } = resolveDefaultUrls(flags, authProfile);
  const force = Boolean(flags.force);

  const modulesDoc = readJson(MODULES_PATH, { modules: [] });
  const layer1Mods = (modulesDoc.modules || []).filter((m) => (m.layer || 1) === 1);

  ensureDir(targetDir);
  ensureDir(path.join(targetDir, '.parity'));

  const created = [];
  const skipped = [];

  const writeIfAllowed = (fileName, content, allowOverwrite = false) => {
    const dest = path.join(targetDir, fileName);
    if (fs.existsSync(dest) && !force && !allowOverwrite) {
      skipped.push(fileName);
      return;
    }
    ensureDir(path.dirname(dest));
    fs.writeFileSync(dest, content, 'utf8');
    created.push(fileName);
  };

  writeIfAllowed(
    '.parity/auth-profile.json',
    JSON.stringify(authProfile, null, 2) + '\n',
    Boolean(flags['refresh-auth-profile'])
  );
  writeIfAllowed(
    '.parity/e2e-config.json',
    JSON.stringify(
      {
        oldUrl,
        newUrl,
        channel,
        apiRegex: derivedApiRegex
      },
      null,
      2
    ) + '\n'
  );

  const pkgContent =
    JSON.stringify(
      {
        $parityE2e: true,
        name: 'parity-e2e-runner',
        private: true,
        type: 'module',
        version: '1.1.0',
        scripts: {
          install: 'node run-e2e.mjs install',
          auth: 'node run-e2e.mjs auth',
          codegen: 'node run-e2e.mjs codegen',
          record: 'node run-e2e.mjs record',
          verify: 'node run-e2e.mjs verify',
          'verify:headed': 'node run-e2e.mjs verify:headed'
        }
      },
      null,
      2
    ) + '\n';
  writeIfAllowed('package.json', pkgContent);

  writeIfAllowed('run-e2e.mjs', buildRunE2eScript());
  writeIfAllowed('auth-capture.mjs', buildAuthCaptureScript(channel, oldUrl, newUrl));

  const pwConfigContent = `import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /parity-e2e\\.spec\\.ts/,
  timeout: 60_000,
  retries: 0,
  use: {
    headless: process.env.PARITY_HEADED !== '1'
  }
});
`;
  writeIfAllowed('playwright.config.ts', pwConfigContent);

  const specSrc = path.join(SCRIPT_DIR, 'parity-e2e.spec.ts');
  const specDest = path.join(targetDir, 'parity-e2e.spec.ts');
  if (!fs.existsSync(specSrc)) {
    throw makeCliError(`未找到 E2E 模板文件: ${specSrc}`, 1);
  }
  if (fs.existsSync(specDest) && !force) {
    skipped.push('parity-e2e.spec.ts');
  } else {
    fs.copyFileSync(specSrc, specDest);
    created.push('parity-e2e.spec.ts');
  }

  writeIfAllowed(
    '.gitignore',
    [
      'node_modules/',
      '.parity/har/',
      '.parity/golden/',
      '.parity/auth-profile.json',
      '.parity/auth.json',
      '.parity/auth-old.json',
      '.parity/auth-new.json',
      '.parity/auth-session.json',
      '.parity/auth-session-old.json',
      '.parity/auth-session-new.json',
      'test-results/',
      'playwright-report/'
    ].join('\n') + '\n'
  );

  const layer1List = layer1Mods.length
    ? layer1Mods.map((m) => `- \`${m.name}\`：${m.summary || ''}（新路径：\`${(m.newPaths || []).join(', ')}\`）`).join('\n')
    : '- （未读取到第 1 层模块，可手动对照业务主路由挑选 5~10 条 P0 流程）';
  const guideContent = `# 仓库外独立 Playwright 双端黑盒对拍指南（Option B）

本目录独立于业务仓库之外，**不修改业务仓库的 \`package.json\` 或 lockfile**，并通过 \`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1\` 跳过浏览器下载、直接复用本机 \`${channel}\`。
所有脚本均通过 \`run-e2e.mjs\` 跨平台调度，兼容 macOS / Linux / Windows PowerShell / CMD（无 POSIX \`KEY=val\` 前缀与单引号依赖）。

## 自动探测的项目鉴权画像（已写入 \`.parity/e2e-auth-profile.json\`）
- 鉴权方式：\`${authProfile.mechanisms.join(', ')}\`（需登录：\`${authProfile.needsAuth ? '是' : '否'}\`，Cookie：\`${authProfile.usesCookies ? '是' : '否'}\`）
- 需跨端口同步的 \`localStorage\` key：${authProfile.localStorageKeys.length ? authProfile.localStorageKeys.map((k) => `\`${k}\``).join(', ') : '未检出'}
- 需跨端口同步的 \`sessionStorage\` key：${authProfile.sessionStorageKeys.length ? authProfile.sessionStorageKeys.map((k) => `\`${k}\``).join(', ') : '未检出'}
- 派生的 API 匹配正则 \`PARITY_API_REGEX\`：\`${derivedApiRegex}\`

## 一键运行（推荐，无需手敲安装 / auth / record / verify）
回到业务仓库根目录直接执行：
\`\`\`bash
node .github/skills/migrate-core/scripts/parity.mjs e2e-run
\`\`\`
仅当项目需要登录且尚无认证态（或检测跳回登录页 / API 返回 401/403 / 出现密码框）时，会自动弹出本机 \`${channel}\` 浏览器，你完成登录后关窗即可自动续跑。

## 手动调试命令（跨平台，可选）
- 安装：\`cd ${relTarget} && npm run install\`
- 重录认证态（含 \`sessionStorage\`，支持 \`AUTH_SIDE=old|new\` 与 \`TARGET_URL\`）：\`npm run auth\`
- 录老分支：\`npm run record\`（\`${oldUrl}\`）
- 验新分支：\`npm run verify\`（\`${newUrl}\`）
- 有头调试：\`npm run verify:headed\`

## 离线 / 内网隔离（Air-Gapped）环境配置
1. 提前在有网环境下载 \`@playwright/test\` 离线包或准备内部 npm registry，然后在 \`${relTarget}\` 执行：
   \`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install -D @playwright/test --ignore-scripts --no-audit --no-fund\`
2. 若本机 Chrome / Edge / Chromium 不在默认安装目录或 Linux \`PATH\` 中，设置环境变量 \`PARITY_BROWSER_PATH\` 指向可执行文件绝对路径。
3. 执行 \`parity.mjs e2e-run\` 时附带 \`--no-install\`，跳过在线安装检测。

## 推荐优先覆盖的第 1 层核心页面模块
${layer1List}
`;
  writeIfAllowed('E2E-GUIDE.md', guideContent);

  if (fs.existsSync(PARITY_DIR)) {
    appendHistory('E2E_SCAFFOLD_CREATED', {
      dir: relTarget,
      channel,
      oldUrl,
      newUrl,
      authMechanisms: authProfile.mechanisms,
      needsAuth: authProfile.needsAuth,
      created,
      skipped
    });
  }

  const log = (...args) => {
    if (!flags.json) console.log(...args);
  };
  log(`✅ 仓库外 Playwright 独立对拍目录已就绪: ${relTarget}（业务仓库 package.json 零改动）`);
  log(`   鉴权画像: ${authProfile.mechanisms.join(', ')} (needsAuth=${authProfile.needsAuth}) | 浏览器: ${channel} | API正则: ${derivedApiRegex}`);
  log(`   新建/更新: ${created.join(', ') || '无'} | 已存在跳过: ${skipped.join(', ') || '无'}`);
  log(`   一键开跑: node .github/skills/migrate-core/scripts/parity.mjs e2e-run`);
}

function writeE2eReport({ status, mode, relTarget, channel, oldUrl, newUrl, derivedApiRegex, authProfile, output }) {
  ensureDir(PARITY_DIR);
  const redactedOutput = redactSensitiveText(output || '(无输出)').slice(-12000);
  const lines = [
    '# 仓库外 Playwright 双端黑盒对拍报告（E2E）',
    '',
    `- 时间：\`${new Date().toISOString()}\``,
    `- 状态：**${status}** | 模式：\`${mode}\` | 目录：\`${relTarget}\``,
    `- 浏览器：\`${channel}\` | 老分支：\`${redactSensitiveText(oldUrl)}\` | 新分支：\`${redactSensitiveText(newUrl)}\``,
    `- API 匹配正则：\`${derivedApiRegex}\``,
    `- 鉴权画像：\`${authProfile.mechanisms.join(', ')}\` (needsAuth: \`${authProfile.needsAuth}\`, localStorageKeys: ${authProfile.localStorageKeys.length}, sessionStorageKeys: ${authProfile.sessionStorageKeys.length})`,
    '',
    '## 执行输出',
    '```text',
    redactedOutput,
    '```'
  ];
  fs.writeFileSync(E2E_REPORT_PATH, redactSensitiveText(lines.join('\n') + '\n'), 'utf8');
}

function validateGoldenManifest(targetDir, currentLegacyHead, allowStaleGolden) {
  const manifestPath = path.join(targetDir, '.parity/golden/manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      ok: false,
      error: `缺少金标准清单 .parity/golden/manifest.json（${manifestPath}），请先运行 parity.mjs e2e-run --mode record`
    };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return { ok: false, error: `金标准清单解析失败: ${err.message}` };
  }
  if (!manifest || manifest.schemaVersion !== 2) {
    return {
      ok: false,
      error: `金标准清单 schemaVersion 无效（期望 2，实际 ${manifest?.schemaVersion}），请重录 --mode record`
    };
  }
  const caseEntries = manifest.cases && typeof manifest.cases === 'object' ? Object.entries(manifest.cases) : [];
  if (caseEntries.length < 1) {
    return { ok: false, error: '金标准清单至少需要 1 条已录制用例，请先运行 parity.mjs e2e-run --mode record' };
  }
  if (currentLegacyHead) {
    const issues = [];
    if (!manifest.legacyHead) {
      issues.push('manifest.legacyHead 缺失或为 null');
    } else if (manifest.legacyHead !== currentLegacyHead) {
      issues.push(`manifest.legacyHead=${String(manifest.legacyHead).slice(0, 7)} != 当前 legacy HEAD=${currentLegacyHead.slice(0, 7)}`);
    }
    for (const [caseName, entry] of caseEntries) {
      const caseHead = entry && typeof entry === 'object' ? entry.legacyHead : null;
      if (!caseHead) {
        issues.push(`用例 ${caseName} 缺少 legacyHead`);
      } else if (caseHead !== currentLegacyHead) {
        issues.push(`用例 ${caseName} legacyHead=${String(caseHead).slice(0, 7)} != ${currentLegacyHead.slice(0, 7)}`);
      }
    }
    if (issues.length > 0) {
      const msg = `金标准已过期或缺少基线 SHA（${issues.join('; ')}）`;
      if (!allowStaleGolden) {
        return { ok: false, error: `${msg}；请重录 --mode record 或显式传 --allow-stale-golden` };
      }
      console.warn(`⚠️ ${msg}，已通过 --allow-stale-golden 继续校验。`);
      return { ok: true, warning: msg };
    }
  }
  return { ok: true, warning: null };
}

async function cmdE2eRun(flags = {}) {
  const mode = flags.mode || 'all';
  if (!['all', 'auth', 'record', 'verify'].includes(mode)) {
    throw makeCliError(`无效的 --mode: ${mode}（仅支持 all|auth|record|verify）`, 1);
  }
  const dirInfo = resolveTargetDirInfo(flags.dir || '../parity-e2e', CWD);
  const { targetDir, relTarget, isSameAsCwd, isInsideRepo } = dirInfo;
  if (isSameAsCwd) {
    throw makeCliError('拒绝将 E2E 目录指向当前业务仓库根目录（--dir 不能为 .）', 2);
  }
  if (isInsideRepo && !flags['allow-inside-repo']) {
    throw makeCliError(
      `拒绝将 E2E 目录指向业务仓库内部 (${relTarget})；请使用仓库外目录（如 ../parity-e2e）或显式传 --allow-inside-repo`,
      2
    );
  }
  if (flags['old-cmd']) parseCommandArgv(flags['old-cmd']);
  if (flags['new-cmd']) parseCommandArgv(flags['new-cmd']);

  const config = readJson(CONFIG_PATH, detectEnvironment());
  const rules = readJson(RULES_PATH, DEFAULT_RULES);
  const authProfile = detectProjectAuthProfile(config, {
    refresh: Boolean(flags['refresh-auth-profile'])
  });
  const derivedApiRegex = deriveE2eApiRegex(rules, authProfile);
  const channel = flags.channel || detectLocalBrowserChannel();
  const { oldUrl, newUrl } = resolveDefaultUrls(flags, authProfile);
  const currentLegacyHead = getLegacyHead(config);
  const allowRealWrites = Boolean(flags['allow-real-writes'] || authProfile.allowRealWrites);
  const allowStaleGolden = Boolean(flags['allow-stale-golden']);

  if (
    !fs.existsSync(path.join(targetDir, 'parity-e2e.spec.ts')) ||
    !fs.existsSync(path.join(targetDir, 'auth-capture.mjs')) ||
    !fs.existsSync(path.join(targetDir, 'package.json')) ||
    !fs.existsSync(path.join(targetDir, 'run-e2e.mjs'))
  ) {
    cmdE2eInit({
      ...flags,
      dir: flags.dir || '../parity-e2e',
      channel,
      'old-url': oldUrl,
      'new-url': newUrl,
      'refresh-auth-profile': false
    });
  }
  ensureDir(path.join(targetDir, '.parity'));
  writeJson(path.join(targetDir, '.parity/auth-profile.json'), authProfile);
  writeJson(path.join(targetDir, '.parity/e2e-config.json'), {
    oldUrl,
    newUrl,
    channel,
    apiRegex: derivedApiRegex
  });

  const pwPkgMarker = path.join(targetDir, 'node_modules/@playwright/test/package.json');
  const pwCliCandidates = [
    path.join(targetDir, 'node_modules/@playwright/test/cli.js'),
    path.join(targetDir, 'node_modules/playwright/cli.js')
  ];
  const pwBinName = process.platform === 'win32' ? 'playwright.cmd' : 'playwright';
  const pwLocalBin = path.join(targetDir, 'node_modules/.bin', pwBinName);

  const log = (...args) => {
    if (!flags.json) console.log(...args);
  };
  if (
    !fs.existsSync(pwPkgMarker) &&
    !pwCliCandidates.some((p) => fs.existsSync(p)) &&
    !fs.existsSync(pwLocalBin) &&
    !flags['no-install']
  ) {
    log(`📦 正在仓库外独立目录 ${relTarget} 自动安装 @playwright/test（跳过浏览器下载，业务仓库 package.json 零改动）...`);
    const installTarget = resolveSafeSpawnTarget('npm', [
      'install',
      '-D',
      '@playwright/test',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund'
    ]);
    const installRes = spawnSync(installTarget.bin, installTarget.args, {
      cwd: targetDir,
      shell: false,
      ...(installTarget.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      stdio: 'inherit',
      env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' }
    });
    if (installRes.status !== 0) {
      throw makeCliError(`在 ${relTarget} 安装 @playwright/test 失败，请检查 npm registry 是否可访问该包。`, 1);
    }
  }

  const runPw = (args, extraEnv = {}, inheritStdio = false) => {
    const env = { ...process.env, ...extraEnv };
    const stdio = inheritStdio ? 'inherit' : 'pipe';
    for (const cliJs of pwCliCandidates) {
      if (fs.existsSync(cliJs)) {
        return spawnSync(process.execPath, [cliJs, ...args], {
          cwd: targetDir,
          env,
          shell: false,
          encoding: 'utf8',
          stdio
        });
      }
    }
    if (fs.existsSync(pwLocalBin)) {
      const target = resolveSafeSpawnTarget(pwLocalBin, args);
      return spawnSync(target.bin, target.args, {
        cwd: targetDir,
        env,
        shell: false,
        ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        encoding: 'utf8',
        stdio
      });
    }
    const target = resolveSafeSpawnTarget('npx', ['playwright', ...args]);
    return spawnSync(target.bin, target.args, {
      cwd: targetDir,
      env,
      shell: false,
      ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      encoding: 'utf8',
      stdio
    });
  };

  const spawnedServers = [];
  let combinedOutput = '';
  let reauthed = false;

  const finalizeAndReport = ({ status, exitCode, historyAction, output, warning = null }) => {
    writeE2eReport({
      status,
      mode,
      relTarget,
      channel,
      oldUrl,
      newUrl,
      derivedApiRegex,
      authProfile,
      output
    });
    if (historyAction) {
      appendHistory(historyAction, {
        mode,
        status,
        dir: relTarget,
        channel,
        authMechanisms: authProfile.mechanisms,
        reauthed
      });
    }
    const summaryPayload = {
      status,
      mode,
      dir: relTarget,
      channel,
      oldUrl,
      newUrl,
      apiRegex: derivedApiRegex,
      authMechanisms: authProfile.mechanisms,
      reauthed,
      ...(warning ? { warning } : {}),
      reportPath: '.parity/e2e-report.md'
    };
    if (flags.json) {
      console.log(JSON.stringify(summaryPayload, null, 2));
    } else if (exitCode === 0) {
      console.log(
        status === 'RECORDED'
          ? '✅ 老分支 Playwright 金标准录制完成！报告: .parity/e2e-report.md'
          : '✅ 双端 Playwright 黑盒对拍通过！报告: .parity/e2e-report.md'
      );
    } else {
      console.error(`❌ 双端 Playwright 黑盒对拍失败 (${status})，详见 .parity/e2e-report.md`);
    }
    process.exitCode = exitCode;
  };

  const ensureServer = async (label, urlStr, projectDir, customCmd) => {
    const alreadyReachable = await isUrlReachable(urlStr);
    if (alreadyReachable) {
      if (!flags['reuse-running'] && !flags['no-autostart']) {
        throw makeE2eError(
          'PORT_ALREADY_IN_USE',
          'SERVER_FAILED',
          `PORT_ALREADY_IN_USE: ${label} 端口已被占用 (${urlStr})；为避免误用陈旧服务，请先释放端口，或显式传 --reuse-running / --no-autostart`,
          4,
          'E2E_SERVER_FAILED'
        );
      }
      log(`✅ ${label} 已就绪（复用运行中服务）: ${urlStr}`);
      return;
    }
    if (flags['no-autostart']) {
      throw makeE2eError(
        'SERVER_NOT_RUNNING',
        'SERVER_FAILED',
        `${label} 未就绪 (${urlStr})，且已指定 --no-autostart`,
        4,
        'E2E_SERVER_FAILED'
      );
    }
    const port = new URL(urlStr).port || (urlStr.startsWith('https:') ? '443' : '80');
    const cmdStr = customCmd || detectDevStartCommand(projectDir, port);
    if (!cmdStr) {
      throw makeE2eError(
        'START_CMD_MISSING',
        'SERVER_FAILED',
        `未在 ${projectDir} 检测到 dev/start 启动脚本，请手动启动 ${label} 至 ${urlStr} 或传 --old-cmd/--new-cmd`,
        4,
        'E2E_SERVER_FAILED'
      );
    }
    log(`🚀 正在自动启动 ${label}: ${cmdStr} (${urlStr})`);
    const srv = spawnDetachedServer(cmdStr, projectDir, port);
    spawnedServers.push(srv);
    const waitRes = await waitForUrl(urlStr, 45000, () => srv.getFailure());
    if (!waitRes.ok) {
      await srv.kill();
      const idx = spawnedServers.indexOf(srv);
      if (idx !== -1) spawnedServers.splice(idx, 1);
      const errCode = waitRes.failure?.code || 'SERVER_TIMEOUT';
      const detail = waitRes.failure ? waitRes.failure.message : `启动超时 (${urlStr})`;
      const logs = srv.getLogs();
      throw makeE2eError(
        errCode,
        'SERVER_FAILED',
        `${label} ${detail}。\n最近输出:\n${logs || '(无输出)'}\n提示：若老分支需要特定旧版 Node 环境，请手动启动 ${label} 至 ${urlStr} 后加 --reuse-running 重试。`,
        4,
        'E2E_SERVER_FAILED'
      );
    }
    log(`✅ ${label} 启动完成: ${urlStr}`);
  };

  const runAuthCapture = (side = 'old', targetUrl = oldUrl) => {
    log(`🔐 检测到认证机制 [${authProfile.mechanisms.join(', ')}]，正在打开本机 ${channel} 浏览器采集 ${side} 端登录态（关窗自动继续）...`);
    const capRes = spawnSync(process.execPath, ['auth-capture.mjs'], {
      cwd: targetDir,
      shell: false,
      stdio: 'inherit',
      env: {
        ...process.env,
        AUTH_SIDE: side,
        TARGET_URL: targetUrl,
        OLD_URL: oldUrl,
        NEW_URL: newUrl,
        PW_CHANNEL: channel
      }
    });
    if (capRes.status !== 0) {
      throw makeE2eError(
        'AUTH_CAPTURE_FAILED',
        'AUTH_FAILED',
        `认证态采集异常退出（side=${side}, code=${capRes.status}）。`,
        5,
        'E2E_AUTH_FAILED'
      );
    }
  };

  const basePwEnv = {
    OLD_URL: oldUrl,
    NEW_URL: newUrl,
    PW_CHANNEL: channel,
    ...(flags.headed ? { PARITY_HEADED: '1' } : {}),
    ...(allowRealWrites ? { PARITY_ALLOW_REAL_WRITES: '1' } : {}),
    ...(allowStaleGolden ? { PARITY_ALLOW_STALE_GOLDEN: '1' } : {}),
    ...(currentLegacyHead ? { PARITY_LEGACY_HEAD: currentLegacyHead } : {}),
    ...(process.env.PARITY_BROWSER_PATH ? { PARITY_BROWSER_PATH: process.env.PARITY_BROWSER_PATH } : {}),
    ...(process.env.PARITY_API_MATCH || process.env.PARITY_API_GLOB || process.env.PARITY_API_REGEX
      ? {}
      : { PARITY_API_REGEX: derivedApiRegex })
  };

  const runPwMode = (parityMode) => {
    const args = ['test', ...(flags.headed ? ['--headed'] : [])];
    const res = runPw(args, { ...basePwEnv, PARITY_MODE: parityMode }, false);
    const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    return { status: res.status ?? 1, output: out };
  };

  const hasAuthForSide = (side) => {
    const sideFile = path.join(targetDir, `.parity/auth-${side}.json`);
    const sharedFile = path.join(targetDir, '.parity/auth.json');
    return fs.existsSync(sideFile) || fs.existsSync(sharedFile);
  };

  try {
    const legacyProjectDir = resolveProjectRootFromSourceDir(config.legacyRoot);
    if (['all', 'auth', 'record'].includes(mode)) {
      await ensureServer('老分支服务', oldUrl, legacyProjectDir, flags['old-cmd']);
    }
    if (['all', 'verify'].includes(mode)) {
      await ensureServer('新分支服务', newUrl, CWD, flags['new-cmd']);
    }

    let authNeeded = Boolean(flags['auth-required']) || Boolean(authProfile.needsAuth);
    if (mode === 'auth') {
      runAuthCapture('old', oldUrl);
      return;
    }

    if (!authNeeded && (mode === 'all' || mode === 'record')) {
      const probe = await probeRuntimeAuth(oldUrl, authProfile);
      if (probe.requiresAuth) {
        log(`🔐 运行时探测到鉴权要求 (${probe.reason})，自动启用登录态采集...`);
        authNeeded = true;
        authProfile.needsAuth = true;
        writeJson(E2E_AUTH_PROFILE_PATH, authProfile);
        writeJson(path.join(targetDir, '.parity/auth-profile.json'), authProfile);
      }
    }

    if (authNeeded && (mode === 'all' || mode === 'record') && !hasAuthForSide('old')) {
      runAuthCapture('old', oldUrl);
    } else if (authNeeded && mode === 'verify' && !hasAuthForSide('new')) {
      runAuthCapture('new', newUrl);
    }

    if (mode === 'all' || mode === 'record') {
      log(`🎬 正在录制老分支基准 (PARITY_MODE=record, API=${derivedApiRegex})...`);
      let rec = runPwMode('record');
      combinedOutput += `[RECORD exit=${rec.status}]\n${rec.output}\n\n`;
      if (rec.status !== 0 && /PARITY_AUTH_EXPIRED/.test(rec.output)) {
        if (allowRealWrites) {
          finalizeAndReport({
            status: 'AUTH_FAILED',
            exitCode: 5,
            historyAction: 'E2E_AUTH_FAILED',
            output: `${combinedOutput}\n拒绝在 allowRealWrites 模式下自动重登重录（防止重复写入）。`
          });
          return;
        }
        reauthed = true;
        log('🔄 录制阶段检测到登录态失效（PARITY_AUTH_EXPIRED），重新采集 old 端认证态并重试 record 1 次...');
        runAuthCapture('old', oldUrl);
        rec = runPwMode('record');
        combinedOutput += `[RECORD RETRY exit=${rec.status}]\n${rec.output}\n\n`;
        if (rec.status !== 0 && /PARITY_AUTH_EXPIRED/.test(rec.output)) {
          finalizeAndReport({
            status: 'AUTH_FAILED',
            exitCode: 5,
            historyAction: 'E2E_AUTH_FAILED',
            output: combinedOutput
          });
          return;
        }
      }
      if (rec.status !== 0) {
        finalizeAndReport({
          status: 'RECORD_FAILED',
          exitCode: 3,
          historyAction: 'E2E_RECORD_FAILED',
          output: combinedOutput
        });
        return;
      }
      if (mode === 'record') {
        finalizeAndReport({
          status: 'RECORDED',
          exitCode: 0,
          historyAction: 'E2E_RECORDED',
          output: combinedOutput
        });
        return;
      }
    }

    let manifestWarning = null;
    if (mode === 'all' || mode === 'verify') {
      const gate = validateGoldenManifest(targetDir, currentLegacyHead, allowStaleGolden);
      if (!gate.ok) {
        combinedOutput += `[GOLDEN_GATE_FAILED] ${gate.error}\n`;
        finalizeAndReport({
          status: 'RECORD_FAILED',
          exitCode: 3,
          historyAction: 'E2E_RECORD_FAILED',
          output: combinedOutput
        });
        return;
      }
      manifestWarning = gate.warning;

      log(`🔍 正在校验新分支 (PARITY_MODE=verify, API=${derivedApiRegex})...`);
      let ver = runPwMode('verify');
      combinedOutput += `[VERIFY exit=${ver.status}]\n${ver.output}\n`;
      if (ver.status !== 0 && /PARITY_AUTH_EXPIRED/.test(ver.output)) {
        reauthed = true;
        log('🔄 校验阶段检测到登录态失效（PARITY_AUTH_EXPIRED），重新采集 new 端认证态并仅重试 verify（不会重跑 record）...');
        runAuthCapture('new', newUrl);
        ver = runPwMode('verify');
        combinedOutput += `\n[VERIFY RETRY exit=${ver.status}]\n${ver.output}\n`;
        if (ver.status !== 0 && /PARITY_AUTH_EXPIRED/.test(ver.output)) {
          finalizeAndReport({
            status: 'AUTH_FAILED',
            exitCode: 5,
            historyAction: 'E2E_AUTH_FAILED',
            output: combinedOutput
          });
          return;
        }
      }
      if (ver.status !== 0) {
        finalizeAndReport({
          status: 'VERIFY_FAILED',
          exitCode: 2,
          historyAction: 'E2E_VERIFY_FAILED',
          output: combinedOutput,
          warning: manifestWarning
        });
        return;
      }
      finalizeAndReport({
        status: 'PASSED',
        exitCode: 0,
        historyAction: 'E2E_VERIFY_PASSED',
        output: combinedOutput,
        warning: manifestWarning
      });
    }
  } catch (err) {
    const status = err?.e2eStatus || (err?.exitCode === 5 ? 'AUTH_FAILED' : err?.exitCode === 4 ? 'SERVER_FAILED' : 'FAILED');
    const exitCode = err?.exitCode || 1;
    const historyAction = err?.historyAction || (exitCode === 5 ? 'E2E_AUTH_FAILED' : null);
    const errText = `${combinedOutput}${combinedOutput ? '\n' : ''}[${err?.code || status}] ${err?.message || err}`;
    finalizeAndReport({
      status,
      exitCode,
      historyAction,
      output: errText
    });
  } finally {
    for (const srv of spawnedServers.reverse()) {
      await srv.kill();
    }
  }
}

function cmdReport() {
  const out = generateSummaryReport();
  console.log(`✅ 复盘总结报告已生成: ${out}`);
  console.log(`   全量不可变事件流留痕: .parity/history.jsonl`);
}

// ============================================================================
// Main Dispatch
// ============================================================================

try {
  const { cmd, arg1, flags, passthrough } = parseCliArgs(process.argv.slice(2));

  switch (cmd) {
    case 'init':
      cmdInit(flags);
      break;
    case 'adopt':
      cmdAdopt(flags);
      break;
    case 'verify-map':
      cmdVerifyMap(flags);
      break;
    case 'status':
      cmdStatus(flags);
      break;
    case 'next':
      cmdNext(flags);
      break;
    case 'dirty-check':
      cmdDirtyCheck(flags);
      break;
    case 'audit':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdAudit(arg1);
      break;
    case 'diagnose':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdDiagnose(arg1, flags);
      break;
    case 'verify-diagnosis':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdVerifyDiagnosis(arg1);
      break;
    case 'run-tests':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdRunTests(arg1, flags, passthrough);
      break;
    case 'start-fix':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdStartFix(arg1);
      break;
    case 'mark-fixed':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdMarkFixed(arg1, flags);
      break;
    case 'recheck':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdRecheck(arg1);
      break;
    case 'mark-verified':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdMarkVerified(arg1, flags);
      break;
    case 'reopen':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdReopen(arg1, flags);
      break;
    case 'quarantine':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdQuarantine(arg1, flags);
      break;
    case 'restore-patch':
      if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
      cmdRestorePatch(arg1, flags);
      break;
    case 'retry':
      cmdRetry(arg1, flags);
      break;
    case 'unblock-plan':
      cmdUnblockPlan(flags);
      break;
    case 'sync-legacy':
      cmdSyncLegacy(flags);
      break;
    case 'preflight':
      cmdPreflight(flags);
      break;
    case 'e2e-init':
      cmdE2eInit(flags);
      break;
    case 'e2e-run':
      await cmdE2eRun(flags);
      break;
    case 'report':
      cmdReport();
      break;
    default:
      console.log('用法: node .github/skills/migrate-core/scripts/parity.mjs <init|adopt|verify-map|status|next|dirty-check|audit|diagnose|verify-diagnosis|run-tests|start-fix|mark-fixed|recheck|mark-verified|reopen|quarantine|restore-patch|retry|unblock-plan|sync-legacy|preflight|e2e-init|e2e-run|report>');
      process.exit(cmd ? 1 : 0);
  }
} catch (err) {
  console.error(`❌ ${err?.message || err}`);
  process.exit(err?.exitCode || 1);
}
