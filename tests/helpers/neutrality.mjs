import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './test-env.mjs';

// 开源中性化守卫：仓库内不保留任何组织私有字样。
// 额外禁用词由维护者在本地提供（不入库），按下列顺序合并去重（保证 label 编号稳定）：
//   1) 环境变量 FMK_NEUTRALITY_TERMS（JSON 字符串数组）；
//   2) 仓库根目录的 .neutrality-terms.local.json（已在 .gitignore 中忽略）；
//   3) 本机内部名称清单（探测业务项目时自动生成，位于仓库之外，默认
//      <homedir>/.frontend-migration-kit/neutrality-terms.json，可用 FMK_NEUTRALITY_HOME 覆盖目录）。
export const NEUTRALITY_TERMS_FILE = '.neutrality-terms.local.json';
export const MACHINE_NEUTRALITY_HOME_ENV = 'FMK_NEUTRALITY_HOME';
export const MACHINE_NEUTRALITY_TERMS_FILE = 'neutrality-terms.json';

export function getMachineNeutralityTermsPath() {
  const override = process.env[MACHINE_NEUTRALITY_HOME_ENV];
  const home =
    override && override.trim()
      ? path.resolve(override.trim())
      : path.join(os.homedir(), '.frontend-migration-kit');
  return path.join(home, MACHINE_NEUTRALITY_TERMS_FILE);
}

function parseTerms(raw, source) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(source + ' is not valid JSON: ' + err.message);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(source + ' must be a JSON array of strings');
  }
  return parsed
    .filter((term) => typeof term === 'string' && term.trim())
    .map((term) => term.trim());
}

export function loadExtraNeutralityTerms() {
  const merged = [];
  const seen = new Set();
  const push = (terms) => {
    for (const term of terms) {
      const key = term.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(term);
    }
  };

  const fromEnv = process.env.FMK_NEUTRALITY_TERMS;
  if (fromEnv && fromEnv.trim()) {
    push(parseTerms(fromEnv, 'FMK_NEUTRALITY_TERMS'));
  }

  const termsFile = path.join(REPO_ROOT, NEUTRALITY_TERMS_FILE);
  if (fs.existsSync(termsFile)) {
    push(parseTerms(fs.readFileSync(termsFile, 'utf8'), NEUTRALITY_TERMS_FILE));
  }

  const machineFile = getMachineNeutralityTermsPath();
  if (fs.existsSync(machineFile)) {
    push(parseTerms(fs.readFileSync(machineFile, 'utf8'), '本机内部名称清单'));
  }

  return merged;
}

// 内置规则只含通用表述（不指向任何具体组织）；私有字样一律走本地词表。
export function buildNeutralityRules(extraTerms = loadExtraNeutralityTerms()) {
  const builtin = [
    { label: 'company commit-msg', re: /公司\s*\x60?commit-msg/ },
    { label: 'company internal', re: /公司内部/ },
    { label: 'your company', re: /你公司/ }
  ];
  const extra = extraTerms.map((term, index) => ({
    label: 'local term #' + (index + 1),
    re: new RegExp(term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'i')
  }));
  return [...builtin, ...extra];
}

// 通用守卫：套件脚本不得硬编码项目专属鉴权路由，路由只能来自配置或下列通用默认值。
export const GENERIC_AUTH_ROUTE_ALLOWLIST = new Set([
  '/login',
  '/signin',
  '/oauth',
  '/oauth/authorize',
  '/oauth/token',
  '/callback',
  '/auth/callback',
  '/sso',
  '/refresh',
  '/logout',
  '/current-user',
  '/me'
]);

const AUTH_ROUTE_TOKEN_RE = /sso|login|signin|sign-in|oauth|oidc|saml|idp|auth/i;
const ROUTE_LITERAL_RE = /(['"])(\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)\1/g;

export function findHardcodedAuthRouteLiterals(text) {
  const found = new Set();
  ROUTE_LITERAL_RE.lastIndex = 0;
  let match;
  while ((match = ROUTE_LITERAL_RE.exec(text)) !== null) {
    const literal = match[2];
    if (!AUTH_ROUTE_TOKEN_RE.test(literal)) continue;
    if (GENERIC_AUTH_ROUTE_ALLOWLIST.has(literal.toLowerCase())) continue;
    found.add(literal);
  }
  return [...found].sort();
}
