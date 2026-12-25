import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CWD, collectAllSourceFiles, tryGit } from './fs-git.mjs';

/**
 * 本地「内部名称清单」：探测业务项目时自动识别可能属于内部专有的名称，
 * 只保存在使用者本机（仓库之外），并从机制上保证它不会被提交或推送。
 *
 * 主清单格式与 tests/helpers/neutrality.mjs 的读取逻辑完全兼容：顶层 JSON 字符串数组。
 * 旁挂状态文件记录「曾经自动识别过的候选」，用于避免把使用者手动删掉的条目重新加回。
 */

export const NEUTRALITY_TERMS_FILE = '.neutrality-terms.local.json';
export const MACHINE_TERMS_FILE = 'neutrality-terms.json';
export const MACHINE_STATE_FILE = 'neutrality-terms.state.json';
export const NEUTRALITY_HOME_ENV = 'FMK_NEUTRALITY_HOME';
export const NEUTRALITY_HOME_DIRNAME = '.frontend-migration-kit';
export const TERMS_FILE_BASENAMES = new Set([
  NEUTRALITY_TERMS_FILE,
  MACHINE_TERMS_FILE,
  MACHINE_STATE_FILE
]);
export const TERMS_BLOCK_MESSAGE = '清单文件不得提交，请从暂存区移除';

// ---------------------------------------------------------------------------
// 通用词排除表：明显通用的词不得进入清单（宁可多提示，但不制造噪声）
// ---------------------------------------------------------------------------
const GENERIC_TERMS = new Set(
  [
    'login', 'logout', 'signin', 'signup', 'user', 'users', 'account', 'accounts',
    'home', 'index', 'main', 'app', 'apps', 'admin', 'api', 'apis', 'src', 'lib', 'libs',
    'components', 'component', 'elements', 'element', 'widgets', 'widget', 'ui', 'views', 'view',
    'pages', 'page', 'screens', 'screen', 'layout', 'layouts', 'header', 'footer', 'sidebar',
    'nav', 'navbar', 'menu', 'utils', 'util', 'helpers', 'helper', 'common', 'shared', 'share',
    'core', 'base', 'basic', 'config', 'configs', 'configuration', 'settings', 'options',
    'constants', 'constant', 'types', 'type', 'interfaces', 'interface', 'models', 'model',
    'store', 'stores', 'state', 'reducer', 'reducers', 'actions', 'action', 'mutations',
    'services', 'service', 'hooks', 'hook', 'router', 'routes', 'route', 'navigation',
    'styles', 'style', 'css', 'scss', 'less', 'theme', 'themes', 'assets', 'asset', 'static',
    'public', 'private', 'internal', 'external', 'server', 'client', 'frontend', 'backend',
    'test', 'tests', 'spec', 'specs', 'mock', 'mocks', 'fixture', 'fixtures', 'demo', 'sample',
    'examples', 'example', 'docs', 'doc', 'build', 'dist', 'output', 'tmp', 'temp', 'cache',
    'data', 'db', 'database', 'log', 'logs', 'logger', 'error', 'errors', 'exception',
    'auth', 'oauth', 'oidc', 'saml', 'sso', 'token', 'tokens', 'session', 'sessions', 'cookie',
    'cookies', 'storage', 'local', 'http', 'https', 'ws', 'wss', 'www', 'web',
    'node', 'npm', 'yarn', 'pnpm', 'git', 'svn', 'repo', 'repos', 'package', 'packages',
    'module', 'modules', 'project', 'projects', 'workspace', 'workspaces', 'tools', 'tool',
    'scripts', 'script', 'portal', 'dashboard', 'console', 'platform', 'system', 'systems',
    'legacy', 'modern', 'new', 'old', 'ref', 'reference', 'template', 'templates',
    'button', 'input', 'form', 'table', 'list', 'detail', 'dialog', 'modal', 'toast',
    'message', 'messages', 'icon', 'icons', 'image', 'images', 'container', 'wrapper',
    'provider', 'context', 'factory', 'adapter', 'plugin', 'plugins', 'loader', 'handler',
    'manager', 'controller', 'repository', 'gateway', 'proxy', 'middleware', 'interceptor',
    'com', 'net', 'org', 'io', 'dev', 'lan', 'corp', 'intranet',
    'prod', 'staging', 'stage', 'uat', 'sit', 'qa', 'sandbox', 'beta', 'alpha',
    'gamma', 'delta', 'first', 'second', 'third', 'default', 'custom',
    'unknown', 'other', 'misc', 'general', 'global', 'root', 'entry', 'bootstrap', 'init',
    'setup', 'install', 'update', 'upgrade', 'migrate', 'migration', 'version', 'release',
    'development', 'production', 'environment', 'env', 'profile', 'profiles'
  ].map((t) => t.toLowerCase())
);

