import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO_ROOT, initTempGitRepo, runCli } from './helpers/test-env.mjs';
import { buildNeutralityRules, findHardcodedAuthRouteLiterals } from './helpers/neutrality.mjs';

// 仓库内不保留组织私有字样：内置通用规则 + 维护者本地词表（FMK_NEUTRALITY_TERMS / .neutrality-terms.local.json）
const DENYLIST = buildNeutralityRules();

test('open-source neutrality denylist has zero violations across tracked kit files', () => {
  const out = execFileSync(
    'git',
    ['ls-files', '--', '.github', 'README.md', 'CHANGELOG.md', '.parity', '.vscode'],
    { cwd: REPO_ROOT, encoding: 'utf8' }
  );
  const files = out.split('\n').map((s) => s.trim()).filter(Boolean);
  assert.ok(files.length > 0, 'Expected tracked files to scan');

  const violations = [];
  for (const relPath of files) {
    const absPath = path.join(REPO_ROOT, relPath);
    if (!fs.existsSync(absPath)) continue;
    const lines = fs.readFileSync(absPath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const rule of DENYLIST) {
        if (rule.re.test(line)) {
          violations.push(`${relPath}:${i + 1} [${rule.label}] ${line.trim()}`);
        }
      }
    }
  }

  assert.deepEqual(violations, [], `Neutrality violations found:\n${violations.join('\n')}`);
});

test('parity.mjs e2e-init detects configured authRoutePatterns and does not hardcode a project-specific route', () => {
  const caseA = initTempGitRepo({
    'src/auth.ts': "export const go = () => { window.location.href = '/custom-sso-entry'; };\n",
    '.parity/config.json': { legacyRoot: '../nonexistent-legacy', newRoot: 'src' },
    '.parity/project-rules.json': { adapted: true, authRoutePatterns: ['/custom-sso-entry'] }
  });
  const outDirA = fs.mkdtempSync(path.join(path.dirname(caseA.dir), 'fmk-e2e-'));
  try {
    const res = runCli(
      '.github/skills/migrate-core/scripts/parity.mjs',
      ['e2e-init', '--dir', outDirA],
      { cwd: caseA.dir }
    );
    assert.equal(res.status, 0, `e2e-init failed: ${res.stderr}\n${res.stdout}`);
    const profile = JSON.parse(
      fs.readFileSync(path.join(caseA.dir, '.parity/e2e-auth-profile.json'), 'utf8')
    );
    assert.equal(profile.needsAuth, true);
    assert.ok(profile.authRoutes.includes('/custom-sso-entry'), `Expected /custom-sso-entry in ${JSON.stringify(profile.authRoutes)}`);
    assert.ok(profile.mechanisms.includes('oauth-sso'), `Expected oauth-sso in ${JSON.stringify(profile.mechanisms)}`);
  } finally {
    fs.rmSync(outDirA, { recursive: true, force: true });
    caseA.cleanup();
  }

  const caseB = initTempGitRepo({
    'src/page.ts': "export const jump = () => { window.location.href = '/unlisted-idp-entry'; };\n",
    '.parity/config.json': { legacyRoot: '../nonexistent-legacy', newRoot: 'src' }
  });
  const outDirB = fs.mkdtempSync(path.join(path.dirname(caseB.dir), 'fmk-e2e-'));
  try {
    const res = runCli(
      '.github/skills/migrate-core/scripts/parity.mjs',
      ['e2e-init', '--dir', outDirB],
      { cwd: caseB.dir }
    );
    assert.equal(res.status, 0, `e2e-init failed: ${res.stderr}\n${res.stdout}`);
    const profile = JSON.parse(
      fs.readFileSync(path.join(caseB.dir, '.parity/e2e-auth-profile.json'), 'utf8')
    );
    assert.equal(profile.needsAuth, false);
    assert.ok(!profile.authRoutes.some((r) => r.includes('unlisted-idp-entry')), `Unexpected unlisted route in ${JSON.stringify(profile.authRoutes)}`);
    assert.deepEqual(profile.mechanisms, ['none']);
  } finally {
    fs.rmSync(outDirB, { recursive: true, force: true });
    caseB.cleanup();
  }
});

