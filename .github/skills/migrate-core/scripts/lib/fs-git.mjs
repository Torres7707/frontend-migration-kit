import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

export const CWD = process.cwd();
export const MIGRATE_DIR = path.join(CWD, '.migrate');
export const PARITY_DIR = path.join(CWD, '.parity');

export const SOURCE_EXT_RE = /\.(jsx?|tsx?|mjs|vue)$/i;
export const SOURCE_EXT_NO_VUE_RE = /\.(jsx?|tsx?|mjs)$/i;

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  '.git',
  '.parity',
  '.migrate',
  '__tests__',
  '__mocks__',
  'coverage'
]);

const TOOL_GITIGNORE_PATTERNS = {
  parity: [
    '*-audit.md',
    '*-diagnosis.md',
    '*-recheck.md',
    'tmp-*',
    'snapshots/',
    'diagnosis/',
    'quarantine/',
    'har/',
    'golden/',
    'auth*.json',
    'e2e-report.md',
    'preflight-report.md',
    'e2e-auth-profile.json'
  ],
  migrate: [
    'tmp-*',
    'dependency-dag.json',
    '*-profile.json',
    'migration-blueprint.json',
    'state.json',
    'history.jsonl'
  ]
};

function makeExitError(message, exitCode = 1) {
  const err = new Error(message);
  err.exitCode = exitCode;
  return err;
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw makeExitError(`JSON 解析失败: ${filePath}: ${err.message}`, 1);
  }
}

export function writeJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
}

export function toPosixRel(fromDir, absFile) {
  return path.relative(fromDir, absFile).split(path.sep).join('/');
}

export function sha1Short(str) {
  return crypto.createHash('sha1').update(str).digest('hex').slice(0, 12);
}

export function execGit(gitArgs, cwd = process.cwd()) {
  try {
    const stdout = execFileSync('git', ['-c', 'core.quotepath=false', ...gitArgs], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 20 * 1024 * 1024
    });
    return {
      ok: true,
      stdout: stdout.replace(/[\r\n]+$/, ''),
      stderr: '',
      status: 0
    };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err?.stdout || '').replace(/[\r\n]+$/, ''),
      stderr: String(err?.stderr || err?.message || '').replace(/[\r\n]+$/, ''),
      status: typeof err?.status === 'number' ? err.status : 1
    };
  }
}

export function requireGit(gitArgs, cwd = process.cwd()) {
  const res = execGit(gitArgs, cwd);
  if (!res.ok) {
    throw makeExitError(
      `git ${gitArgs.join(' ')} 执行失败 (exit=${res.status}): ${res.stderr || res.stdout || 'unknown error'}`,
      3
    );
  }
  return res.stdout;
}

export function tryGit(gitArgs, cwd = process.cwd()) {
  const res = execGit(gitArgs, cwd);
  return res.ok ? res.stdout : null;
}

export function appendJsonl(filePath, action, details = {}) {
  ensureDir(path.dirname(filePath));
  fs.appendFileSync(
    filePath,
    JSON.stringify({ ts: new Date().toISOString(), action, ...details }) + '\n',
    'utf8'
  );
}

export function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch (err) {
      console.warn(`⚠️ JSONL 第 ${i + 1} 行解析失败 (${filePath}): ${err.message}`);
    }
  }
  return out;
}

function isExcludedTestOrDts(fileName) {
  return /\.(test|spec|d)\.(?:[jt]sx?|mjs)$/i.test(fileName);
}