// 明显公共/基础设施主机：出现即视为公共，不进清单（避免把公共域名当内部名）
const PUBLIC_HOST_ROOTS = new Set(
  [
    'github.com', 'githubusercontent.com', 'github.io', 'gitlab.com', 'bitbucket.org',
    'npmjs.com', 'npmjs.org', 'yarnpkg.com', 'npmmirror.com', 'jsdelivr.net', 'unpkg.com',
    'cdnjs.com', 'cdnjs.cloudflare.com', 'cloudflare.com', 'googleapis.com', 'gstatic.com',
    'google.com', 'googleusercontent.com', 'microsoft.com', 'msdn.com', 'live.com',
    'apple.com', 'mozilla.org', 'w3.org', 'schema.org', 'wikipedia.org', 'stackoverflow.com',
    'stackexchange.com', 'jquery.com', 'bootstrapcdn.com', 'fontawesome.com', 'tailwindcss.com',
    'vuejs.org', 'reactjs.org', 'react.dev', 'angular.io', 'nodejs.org', 'docker.com',
    'docker.io', 'apache.org', 'json.org', 'ietf.org', 'rfc-editor.org', 'readthedocs.io',
    'example.com', 'example.org', 'example.net'
  ].map((h) => h.toLowerCase())
);

// 仅精确匹配、不做后缀匹配的保留主机名（否则会把 *.test / *.local 整片误判为公共域名）
const PUBLIC_HOST_EXACT = new Set(
  ['localhost', 'test', 'invalid', 'local', 'localdomain', 'example.test'].map((h) => h.toLowerCase())
);

// 明显公共的 npm scope：不进清单（避免把公共生态 scope 当内部名）
const PUBLIC_SCOPES = new Set(
  [
    'types', 'babel', 'vue', 'angular', 'react', 'rollup', 'vitejs', 'testing-library',
    'emotion', 'reduxjs', 'tanstack', 'open-wc', 'lit', 'lit-labs', 'web', 'vaadin',
    'nanostores', 'azure', 'aws-sdk', 'eslint', 'prettier', 'storybook',
    'swc', 'esbuild', 'nestjs', 'nuxt', 'sveltejs', 'stencil', 'polymer', 'material-ui',
    'fortawesome', 'headlessui', 'heroicons', 'radix-ui', 'floating-ui', 'vueuse',
    'vitest', 'playwright', 'cypress'
  ].map((s) => s.toLowerCase())
);

// 公共框架基类：不进清单（避免把 LitElement / HTMLElement 之类当成内部基类）
const PUBLIC_BASE_CLASSES = new Set(
  [
    'LitElement', 'HTMLElement', 'ReactiveElement', 'FastElement', 'Element', 'Component',
    'PureComponent', 'React', 'Vue', 'Object', 'Array', 'Map', 'Set', 'Error'
  ].map((n) => n.toLowerCase())
);

// 公共包名（作为基类来源模块时跳过）
const PUBLIC_PACKAGE_MODULES = new Set(
  [
    'lit', 'lit-element', 'lit-html', '@lit/reactive-element', 'vue', 'react', 'react-dom',
    'preact', 'fast-element', '@microsoft/fast-element'
  ].map((n) => n.toLowerCase())
);

const MAX_TERMS = 400;
const MAX_TAGS = 60;
const MAX_HOSTS = 120;
const MAX_SOURCE_FILES = 300;
const MAX_FILE_BYTES = 512 * 1024;

// ---------------------------------------------------------------------------
// 存储位置（永远在仓库之外）
// ---------------------------------------------------------------------------
export function getNeutralityHome() {
  const override = process.env[NEUTRALITY_HOME_ENV];
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(os.homedir(), NEUTRALITY_HOME_DIRNAME);
}

export function getMachineTermsPath(home = getNeutralityHome()) {
  return path.join(home, MACHINE_TERMS_FILE);
}

export function getMachineStatePath(home = getNeutralityHome()) {
  return path.join(home, MACHINE_STATE_FILE);
}

// ---------------------------------------------------------------------------
// 候选过滤
// ---------------------------------------------------------------------------
function splitSegments(lower) {
  return lower.split(/[^a-z0-9\u4e00-\u9fa5]+/).filter(Boolean);
}