test('legacy-prober reads configured authRoutePatterns and does not hardcode a project-specific route', () => {
  const caseA = initTempGitRepo({
    'legacy-app/package.json': { name: 'legacy-app', dependencies: { react: '18.0.0' } },
    'legacy-app/src/index.js': "export function authRedirect() { window.location.assign('/custom-sso-entry'); }\n",
    '.parity/project-rules.json': { authRoutePatterns: ['/custom-sso-entry'] }
  });
  try {
    const res = runCli(
      '.github/skills/migrate-core/scripts/migrate.mjs',
      ['probe-legacy', '--dir', 'legacy-app', '--json'],
      { cwd: caseA.dir }
    );
    assert.equal(res.status, 0, `probe-legacy failed: ${res.stderr}\n${res.stdout}`);
    const profile = JSON.parse(res.stdout);
    assert.equal(profile.authSignals.needsAuth, true);
    assert.ok(
      profile.authSignals.mechanisms.includes('oauth-sso'),
      `Expected oauth-sso in ${JSON.stringify(profile.authSignals.mechanisms)}`
    );
  } finally {
    caseA.cleanup();
  }

  const caseB = initTempGitRepo({
    'legacy-app/package.json': { name: 'legacy-app', dependencies: { react: '18.0.0' } },
    'legacy-app/src/index.js': "export function authRedirect() { window.location.assign('/unlisted-idp-entry'); }\n"
  });
  try {
    const res = runCli(
      '.github/skills/migrate-core/scripts/migrate.mjs',
      ['probe-legacy', '--dir', 'legacy-app', '--json'],
      { cwd: caseB.dir }
    );
    assert.equal(res.status, 0, `probe-legacy failed: ${res.stderr}\n${res.stdout}`);
    const profile = JSON.parse(res.stdout);
    assert.equal(profile.authSignals.needsAuth, false);
    assert.deepEqual(profile.authSignals.mechanisms, ['none']);
  } finally {
    caseB.cleanup();
  }
});

test('parity.mjs unblock-plan classifies neutral hook/oidc/idp auth blockers under ENV_OR_HOOK_WITH_PATCH', () => {
  const repo = initTempGitRepo({
    '.parity/modules.json': {
      modules: [
        { name: 'mod-hook', layer: 1, summary: 'hook auth', oldPaths: ['old/a.js'], newPaths: ['src/a.ts'] },
        { name: 'mod-oidc', layer: 1, summary: 'oidc token', oldPaths: ['old/b.js'], newPaths: ['src/b.ts'] }
      ],
      deprecatedOldFiles: [],
      ignoredNewFiles: []
    },
    '.parity/state.json': {
      modules: {
        'mod-hook': { status: 'BLOCKED', blockReason: 'commit-msg hook 401/403 oidc idp rejected commit' },
        'mod-oidc': { status: 'BLOCKED', blockReason: '401 oidc idp token expired' }
      }
    }
  });
  try {
    const res = runCli(
      '.github/skills/migrate-core/scripts/parity.mjs',
      ['unblock-plan', '--json'],
      { cwd: repo.dir }
    );
    assert.equal(res.status, 0, `unblock-plan failed: ${res.stderr}\n${res.stdout}`);
    const plan = JSON.parse(res.stdout);
    const names = plan.queues.ENV_OR_HOOK_WITH_PATCH.map((m) => m.name);
    assert.ok(names.includes('mod-hook'), `Expected mod-hook in ENV_OR_HOOK_WITH_PATCH: ${JSON.stringify(names)}`);
    assert.ok(names.includes('mod-oidc'), `Expected mod-oidc in ENV_OR_HOOK_WITH_PATCH: ${JSON.stringify(names)}`);
  } finally {
    repo.cleanup();
  }
});

test('legacy-prober detects msal and does not false-positive on default /callback route', () => {
  const msalRepo = initTempGitRepo({
    'legacy-app/package.json': { name: 'legacy-app', dependencies: { react: '18.0.0' } },
    'legacy-app/src/auth.js':
      "import { PublicClientApplication } from '@azure/msal-browser';\nexport const pca = new PublicClientApplication({});\n"
  });
  try {
    const res = runCli(
      '.github/skills/migrate-core/scripts/migrate.mjs',
      ['probe-legacy', '--dir', 'legacy-app', '--json'],
      { cwd: msalRepo.dir }
    );
    assert.equal(res.status, 0, `probe-legacy failed: ${res.stderr}\n${res.stdout}`);
    const profile = JSON.parse(res.stdout);
    assert.equal(profile.authSignals.needsAuth, true);
    assert.ok(
      profile.authSignals.mechanisms.includes('oauth-sso'),
      `Expected oauth-sso for msal in ${JSON.stringify(profile.authSignals.mechanisms)}`
    );
  } finally {
    msalRepo.cleanup();
  }

  const callbackRepo = initTempGitRepo({
    'legacy-app/package.json': { name: 'legacy-app', dependencies: { react: '18.0.0' } },
    'legacy-app/src/pay.js': "export const url = '/payment/callback';\n",
    '.parity/project-rules.json': {
      authRoutePatterns: ['/login', '/signin', '/oauth', '/callback', '/auth/callback', '/sso']
    }
  });
  try {
    const res = runCli(
      '.github/skills/migrate-core/scripts/migrate.mjs',
      ['probe-legacy', '--dir', 'legacy-app', '--json'],
      { cwd: callbackRepo.dir }
    );
    assert.equal(res.status, 0, `probe-legacy failed: ${res.stderr}\n${res.stdout}`);
    const profile = JSON.parse(res.stdout);
    assert.equal(profile.authSignals.needsAuth, false);
    assert.deepEqual(profile.authSignals.mechanisms, ['none']);
  } finally {
    callbackRepo.cleanup();
  }
});

