import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

export const CWD = process.cwd();
export const MIGRATE_DIR = path.join(CWD, '.migrate');
export const PARITY_DIR = path.join(CWD, '.parity');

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

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.error(`❌ JSON 解析失败: ${filePath}: ${err.message}`);
    process.exit(1);
  }
}

export function writeJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export function toPosixRel(fromDir, absFile) {
  return path.relative(fromDir, absFile).split(path.sep).join('/');
}

export function sha1Short(str) {
  return crypto.createHash('sha1').update(str).digest('hex').slice(0, 12);
}

export function tryGit(gitArgs, cwd = CWD) {
  try {
    return execFileSync('git', gitArgs, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 20 * 1024 * 1024
    }).replace(/\s+$/, '');
  } catch {
    return null;
  }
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
  return fs
    .readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

export function collectAllSourceFiles(entryPath, opts = {}) {
  const includeVue = opts.includeVue !== false;
  const baseDir = opts.cwd || CWD;
  const absEntry = path.resolve(baseDir, entryPath);
  if (!fs.existsSync(absEntry)) return [];
  const stat = fs.statSync(absEntry);
  if (stat.isFile()) return [absEntry];

  const extRe = includeVue ? /\.(jsx?|tsx?|mjs|vue)$/i : /\.(jsx?|tsx?|mjs)$/i;
  const out = [];
  for (const item of fs.readdirSync(absEntry, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(item.name)) continue;
    const full = path.join(absEntry, item.name);
    if (item.isDirectory()) {
      out.push(...collectAllSourceFiles(full, opts));
    } else if (extRe.test(item.name) && !/\.(test|spec|d)\.[jt]sx?$/i.test(item.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

let cachedTs = null;
export function loadTypeScript(optionalDirs = [], opts = {}) {
  if (cachedTs) return cachedTs;
  const candidates = [];
  if (process.env.PARITY_TS_PATH) candidates.push(process.env.PARITY_TS_PATH);
  const dirs = [CWD, ...(Array.isArray(optionalDirs) ? optionalDirs : [])];
  for (const d of dirs) {
    if (!d) continue;
    const pkgPath = path.resolve(d, 'package.json');
    if (fs.existsSync(pkgPath)) {
      candidates.push({ fromPkg: pkgPath });
    }
  }
  for (const c of candidates) {
    try {
      if (typeof c === 'string') {
        const req = createRequire(import.meta.url);
        cachedTs = req(c);
        return cachedTs;
      }
      const req = createRequire(c.fromPkg);
      cachedTs = req('typescript');
      return cachedTs;
    } catch {}
  }
  if (opts.optional) return null;
  console.error('❌ 未在当前项目或参考项目 node_modules 找到 typescript，请设置 PARITY_TS_PATH。');
  process.exit(1);
}

export function detectCommitConvention(cwd = CWD) {
  const gitCommitMsgHookPath = tryGit(['rev-parse', '--git-path', 'hooks/commit-msg'], cwd);
  const hasCommitMsgHook = Boolean(
    (gitCommitMsgHookPath && fs.existsSync(path.resolve(cwd, gitCommitMsgHookPath))) ||
      fs.existsSync(path.resolve(cwd, '.husky/commit-msg'))
  );
  const recentLog = tryGit(['log', '-n', '5', '--no-merges', '--format=%s'], cwd) || '';
  const recentCommitSubjects = recentLog.split('\n').map((s) => s.trim()).filter(Boolean);
  return { hasCommitMsgHook, recentCommitSubjects };
}

export function getDirtyWorkspaceFiles(cwd = CWD) {
  const out = tryGit(['status', '--porcelain', '-uall'], cwd);
  if (!out) return [];
  const files = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const filePart = line.slice(3).trim().replace(/^"|"$/g, '');
    const cleanPath = filePart.includes(' -> ') ? filePart.split(' -> ')[1] : filePart;
    if (
      cleanPath.startsWith('.parity/') ||
      cleanPath === '.parity' ||
      cleanPath.startsWith('.migrate/') ||
      cleanPath === '.migrate'
    ) {
      continue;
    }
    files.push({ status: line.slice(0, 2), path: cleanPath });
  }
  return files;
}