export function isAcceptableTerm(raw) {
  if (typeof raw !== 'string') return false;
  const term = raw.trim();
  if (term.length < 3 || term.length > 160) return false;
  if (/^\d+$/.test(term)) return false;
  if (!/[A-Za-z\u4e00-\u9fa5]/.test(term)) return false;
  const lower = term.toLowerCase();
  if (GENERIC_TERMS.has(lower)) return false;
  const segments = splitSegments(lower);
  if (segments.length === 0) return false;
  return segments.some(
    (seg) => seg.length >= 3 && !GENERIC_TERMS.has(seg) && !/^\d+$/.test(seg)
  );
}

function isPublicHost(rawHost) {
  if (typeof rawHost !== 'string') return true;
  const host = rawHost.trim().toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]'
  ) {
    return true;
  }
  if (PUBLIC_HOST_EXACT.has(host)) return true;
  if (PUBLIC_HOST_ROOTS.has(host)) return true;
  for (const root of PUBLIC_HOST_ROOTS) {
    if (host.endsWith('.' + root)) return true;
  }
  return false;
}

function isForbiddenFileName(name) {
  const base = String(name || '').toLowerCase();
  return base === '.env' || base.startsWith('.env.');
}

function splitUrlPath(rawPath) {
  if (!rawPath) return [];
  return String(rawPath)
    .split('/')
    .map((seg) => seg.trim().replace(/\.git$/i, ''))
    .filter(Boolean);
}