export function collectAllSourceFiles(entryPath, opts = {}) {
  const includeVue = opts.includeVue !== false;
  const baseDir = opts.cwd || process.cwd();
  const absEntry = path.resolve(baseDir, entryPath);
  const visitedDirs = opts._visitedDirs instanceof Set ? opts._visitedDirs : new Set();

  let entryStat;
  try {
    entryStat = fs.statSync(absEntry);
  } catch {
    return [];
  }
  if (entryStat.isFile()) return [absEntry];
  if (!entryStat.isDirectory()) return [];

  try {
    const realEntry = fs.realpathSync(absEntry);
    if (visitedDirs.has(realEntry)) return [];
    visitedDirs.add(realEntry);
  } catch {
    return [];
  }

  const extRe = includeVue ? SOURCE_EXT_RE : SOURCE_EXT_NO_VUE_RE;
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(absEntry, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const item of entries) {
    if (IGNORED_DIRS.has(item.name)) continue;
    const full = path.join(absEntry, item.name);
    if (item.isSymbolicLink()) {
      let targetStat;
      try {
        targetStat = fs.statSync(full);
      } catch {
        continue;
      }
      if (targetStat.isDirectory()) {
        let realTarget;
        try {
          realTarget = fs.realpathSync(full);
        } catch {
          continue;
        }
        if (visitedDirs.has(realTarget)) continue;
        out.push(...collectAllSourceFiles(full, { ...opts, cwd: baseDir, _visitedDirs: visitedDirs }));
      } else if (targetStat.isFile() && extRe.test(item.name) && !isExcludedTestOrDts(item.name)) {
        out.push(full);
      }
    } else if (item.isDirectory()) {
      out.push(...collectAllSourceFiles(full, { ...opts, cwd: baseDir, _visitedDirs: visitedDirs }));
    } else if (extRe.test(item.name) && !isExcludedTestOrDts(item.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

const tsCache = new Map();
export function loadTypeScript(optionalDirs = [], opts = {}) {
  const cwd = process.cwd();
  const envTs = process.env.PARITY_TS_PATH || '';
  const extraDirs = Array.isArray(optionalDirs) ? optionalDirs.filter(Boolean) : [];
  const cacheKey = `${envTs}|${cwd}|${extraDirs.join(',')}`;
  if (tsCache.has(cacheKey)) return tsCache.get(cacheKey);

  const selfReq = createRequire(import.meta.url);
  const attempts = [];
  if (envTs) {
    attempts.push(() => selfReq(envTs));
    const resolvedEnvTs = path.resolve(cwd, envTs);
    if (resolvedEnvTs !== envTs) attempts.push(() => selfReq(resolvedEnvTs));
  }
  for (const d of [cwd, ...extraDirs]) {
    const pkgPath = path.resolve(cwd, d, 'package.json');
    if (fs.existsSync(pkgPath)) {
      attempts.push(() => {
        const req = createRequire(pkgPath);
        return req('typescript');
      });
    }
  }
  attempts.push(() => selfReq('typescript'));

  for (const attempt of attempts) {
    try {
      const mod = attempt();
      if (mod) {
        tsCache.set(cacheKey, mod);
        return mod;
      }
    } catch {}
  }
  if (opts.optional) return null;
  throw makeExitError(
    '未在当前项目或参考项目 node_modules 找到 typescript，请安装 typescript 或设置环境变量 PARITY_TS_PATH。',
    1
  );
}

export function ensureToolDirGitignore(dir, kind) {
  const patterns = TOOL_GITIGNORE_PATTERNS[kind];
  if (!patterns) {
    throw makeExitError(`未知工具目录类型: ${kind}`, 1);
  }
  const ignorePath = path.join(dir, '.gitignore');
  if (fs.existsSync(ignorePath)) return false;
  ensureDir(dir);
  fs.writeFileSync(ignorePath, patterns.join('\n') + '\n', 'utf8');
  return true;
}

export function detectCommitConvention(cwd = process.cwd()) {
  const gitCommitMsgHookPath = tryGit(['rev-parse', '--git-path', 'hooks/commit-msg'], cwd);
  const hasCommitMsgHook = Boolean(
    (gitCommitMsgHookPath && fs.existsSync(path.resolve(cwd, gitCommitMsgHookPath))) ||
      fs.existsSync(path.resolve(cwd, '.husky/commit-msg'))
  );
  const recentLog = tryGit(['log', '-n', '5', '--no-merges', '--format=%s'], cwd) || '';
  const recentCommitSubjects = recentLog.split('\n').map((s) => s.trim()).filter(Boolean);
  return { hasCommitMsgHook, recentCommitSubjects };
}

function unquoteGitPath(raw) {
  const s = raw.trim();
  if (!(s.startsWith('"') && s.endsWith('"') && s.length >= 2)) return s;
  const inner = s.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = inner[++i];
    if (next === undefined) break;
    if (next >= '0' && next <= '7') {
      const oct = inner.slice(i, i + 3).match(/^[0-7]{1,3}/)[0];
      bytes.push(parseInt(oct, 8));
      i += oct.length - 1;
    } else if (next === 'n') bytes.push(10);
    else if (next === 'r') bytes.push(13);
    else if (next === 't') bytes.push(9);
    else if (next === 'b') bytes.push(8);
    else if (next === 'f') bytes.push(12);
    else if (next === 'a') bytes.push(7);
    else if (next === 'v') bytes.push(11);
    else bytes.push(...Buffer.from(next, 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

function splitPorcelainRename(filePart) {
  const arrow = ' -> ';
  if (filePart.startsWith('"')) {
    let inQuotes = true;
    let escaped = false;
    for (let i = 1; i < filePart.length; i++) {
      const ch = filePart[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inQuotes = false;
        if (filePart.slice(i + 1, i + 1 + arrow.length) === arrow) {
          return {
            origPath: unquoteGitPath(filePart.slice(0, i + 1)),
            path: unquoteGitPath(filePart.slice(i + 1 + arrow.length))
          };
        }
        break;
      }
    }
    if (inQuotes) return { origPath: null, path: unquoteGitPath(filePart) };
  }
  const idx = filePart.indexOf(arrow);
  if (idx === -1) return { origPath: null, path: unquoteGitPath(filePart) };
  return {
    origPath: unquoteGitPath(filePart.slice(0, idx)),
    path: unquoteGitPath(filePart.slice(idx + arrow.length))
  };
}

function isToolDirPath(relPath) {
  if (!relPath) return false;
  return (
    relPath.startsWith('.parity/') ||
    relPath === '.parity' ||
    relPath.startsWith('.migrate/') ||
    relPath === '.migrate'
  );
}

export function getDirtyWorkspaceFiles(cwd = process.cwd()) {
  const out = requireGit(['status', '--porcelain', '-uall'], cwd);
  if (!out) return [];
  const files = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2);
    const filePart = line.slice(3);
    let cleanPath;
    let origPath = null;
    if (status[0] === 'R' || status[0] === 'C') {
      const split = splitPorcelainRename(filePart);
      cleanPath = split.path;
      origPath = split.origPath;
    } else {
      cleanPath = unquoteGitPath(filePart);
    }
    if (isToolDirPath(cleanPath) && (!origPath || isToolDirPath(origPath))) {
      continue;
    }
    files.push({ status, path: cleanPath, origPath });
  }
  return files;
}