test('parity.mjs unblock-plan avoids false positives on Unexpected token and :401: stack lines', () => {
  const repo = initTempGitRepo({
    '.parity/modules.json': {
      modules: [
        { name: 'mod-access-token', layer: 1, summary: 'access token', oldPaths: ['old/a.js'], newPaths: ['src/a.ts'] },
        { name: 'mod-syntax', layer: 1, summary: 'syntax err', oldPaths: ['old/b.js'], newPaths: ['src/b.ts'] },
        { name: 'mod-stackline', layer: 1, summary: 'stack line', oldPaths: ['old/c.js'], newPaths: ['src/c.ts'] }
      ],
      deprecatedOldFiles: [],
      ignoredNewFiles: []
    },
    '.parity/state.json': {
      modules: {
        'mod-access-token': { status: 'BLOCKED', blockReason: 'access token expired while pushing' },
        'mod-syntax': { status: 'BLOCKED', blockReason: 'SyntaxError: Unexpected token < in JSON' },
        'mod-stackline': { status: 'BLOCKED', blockReason: 'RangeError: invalid value at src/orders.ts:401:12' }
      }
    }
  });
  try {
    const res = runCli(
      '.github/skills/migrate-core/scripts/parity.mjs',
      ['unblock-plan', '--json'],
      { cwd: repo.dir }
    );
    assert.equal(res.status, 0, `unblock-plan failed: ${res.stderr}\n${res.stdout}`);
    const plan = JSON.parse(res.stdout);
    const envNames = plan.queues.ENV_OR_HOOK_WITH_PATCH.map((m) => m.name);
    const deepNames = plan.queues.DEEP_LOGIC.map((m) => m.name);
    assert.ok(envNames.includes('mod-access-token'), `Expected mod-access-token in ENV_OR_HOOK_WITH_PATCH: ${JSON.stringify(envNames)}`);
    assert.ok(!envNames.includes('mod-syntax'), `Unexpected mod-syntax in ENV_OR_HOOK_WITH_PATCH: ${JSON.stringify(envNames)}`);
    assert.ok(!envNames.includes('mod-stackline'), `Unexpected mod-stackline in ENV_OR_HOOK_WITH_PATCH: ${JSON.stringify(envNames)}`);
    assert.ok(deepNames.includes('mod-syntax'), `Expected mod-syntax in DEEP_LOGIC: ${JSON.stringify(deepNames)}`);
    assert.ok(deepNames.includes('mod-stackline'), `Expected mod-stackline in DEEP_LOGIC: ${JSON.stringify(deepNames)}`);
  } finally {
    repo.cleanup();
  }
});

test('scripts/lint-repo.mjs rejects hardcoded personal paths in tracked files', () => {
  const repo = initTempGitRepo({
    'src/leak.js': [
      "export const mac = '/Users/alice/app';",
      "export const win = 'C:\\\\Users\\\\alice\\\\app';",
      "export const linux = '/home/alice/app';"
    ].join('\n') + '\n'
  });
  try {
    const res = runCli('scripts/lint-repo.mjs', [], {
      cwd: repo.dir,
      env: { LINT_REPO_ROOT: repo.dir }
    });
    assert.equal(res.status, 1, `Expected lint-repo failure, got status=${res.status}\nstdout=${res.stdout}\nstderr=${res.stderr}`);
    assert.match(res.stderr, /\[personal-path\] src\/leak\.js:1.*\/Users\//);
    assert.match(res.stderr, /\[personal-path\] src\/leak\.js:2.*C:\\+Users\\/i);
    assert.match(res.stderr, /\[personal-path\] src\/leak\.js:3.*\/home\//);
  } finally {
    repo.cleanup();
  }
});
test('scripts/lint-repo.mjs honours locally supplied neutrality terms', () => {
  const repo = initTempGitRepo({
    'README.md': '# kit\n\nInternal portal: AcmeInternalPortal\n'
  });
  try {
    const fail = runCli('scripts/lint-repo.mjs', [], {
      cwd: repo.dir,
      env: { LINT_REPO_ROOT: repo.dir, FMK_NEUTRALITY_TERMS: JSON.stringify(['AcmeInternalPortal']) }
    });
    assert.equal(fail.status, 1, `Expected lint-repo failure, got status=${fail.status}\nstdout=${fail.stdout}\nstderr=${fail.stderr}`);
    assert.match(fail.stderr, /\[neutrality\] README\.md:3 \(local term #1\)/);

    const pass = runCli('scripts/lint-repo.mjs', [], {
      cwd: repo.dir,
      env: { LINT_REPO_ROOT: repo.dir }
    });
    assert.equal(pass.status, 0, `Expected lint-repo success without local terms: ${pass.stderr}`);
  } finally {
    repo.cleanup();
  }
});

test('kit scripts hardcode no project-specific auth route literal', () => {
  const files = execFileSync('git', ['ls-files', '--', '.github/skills/migrate-core/scripts'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  })
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  assert.ok(files.length > 0, 'Expected kit script files to scan');

  const violations = [];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    for (const literal of findHardcodedAuthRouteLiterals(text)) {
      violations.push(`${rel}: ${literal}`);
    }
  }
  assert.deepEqual(violations, [], `Hardcoded auth route literals found:\n${violations.join('\n')}`);
});