function parseRemoteLike(raw) {
  const out = { host: null, segments: [] };
  if (typeof raw !== 'string') return out;
  let s = raw.trim();
  if (!s) return out;
  s = s.replace(/^git\+/i, '');
  let m = /^(?:https?|ssh|git|ftp):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?(\/.*)?$/i.exec(s);
  if (m) {
    out.host = m[1];
    out.segments = splitUrlPath(m[2]);
    return out;
  }
  m = /^[^@\s]+@([^:\s]+):(.+)$/.exec(s);
  if (m) {
    out.host = m[1];
    out.segments = splitUrlPath(m[2]);
    return out;
  }
  return out;
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 候选识别（对被探测项目严格只读；绝不读取 .env*，绝不读取任何凭据行）
// ---------------------------------------------------------------------------
function createCollector() {
  const found = new Map();
  return {
    add(raw, source) {
      if (typeof raw !== 'string') return;
      const term = raw.trim();
      if (!term) return;
      if (!isAcceptableTerm(term)) return;
      const key = term.toLowerCase();
      if (found.has(key)) return;
      if (found.size >= MAX_TERMS) return;
      found.set(key, { term, source });
    },
    addHost(rawHost, source) {
      if (typeof rawHost !== 'string') return;
      const host = rawHost.trim().replace(/^\[|\]$/g, '');
      if (!host) return;
      if (isPublicHost(host)) return;
      this.add(host, source);
    },
    addRemote(rawUrl, source) {
      const parsed = parseRemoteLike(rawUrl);
      if (parsed.host) this.addHost(parsed.host, source);
      for (const seg of parsed.segments) this.add(seg, source);
    },
    list() {
      return [...found.values()];
    }
  };
}

function collectFromPackageJson(absDir, collector) {
  const pkgPath = path.join(absDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return;
  const pkg = readJsonSafe(pkgPath);
  if (!pkg || typeof pkg !== 'object') return;

  // 明确跳过 author / maintainers / contributors 等个人信息字段
  if (typeof pkg.name === 'string') {
    collector.add(pkg.name, 'package-name');
    const scoped = /^@([^/\s]+)\/(.+)$/.exec(pkg.name.trim());
    if (scoped) {
      if (!PUBLIC_SCOPES.has(scoped[1].toLowerCase())) collector.add(scoped[1], 'package-scope');
      collector.add(scoped[2], 'package-name');
    }
  }

  const repoUrl =
    typeof pkg.repository === 'string'
      ? pkg.repository
      : pkg.repository && typeof pkg.repository.url === 'string'
        ? pkg.repository.url
        : null;
  if (repoUrl) collector.addRemote(repoUrl, 'package-repository');
  if (typeof pkg.homepage === 'string') collector.addRemote(pkg.homepage, 'package-homepage');
  if (pkg.bugs && typeof pkg.bugs.url === 'string') collector.addRemote(pkg.bugs.url, 'package-bugs');

  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const deps = pkg[field];
    if (!deps || typeof deps !== 'object') continue;
    for (const depName of Object.keys(deps)) {
      const scoped = /^@([^/\s]+)\//.exec(depName);
      if (!scoped) continue;
      if (PUBLIC_SCOPES.has(scoped[1].toLowerCase())) continue;
      collector.add(scoped[1], 'dependency-scope');
    }
  }
}

function collectFromNpmrc(absDir, collector) {
  const npmrcPath = path.join(absDir, '.npmrc');
  if (!fs.existsSync(npmrcPath)) return;
  let text = '';
  try {
    text = fs.readFileSync(npmrcPath, 'utf8');
  } catch {
    return;
  }
  // 只取 registry 主机行；任何含鉴权关键字的行一律跳过，绝不读取其值
  for (const line of text.split(/\r?\n/)) {
    if (/auth|token|password|passwd|secret|cert|key/i.test(line)) continue;
    const m = /^\s*(?:@[^\s:=]+\s*:\s*)?registry\s*=\s*(\S+)\s*$/i.exec(line);
    if (!m) continue;
    const parsed = parseRemoteLike(m[1]);
    if (parsed.host) collector.addHost(parsed.host, 'npmrc-registry');
  }
}

function collectFromGitRemotes(absDir, collector) {
  for (const remote of ['origin', 'upstream']) {
    const url = tryGit(['remote', 'get-url', remote], absDir);
    if (url) collector.addRemote(url, 'git-remote');
  }
}

function collectFromStack(stack, collector) {
  if (!stack || typeof stack !== 'object') return;
  if (typeof stack.customElementTagPrefix === 'string') {
    collector.add(stack.customElementTagPrefix, 'custom-element-prefix');
  }
  const tags = [...(stack.definedElementTags || []), ...(stack.usedCustomTags || [])];
  let count = 0;
  for (const tag of tags) {
    if (count >= MAX_TAGS) break;
    if (typeof tag !== 'string') continue;
    collector.add(tag, 'custom-element-tag');
    count++;
  }
  for (const base of stack.customBaseClasses || []) {
    if (!base || typeof base !== 'object') continue;
    const baseName = typeof base.name === 'string' ? base.name : '';
    // 公共框架基类（LitElement / HTMLElement 等）及其来源包一律不进清单
    if (PUBLIC_BASE_CLASSES.has(baseName.toLowerCase())) continue;
    if (baseName) collector.add(baseName, 'custom-base-class');
    if (typeof base.source === 'string' && !PUBLIC_PACKAGE_MODULES.has(base.source.toLowerCase())) {
      const modName = path.basename(base.source).replace(/\.[jt]sx?$|\.mjs$|\.vue$/i, '');
      collector.add(modName, 'custom-base-class-module');
    }
  }
}

function collectFromSourceHosts(absDir, collector) {
  const files = collectAllSourceFiles(absDir, { cwd: absDir, includeVue: true }).slice(
    0,
    MAX_SOURCE_FILES
  );
  const hostRe = /\b(?:https?|wss?):\/\/([A-Za-z0-9._-]+(?::\d+)?)/g;
  let hostCount = 0;
  for (const file of files) {
    if (isForbiddenFileName(path.basename(file))) continue;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (stat.size > MAX_FILE_BYTES) continue;
    let code = '';
    try {
      code = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    hostRe.lastIndex = 0;
    let m;
    while ((m = hostRe.exec(code)) !== null) {
      if (hostCount >= MAX_HOSTS) return;
      collector.addHost(m[1].replace(/:\d+$/, ''), 'source-host');
      hostCount++;
    }
  }
}

export function collectInternalNameCandidates({ projectDirs = [], stacks = [] } = {}) {
  const collector = createCollector();
  for (const dir of projectDirs) {
    if (!dir) continue;
    const absDir = path.resolve(dir);
    if (!fs.existsSync(absDir)) continue;
    collectFromPackageJson(absDir, collector);
    collectFromNpmrc(absDir, collector);
    collectFromGitRemotes(absDir, collector);
    collectFromSourceHosts(absDir, collector);
  }
  for (const stack of stacks) collectFromStack(stack, collector);
  return collector.list();
}

// ---------------------------------------------------------------------------
// 清单读写与合并（只做并集；不覆盖、不删除、不恢复使用者删除的自动条目）
// ---------------------------------------------------------------------------
function parseTermsArray(raw, source) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(source + ' 不是合法 JSON：' + err.message);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(source + ' 必须是 JSON 字符串数组');
  }
  return parsed
    .filter((t) => typeof t === 'string' && t.trim())
    .map((t) => t.trim());
}

export function readMachineTerms(home = getNeutralityHome()) {
  const termsPath = getMachineTermsPath(home);
  if (!fs.existsSync(termsPath)) return null;
  return parseTermsArray(fs.readFileSync(termsPath, 'utf8'), '本机内部名称清单');
}

function readMachineState(statePath) {
  if (!fs.existsSync(statePath)) return { autoTerms: [] };
  const parsed = readJsonSafe(statePath);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.autoTerms)) {
    return { autoTerms: [] };
  }
  return {
    autoTerms: parsed.autoTerms
      .filter((t) => typeof t === 'string' && t.trim())
      .map((t) => t.trim())
  };
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

export function mergeMachineTerms({ candidates = [], home = getNeutralityHome() } = {}) {
  const termsPath = getMachineTermsPath(home);
  const statePath = getMachineStatePath(home);
  const firstRun = !fs.existsSync(termsPath);

  const current = firstRun ? [] : readMachineTerms(home);
  const state = readMachineState(statePath);
  const knownAuto = new Set(state.autoTerms.map((t) => t.toLowerCase()));
  const currentLower = new Set(current.map((t) => t.toLowerCase()));

  const added = [];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const term = raw.trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (currentLower.has(key)) continue; // 已存在（手动或自动），不重复
    if (knownAuto.has(key)) continue; // 使用者曾手动删除，不再自动加回
    currentLower.add(key);
    current.push(term);
    added.push(term);
  }

  const nextAuto = [
    ...new Set([
      ...state.autoTerms,
      ...candidates.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim())
    ])
  ];

  if (firstRun || added.length > 0) writeJsonAtomic(termsPath, current);
  if (nextAuto.length !== state.autoTerms.length) writeJsonAtomic(statePath, { autoTerms: nextAuto });

  return {
    termsPath,
    statePath,
    terms: current,
    added,
    firstRun,
    total: current.length
  };
}

// ---------------------------------------------------------------------------
// 防护层 2：幂等确保清单文件被 git 忽略（只追加，不改写已有内容）
//   2a) .git/info/exclude：本地排除，任何 git add -A 都拿不到，且不会弄脏工作区；
//   2b) 仓库根 .gitignore：仅当仓库内确实存在清单文件时才补规则（避免无谓改写用户仓库）。
// ---------------------------------------------------------------------------
export function ensureTermsGitExclude(cwd = CWD) {
  const gitDirRaw = tryGit(['rev-parse', '--git-dir'], cwd);
  if (!gitDirRaw) return { changed: false, path: null };
  const gitDir = path.isAbsolute(gitDirRaw) ? gitDirRaw : path.resolve(cwd, gitDirRaw);
  const target = path.join(gitDir, 'info', 'exclude');
  let content = '';
  if (fs.existsSync(target)) {
    try {
      content = fs.readFileSync(target, 'utf8');
    } catch {
      content = '';
    }
  }
  const already = content.split(/\r?\n/).some((line) => line.trim() === NEUTRALITY_TERMS_FILE);
  if (already) return { changed: false, path: target };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const needsNewline = content.length > 0 && !content.endsWith('\n');
  fs.appendFileSync(target, (needsNewline ? '\n' : '') + NEUTRALITY_TERMS_FILE + '\n', 'utf8');
  return { changed: true, path: target };
}

export function ensureTermsGitignoreRule(cwd = CWD) {
  const target = path.join(cwd, '.gitignore');
  let content = '';
  if (fs.existsSync(target)) {
    try {
      content = fs.readFileSync(target, 'utf8');
    } catch {
      content = '';
    }
  }
  const already = content.split(/\r?\n/).some((line) => {
    const t = line.trim();
    return t === NEUTRALITY_TERMS_FILE || t === '/' + NEUTRALITY_TERMS_FILE;
  });
  if (already) return { changed: false, path: target };

  const needsNewline = content.length > 0 && !content.endsWith('\n');
  fs.appendFileSync(target, (needsNewline ? '\n' : '') + NEUTRALITY_TERMS_FILE + '\n', 'utf8');
  return { changed: true, path: target };
}

// ---------------------------------------------------------------------------
// 防护层 3：提交拦截守卫（暂存区 + 工作区 + 已跟踪）
// ---------------------------------------------------------------------------
function gitLines(gitArgs, cwd) {
  const out = tryGit(gitArgs, cwd);
  if (!out) return [];
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

function parsePorcelainPath(line) {
  if (line.length < 4) return null;
  const filePart = line.slice(3);
  const arrow = filePart.indexOf(' -> ');
  return arrow === -1 ? filePart.trim() : filePart.slice(arrow + 4).trim();
}

function isInsideDir(absPath, dir) {
  const rel = path.relative(dir, absPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function findNeutralityTermsLeaks(cwd = CWD) {
  const home = getNeutralityHome();
  const machinePaths = new Set([getMachineTermsPath(home), getMachineStatePath(home)]);
  const leaks = [];
  const seen = new Set();

  const push = (relPath, where) => {
    if (!relPath) return;
    const key = where + '|' + relPath;
    if (seen.has(key)) return;
    seen.add(key);
    const base = path.basename(relPath);
    const abs = path.resolve(cwd, relPath);
    let reason = null;
    if (TERMS_FILE_BASENAMES.has(base)) reason = 'terms-file';
    else if (machinePaths.has(abs) || isInsideDir(abs, home)) reason = 'machine-terms-path';
    if (reason) leaks.push({ path: relPath, where, reason });
  };

  for (const p of gitLines(['ls-files'], cwd)) push(p, 'tracked');
  for (const p of gitLines(['diff', '--cached', '--name-only'], cwd)) push(p, 'staged');
  // 工作区中「未被忽略」的清单文件（可被 git add -A 误拾取）同样拦截；
  // 已被忽略规则覆盖的清单文件不会进入 git，因此不阻塞门禁（防护层 2 的目的）。
  for (const line of gitLines(['status', '--porcelain', '-uall'], cwd)) {
    const rel = parsePorcelainPath(line);
    if (rel) push(rel, 'worktree');
  }
  return leaks;
}

export function assertNoNeutralityTermsInGit(cwd = CWD) {
  const leaks = findNeutralityTermsLeaks(cwd);
  if (leaks.length === 0) return [];
  const detail = leaks.map((l) => l.where + ': ' + l.path).join('；');
  const err = new Error(TERMS_BLOCK_MESSAGE + '（命中：' + detail + '）');
  err.exitCode = 2;
  err.leaks = leaks;
  throw err;
}

// ---------------------------------------------------------------------------
// 探测入口：生成 + 忽略规则 + 提示（提示只写 stderr，绝不进入任何产物或 --json）
// ---------------------------------------------------------------------------
export function generateLocalNeutralityTerms({ projectDirs = [], stacks = [], cwd = CWD } = {}) {
  const home = getNeutralityHome();
  const candidates = collectInternalNameCandidates({ projectDirs, stacks });
  const merged = mergeMachineTerms({ candidates: candidates.map((c) => c.term), home });
  const exclude = ensureTermsGitExclude(cwd);
  // 只有仓库里真的存在清单文件时才补根 .gitignore，避免探测无谓弄脏用户工作区
  const localTermsInRepo = [...TERMS_FILE_BASENAMES].some((base) =>
    fs.existsSync(path.join(cwd, base))
  );
  const gitignore = localTermsInRepo
    ? ensureTermsGitignoreRule(cwd)
    : { changed: false, path: path.join(cwd, '.gitignore') };
  return {
    ...merged,
    candidateCount: candidates.length,
    gitignoreChanged: gitignore.changed,
    excludeChanged: exclude.changed
  };
}

export function reportNeutralityTermsGeneration(result, { quiet = false } = {}) {
  if (!result) return;
  if (quiet) {
    // --json 模式：只报数量，不打印条目、不打印本机绝对路径
    console.error(
      '🧾 本地内部名称清单已更新（新增 ' +
        result.added.length +
        ' 条，共 ' +
        result.total +
        ' 条，仅保存在本机、仓库之外）'
    );
    return;
  }
  console.error('🧾 本地内部名称清单：' + result.termsPath);
  console.error(
    '   新增 ' +
      result.added.length +
      ' 条，当前共 ' +
      result.total +
      ' 条（仅保存在本机、仓库之外，绝不上传）'
  );
  const shown = result.firstRun ? result.terms : result.added;
  if (shown.length > 0) {
    console.error('   条目（仅显示在本机终端，请勿复制到任何提交、报告或日志）：');
    for (const term of shown) console.error('     - ' + term);
  }
  console.error('   可随时手动编辑该文件增删条目；再次探测只做并集，不会覆盖或恢复你删除的条目。');
}
