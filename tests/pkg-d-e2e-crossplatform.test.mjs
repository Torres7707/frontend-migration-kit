import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { REPO_ROOT, initTempGitRepo, resolveTypeScript, resolveTypeScriptPath, runCli } from './helpers/test-env.mjs';

function runCliAsync(scriptRel, args = [], opts = {}) {
  const scriptAbs = path.isAbsolute(scriptRel) ? scriptRel : path.join(REPO_ROOT, scriptRel);
  const tsPath = resolveTypeScriptPath();
  const env = {
    ...process.env,
    ...(tsPath ? { PARITY_TS_PATH: tsPath } : {}),
    ...(opts.env || {})
  };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptAbs, ...args], {
      cwd: opts.cwd || REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const PARITY_SCRIPT = '.github/skills/migrate-core/scripts/parity.mjs';
const SPEC_PATH = path.join(REPO_ROOT, '.github/skills/migrate-core/scripts/parity-e2e.spec.ts');
const PARITY_MJS_PATH = path.join(REPO_ROOT, '.github/skills/migrate-core/scripts/parity.mjs');
const E2E_FIX_PLAYBOOK_PATH = path.join(
  REPO_ROOT,
  '.github/skills/parity-preflight/references/preflight-e2e-fix.md'
);

function makeTempDir(prefix = 'fmk-pkgd-e2e-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(
    abs,
    typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n',
    'utf8'
  );
  return abs;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readHistory(repoDir) {
  const p = path.join(repoDir, '.parity/history.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function startMockServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res()))
      });
    });
  });
}

function seedFakePlaywright(e2eDir, cliScriptSource, authCaptureSource = null) {
  writeFile(e2eDir, 'node_modules/@playwright/test/package.json', {
    name: '@playwright/test',
    version: '1.50.0'
  });
  writeFile(e2eDir, 'node_modules/@playwright/test/cli.js', cliScriptSource);
  if (authCaptureSource !== null) {
    writeFile(e2eDir, 'auth-capture.mjs', authCaptureSource);
  }
}

function createRepoWithLegacy(files = {}) {
  const legacyRepo = initTempGitRepo(
    {
      'package.json': { name: 'legacy-app', version: '1.0.0', scripts: { dev: 'node -e "setTimeout(()=>{},1000)"' } },
      'src/index.js': 'export const ok = true;\n'
    },
    { prefix: 'fmk-pkgd-legacy-' }
  );
  const legacyHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: legacyRepo.dir,
    encoding: 'utf8'
  }).trim();

  const repo = initTempGitRepo(
    {
      'package.json': { name: 'new-app', version: '1.0.0', scripts: { dev: 'node -e "setTimeout(()=>{},1000)"' } },
      'src/index.ts': 'export const ok = true;\n',
      '.parity/config.json': {
        legacyRoot: legacyRepo.dir,
        newRoot: 'src',
        lastLegacyHead: legacyHead
      },
      '.parity/project-rules.json': {
        adapted: true,
        apiUrlRegex: '^(\\/api\\/|\\/v\\d+\\/|https?:\\/\\/)',
        httpCalleeRegex: '^(axios|fetch|request)$',
        uiFeedbackCalleeRegex: '^alert$',
        stripUrlPrefixes: [],
        authRoutePatterns: ['/login', '/signin', '/oauth', '/callback', '/auth/callback', '/sso']
      },
      '.parity/modules.json': { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] },
      ...files
    },
    { prefix: 'fmk-pkgd-new-' }
  );

  return {
    repo,
    legacyRepo,
    legacyHead,
    cleanup: () => {
      repo.cleanup();
      legacyRepo.cleanup();
    }
  };
}

test('e2e-init enforces inside-repo boundary, protects business package.json, writes cross-platform scaffold & .gitignore, and validates URLs', () => {
  const repo = initTempGitRepo({
    'package.json': { name: 'business-app', version: '2.3.4' },
    'src/index.ts': 'export const app = true;\n',
    '.parity/config.json': { legacyRoot: '../missing-legacy', newRoot: 'src' }
  });
  const e2eDir = makeTempDir();
  const bizDir = makeTempDir('fmk-pkgd-biz-');

  try {
    // --dir . is ALWAYS rejected (exit 2), even with --allow-inside-repo
    const dotRes = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', '.'], { cwd: repo.dir });
    assert.equal(dotRes.status, 2, `Expected exit 2 for --dir ., got ${dotRes.status}\n${dotRes.stderr}`);

    const dotAllowRes = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', '.', '--allow-inside-repo'], { cwd: repo.dir });
    assert.equal(dotAllowRes.status, 2, `Expected exit 2 for --dir . even with --allow-inside-repo, got ${dotAllowRes.status}`);

    // --dir ./sub rejected without --allow-inside-repo, allowed with it
    const subReject = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', './sub-e2e'], { cwd: repo.dir });
    assert.equal(subReject.status, 2, `Expected exit 2 for ./sub-e2e without flag, got ${subReject.status}`);
    assert.equal(fs.existsSync(path.join(repo.dir, 'sub-e2e')), false);

    const subAllow = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', './sub-e2e', '--allow-inside-repo'], { cwd: repo.dir });
    assert.equal(subAllow.status, 0, subAllow.stderr + subAllow.stdout);
    assert.ok(fs.existsSync(path.join(repo.dir, 'sub-e2e/package.json')));

    // Business package.json protected even with --force
    const bizPkgContent = JSON.stringify({ name: 'business-app', version: '9.9.9' }, null, 2) + '\n';
    writeFile(bizDir, 'package.json', bizPkgContent);
    const bizForce = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', bizDir, '--force'], { cwd: repo.dir });
    assert.equal(bizForce.status, 2, `Expected exit 2 protecting business package.json, got ${bizForce.status}\n${bizForce.stderr}`);
    assert.equal(fs.readFileSync(path.join(bizDir, 'package.json'), 'utf8'), bizPkgContent);

    // Remote URL rejected without --allow-remote-url; IPv4 & IPv6 loopback accepted
    const remoteReject = runCli(
      PARITY_SCRIPT,
      ['e2e-init', '--dir', e2eDir, '--old-url', 'http://evil.example.com:3000'],
      { cwd: repo.dir }
    );
    assert.equal(remoteReject.status, 2, `Expected exit 2 for remote URL, got ${remoteReject.status}\n${remoteReject.stderr}`);

    const ipv6Ok = runCli(
      PARITY_SCRIPT,
      ['e2e-init', '--dir', e2eDir, '--old-url', 'http://[::1]:3000', '--new-url', 'http://127.0.0.1:5173'],
      { cwd: repo.dir }
    );
    assert.equal(ipv6Ok.status, 0, ipv6Ok.stderr + ipv6Ok.stdout);

    // Check generated package.json cross-platform hygiene
    const pkg = readJson(path.join(e2eDir, 'package.json'));
    assert.equal(pkg.$parityE2e, true);
    assert.equal(pkg.version, '1.1.0');
    const expectedScripts = ['install', 'auth', 'codegen', 'record', 'verify', 'verify:headed'];
    for (const key of expectedScripts) {
      assert.equal(pkg.scripts[key], `node run-e2e.mjs ${key}`, `Unexpected script for ${key}: ${pkg.scripts[key]}`);
    }
    for (const [k, v] of Object.entries(pkg.scripts)) {
      assert.ok(!v.includes("'"), `Script ${k} must not contain single quotes: ${v}`);
      assert.ok(!/[A-Z_]+=\S/.test(v), `Script ${k} must not contain POSIX KEY=val prefix: ${v}`);
    }

    // --force succeeds when existing package.json has $parityE2e: true or name === 'parity-e2e-runner'
    const forceOk = runCli(
      PARITY_SCRIPT,
      ['e2e-init', '--dir', e2eDir, '--force', '--old-url', 'http://localhost:3100', '--new-url', 'http://localhost:5174'],
      { cwd: repo.dir }
    );
    assert.equal(forceOk.status, 0, forceOk.stderr + forceOk.stdout);

    // Check .parity/e2e-config.json
    const e2eConfig = readJson(path.join(e2eDir, '.parity/e2e-config.json'));
    assert.equal(e2eConfig.oldUrl, 'http://localhost:3100');
    assert.equal(e2eConfig.newUrl, 'http://localhost:5174');
    assert.equal(typeof e2eConfig.channel, 'string');
    assert.equal(typeof e2eConfig.apiRegex, 'string');

    // Check run-e2e.mjs syntax and hardened install flags
    const runE2ePath = path.join(e2eDir, 'run-e2e.mjs');
    assert.ok(fs.existsSync(runE2ePath));
    const runE2eCheck = spawnSync(process.execPath, ['--check', runE2ePath], { encoding: 'utf8' });
    assert.equal(runE2eCheck.status, 0, runE2eCheck.stderr);
    const runE2eSrc = fs.readFileSync(runE2ePath, 'utf8');
    assert.match(runE2eSrc, /--ignore-scripts/);
    assert.match(runE2eSrc, /--no-audit/);
    assert.match(runE2eSrc, /--no-fund/);
    assert.match(runE2eSrc, /PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD/);

    // Check .gitignore entries
    const gitignoreLines = fs
      .readFileSync(path.join(e2eDir, '.gitignore'), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const req of [
      '.parity/har/',
      '.parity/golden/',
      '.parity/auth-profile.json',
      '.parity/auth.json',
      '.parity/auth-old.json',
      '.parity/auth-new.json',
      '.parity/auth-session.json',
      '.parity/auth-session-old.json',
      '.parity/auth-session-new.json'
    ]) {
      assert.ok(gitignoreLines.includes(req), `Missing ${req} in generated .gitignore`);
    }

    // Check auth-capture.mjs syntax, 0o600 permissions, AUTH_SIDE, TARGET_URL
    const authCapPath = path.join(e2eDir, 'auth-capture.mjs');
    const authCapCheck = spawnSync(process.execPath, ['--check', authCapPath], { encoding: 'utf8' });
    assert.equal(authCapCheck.status, 0, authCapCheck.stderr);
    const authCapSrc = fs.readFileSync(authCapPath, 'utf8');
    assert.match(authCapSrc, /chmodSync\([^,]+,\s*0o600\)/);
    assert.match(authCapSrc, /AUTH_SIDE/);
    assert.match(authCapSrc, /TARGET_URL/);
    assert.match(authCapSrc, /auth-old\.json/);
    assert.match(authCapSrc, /auth-new\.json/);
    assert.match(authCapSrc, /auth-session-old\.json/);
    assert.match(authCapSrc, /auth-session-new\.json/);

    // Check E2E-GUIDE.md documents offline/air-gapped setup
    const guide = fs.readFileSync(path.join(e2eDir, 'E2E-GUIDE.md'), 'utf8');
    assert.match(guide, /PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1/);
    assert.match(guide, /PARITY_BROWSER_PATH/);
    assert.match(guide, /--no-install/);
  } finally {
    repo.cleanup();
    fs.rmSync(e2eDir, { recursive: true, force: true });
    fs.rmSync(bizDir, { recursive: true, force: true });
  }
});

test('detectProjectAuthProfile preserves manual fields across re-runs, supports --refresh-auth-profile, and feeds authEndpoints into apiRegex', () => {
  const repo = initTempGitRepo({
    'src/api.ts': "export const run = () => fetch('/api/orders');\n",
    '.parity/config.json': { legacyRoot: '../missing-legacy', newRoot: 'src' },
    '.parity/project-rules.json': {
      adapted: true,
      apiUrlRegex: '^(\\/api\\/|\\/v\\d+\\/|https?:\\/\\/)',
      authRoutePatterns: ['/login', '/signin', '/oauth', '/callback', '/auth/callback', '/sso']
    },
    '.parity/e2e-auth-profile.json': {
      mechanisms: ['oauth-sso'],
      localStorageKeys: ['manual_token'],
      sessionStorageKeys: ['manual_sess'],
      authRoutes: ['/manual-login'],
      customAuthRoutes: ['/custom-auth'],
      authEndpoints: ['/auth/session'],
      loginHosts: ['idp.example.org'],
      devProxyPrefixes: ['/manual-proxy'],
      detectedPorts: { oldPort: 4100, newPort: 4200 },
      readySelector: '#app-shell',
      notes: 'keep me',
      allowRealWrites: true,
      storageAllowlist: ['theme'],
      headerAllowlist: ['x-tenant'],
      manualNeedsAuth: true
    }
  });
  const e2eDir = makeTempDir();
  try {
    const res1 = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', e2eDir], { cwd: repo.dir });
    assert.equal(res1.status, 0, res1.stderr + res1.stdout);

    const profile = readJson(path.join(repo.dir, '.parity/e2e-auth-profile.json'));
    assert.ok(profile.mechanisms.includes('oauth-sso'));
    assert.ok(!profile.mechanisms.includes('none'));
    assert.equal(profile.needsAuth, true);
    assert.equal(profile.manualNeedsAuth, true);
    assert.ok(profile.localStorageKeys.includes('manual_token'));
    assert.ok(profile.sessionStorageKeys.includes('manual_sess'));
    assert.ok(profile.authRoutes.includes('/manual-login'));
    assert.ok(profile.customAuthRoutes.includes('/custom-auth'));
    assert.ok(profile.authEndpoints.includes('/auth/session'));
    assert.ok(profile.loginHosts.includes('idp.example.org'));
    assert.ok(profile.devProxyPrefixes.includes('/manual-proxy'));
    assert.deepEqual(profile.detectedPorts, { oldPort: 4100, newPort: 4200 });
    assert.equal(profile.readySelector, '#app-shell');
    assert.equal(profile.notes, 'keep me');
    assert.equal(profile.allowRealWrites, true);
    assert.deepEqual(profile.storageAllowlist, ['theme']);
    assert.deepEqual(profile.headerAllowlist, ['x-tenant']);

    const e2eConfig = readJson(path.join(e2eDir, '.parity/e2e-config.json'));
    assert.ok(e2eConfig.apiRegex.includes('auth/session') || e2eConfig.apiRegex.includes('/auth/session'));
    assert.ok(e2eConfig.apiRegex.includes('manual-proxy') || e2eConfig.apiRegex.includes('/manual-proxy'));
    const apiRe = new RegExp(e2eConfig.apiRegex, 'i');
    assert.equal(apiRe.test('/auth/session'), true);
    assert.equal(apiRe.test('/manual-proxy/items'), true);

    // --refresh-auth-profile overwrites cleanly
    const res2 = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', e2eDir, '--refresh-auth-profile'], { cwd: repo.dir });
    assert.equal(res2.status, 0, res2.stderr + res2.stdout);
    const refreshed = readJson(path.join(repo.dir, '.parity/e2e-auth-profile.json'));
    assert.equal(refreshed.notes, undefined);
    assert.equal(refreshed.readySelector, null);
    assert.ok(!refreshed.loginHosts.includes('idp.example.org'));
  } finally {
    repo.cleanup();
    fs.rmSync(e2eDir, { recursive: true, force: true });
  }
});

test('e2e-run rejects shell injection commands and remote URLs, and redacts sensitive secrets from e2e-report.md', async () => {
  const { repo, cleanup } = createRepoWithLegacy();
  const e2eDir = makeTempDir();
  const srv = await startMockServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('ok');
  });

  try {
    // Reject shell metacharacters in --old-cmd / --new-cmd
    const badCmds = [
      'npm run dev; echo pwned',
      'npm run dev && whoami',
      'npm run dev | cat',
      'npm run dev `id`',
      'npm run dev $(whoami)',
      'npm run dev > out.txt',
      'npm run dev < in.txt'
    ];
    for (const bad of badCmds) {
      const r = runCli(
        PARITY_SCRIPT,
        ['e2e-run', '--dir', e2eDir, '--mode', 'record', '--old-cmd', bad, '--no-install'],
        { cwd: repo.dir }
      );
      assert.equal(r.status, 2, `Expected exit 2 for cmd=${bad}, got ${r.status}\n${r.stderr}`);
    }

    // Reject remote URL and non-http protocol
    const remoteRes = runCli(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'record', '--old-url', 'http://evil.example.com:3000', '--no-install'],
      { cwd: repo.dir }
    );
    assert.equal(remoteRes.status, 2, `Expected exit 2 for remote URL, got ${remoteRes.status}`);

    const ftpRes = runCli(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'record', '--old-url', 'ftp://localhost:3000', '--no-install'],
      { cwd: repo.dir }
    );
    assert.equal(ftpRes.status, 2, `Expected exit 2 for ftp URL, got ${ftpRes.status}`);

    // Seed fake Playwright emitting secrets and exiting 1
    seedFakePlaywright(
      e2eDir,
      [
        "console.error('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.rawjwt123');",
        "console.error('Cookie: session_id=secret-cookie-val; csrf=csrf-val');",
        "console.error('Set-Cookie: sid=set-cookie-secret; HttpOnly');",
        "console.error('x-auth-token: x-auth-secret');",
        "console.error('x-csrf-token: x-csrf-secret');",
        'console.error(JSON.stringify({ password: "plain-password-123", passwd: "p2-secret", secret: "s3-secret", token: "t4-secret", access_token: "at5-secret", refresh_token: "rt6-secret", id_token: "it7-secret", apiKey: "ak8-secret", api_key: "ak9-secret" }));',
        'process.exit(1);'
      ].join('\n')
    );

    const recFail = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'record', '--old-url', srv.url, '--no-install', '--reuse-running'],
      { cwd: repo.dir }
    );
    assert.equal(recFail.status, 3, `Expected exit 3 RECORD_FAILED, got ${recFail.status}\n${recFail.stderr}\n${recFail.stdout}`);
    const report = fs.readFileSync(path.join(repo.dir, '.parity/e2e-report.md'), 'utf8');
    assert.match(report, /\[REDACTED\]/);
    for (const leaked of [
      'rawjwt123',
      'eyJhbGciOiJIUzI1NiJ9',
      'secret-cookie-val',
      'csrf-val',
      'set-cookie-secret',
      'x-auth-secret',
      'x-csrf-secret',
      'plain-password-123',
      'p2-secret',
      's3-secret',
      't4-secret',
      'at5-secret',
      'rt6-secret',
      'it7-secret',
      'ak8-secret',
      'ak9-secret'
    ]) {
      assert.ok(!report.includes(leaked), `Secret leaked in e2e-report.md: ${leaked}\n${report}`);
    }
    const hist = readHistory(repo.dir);
    assert.ok(hist.some((h) => h.action === 'E2E_RECORD_FAILED'));
  } finally {
    await srv.close();
    cleanup();
    fs.rmSync(e2eDir, { recursive: true, force: true });
  }
});

test('mock server readiness rejects 404/500, refuses silent reuse without --reuse-running, enforces golden gate, exit codes, and safe reauth', async () => {
  const { repo, legacyHead, cleanup } = createRepoWithLegacy();
  const e2eDir = makeTempDir();
  const srv404 = await startMockServer((_req, res) => {
    res.writeHead(404);
    res.end('not found');
  });
  const srv500 = await startMockServer((_req, res) => {
    res.writeHead(500);
    res.end('server error');
  });
  const srv200 = await startMockServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('ok');
  });
  const srvRedirect = await startMockServer((_req, res) => {
    res.writeHead(302, { Location: '/login' });
    res.end('redirect');
  });

  try {
    // 404 and 500 must be rejected as NOT ready (exit 4)
    const r404 = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'record', '--old-url', srv404.url, '--no-install', '--no-autostart'],
      { cwd: repo.dir }
    );
    assert.equal(r404.status, 4, `Expected exit 4 for 404 server, got ${r404.status}\n${r404.stderr}`);

    const r500 = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'record', '--old-url', srv500.url, '--no-install', '--no-autostart'],
      { cwd: repo.dir }
    );
    assert.equal(r500.status, 4, `Expected exit 4 for 500 server, got ${r500.status}\n${r500.stderr}`);

    // Already-running 200 server refuses silent reuse without --reuse-running or --no-autostart
    const reuseRefuse = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'record', '--old-url', srv200.url, '--no-install'],
      { cwd: repo.dir }
    );
    assert.equal(reuseRefuse.status, 4, `Expected exit 4 PORT_ALREADY_IN_USE, got ${reuseRefuse.status}\n${reuseRefuse.stderr}`);
    assert.match(`${reuseRefuse.stderr}\n${fs.readFileSync(path.join(repo.dir, '.parity/e2e-report.md'), 'utf8')}`, /PORT_ALREADY_IN_USE/);

    // Stateful fake Playwright CLI & fake auth-capture.mjs
    const recordCountFile = path.join(e2eDir, 'record-count.txt');
    const verifyCountFile = path.join(e2eDir, 'verify-count.txt');
    const authSideLog = path.join(e2eDir, 'auth-side.log');
    const headedLog = path.join(e2eDir, 'headed.log');
    const scenarioFile = path.join(e2eDir, 'scenario.txt');

    const fakeCli = `
import fs from 'node:fs';
import path from 'node:path';
const mode = process.env.PARITY_MODE;
const scenario = fs.existsSync(${JSON.stringify(scenarioFile)}) ? fs.readFileSync(${JSON.stringify(scenarioFile)}, 'utf8').trim() : 'ok';
fs.writeFileSync(${JSON.stringify(headedLog)}, process.env.PARITY_HEADED || '', 'utf8');
if (mode === 'record') {
  const n = fs.existsSync(${JSON.stringify(recordCountFile)}) ? Number(fs.readFileSync(${JSON.stringify(recordCountFile)}, 'utf8')) : 0;
  fs.writeFileSync(${JSON.stringify(recordCountFile)}, String(n + 1), 'utf8');
  if (scenario === 'record-auth-expired') {
    console.error('PARITY_AUTH_EXPIRED: token expired during record');
    process.exit(1);
  }
  const dir = path.join(process.cwd(), '.parity/golden');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    schemaVersion: 2,
    legacyHead: process.env.PARITY_LEGACY_HEAD || null,
    updatedAt: new Date().toISOString(),
    cases: { 'sample-case': { recordedAt: new Date().toISOString(), legacyHead: process.env.PARITY_LEGACY_HEAD || null } }
  }, null, 2), 'utf8');
  process.exit(0);
}
if (mode === 'verify') {
  const n = fs.existsSync(${JSON.stringify(verifyCountFile)}) ? Number(fs.readFileSync(${JSON.stringify(verifyCountFile)}, 'utf8')) : 0;
  fs.writeFileSync(${JSON.stringify(verifyCountFile)}, String(n + 1), 'utf8');
  if (scenario === 'verify-mismatch') {
    console.error('expect(received).toEqual(expected) mismatch');
    process.exit(1);
  }
  if (scenario === 'verify-auth-once' && n === 0) {
    console.error('PARITY_AUTH_EXPIRED: 401 during verify');
    process.exit(1);
  }
  process.exit(0);
}
process.exit(0);
`;
    const fakeAuthCapture = `
import fs from 'node:fs';
import path from 'node:path';
const side = process.env.AUTH_SIDE || 'shared';
fs.appendFileSync(${JSON.stringify(authSideLog)}, side + '\\n', 'utf8');
const dataDir = path.join(process.cwd(), '.parity');
fs.mkdirSync(dataDir, { recursive: true });
const file = side === 'old' ? 'auth-old.json' : side === 'new' ? 'auth-new.json' : 'auth.json';
fs.writeFileSync(path.join(dataDir, file), '{}', 'utf8');
fs.writeFileSync(path.join(dataDir, 'auth.json'), '{}', 'utf8');
`;
    seedFakePlaywright(e2eDir, fakeCli, fakeAuthCapture);

    // --mode record --headed --json -> exit 0, RECORDED, E2E_RECORDED, PARITY_HEADED=1
    const recOk = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'record', '--old-url', srv200.url, '--no-install', '--reuse-running', '--headed', '--json'],
      { cwd: repo.dir }
    );
    assert.equal(recOk.status, 0, recOk.stderr + recOk.stdout);
    const recPayload = JSON.parse(recOk.stdout);
    assert.equal(recPayload.status, 'RECORDED');
    assert.equal(fs.readFileSync(headedLog, 'utf8'), '1');
    assert.ok(readHistory(repo.dir).some((h) => h.action === 'E2E_RECORDED'));

    // Golden gate: missing manifest.json exits 3
    const manifestPath = path.join(e2eDir, '.parity/golden/manifest.json');
    fs.rmSync(manifestPath, { force: true });
    const missingManifest = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'verify', '--new-url', srv200.url, '--no-install', '--reuse-running'],
      { cwd: repo.dir }
    );
    assert.equal(missingManifest.status, 3, `Expected exit 3 for missing manifest, got ${missingManifest.status}`);

    // Golden gate: stale legacyHead exits 3 without --allow-stale-golden, passes with it
    writeFile(e2eDir, '.parity/golden/manifest.json', {
      schemaVersion: 2,
      legacyHead: '0000000000000000000000000000000000000000',
      cases: { 'sample-case': { recordedAt: new Date().toISOString() } }
    });
    const staleReject = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'verify', '--new-url', srv200.url, '--no-install', '--reuse-running'],
      { cwd: repo.dir }
    );
    assert.equal(staleReject.status, 3, `Expected exit 3 for stale golden, got ${staleReject.status}`);

    const staleAllow = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'verify', '--new-url', srv200.url, '--no-install', '--reuse-running', '--allow-stale-golden', '--json'],
      { cwd: repo.dir }
    );
    assert.equal(staleAllow.status, 0, staleAllow.stderr + staleAllow.stdout);
    assert.equal(JSON.parse(staleAllow.stdout).status, 'PASSED');
    assert.ok(readHistory(repo.dir).some((h) => h.action === 'E2E_VERIFY_PASSED'));

    // Fresh manifest with verify mismatch -> exit 2, VERIFY_FAILED, E2E_VERIFY_FAILED
    writeFile(e2eDir, '.parity/golden/manifest.json', {
      schemaVersion: 2,
      legacyHead,
      cases: { 'sample-case': { recordedAt: new Date().toISOString(), legacyHead } }
    });
    fs.writeFileSync(scenarioFile, 'verify-mismatch', 'utf8');
    const verFail = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'verify', '--new-url', srv200.url, '--no-install', '--reuse-running'],
      { cwd: repo.dir }
    );
    assert.equal(verFail.status, 2, `Expected exit 2 VERIFY_FAILED, got ${verFail.status}`);
    assert.ok(readHistory(repo.dir).some((h) => h.action === 'E2E_VERIFY_FAILED'));

    // PARITY_AUTH_EXPIRED during record with --allow-real-writes -> exit 5, AUTH_FAILED, E2E_AUTH_FAILED, no retry
    fs.rmSync(recordCountFile, { force: true });
    fs.rmSync(authSideLog, { force: true });
    fs.writeFileSync(scenarioFile, 'record-auth-expired', 'utf8');
    const realWriteAuth = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'record', '--old-url', srv200.url, '--no-install', '--reuse-running', '--allow-real-writes'],
      { cwd: repo.dir }
    );
    assert.equal(realWriteAuth.status, 5, `Expected exit 5 AUTH_FAILED, got ${realWriteAuth.status}\n${realWriteAuth.stderr}`);
    assert.equal(fs.readFileSync(recordCountFile, 'utf8'), '1', 'Must NOT retry record when --allow-real-writes is set');
    assert.equal(fs.existsSync(authSideLog), false, 'Must NOT trigger reauth when --allow-real-writes is set');
    assert.match(fs.readFileSync(path.join(repo.dir, '.parity/e2e-report.md'), 'utf8'), /AUTH_FAILED/);
    assert.ok(readHistory(repo.dir).some((h) => h.action === 'E2E_AUTH_FAILED'));

    // PARITY_AUTH_EXPIRED during verify in --mode all -> re-auth new side, retry ONLY verify (record count === 1)
    fs.rmSync(recordCountFile, { force: true });
    fs.rmSync(verifyCountFile, { force: true });
    fs.rmSync(authSideLog, { force: true });
    fs.writeFileSync(scenarioFile, 'verify-auth-once', 'utf8');
    const verifyReauth = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'all', '--old-url', srv200.url, '--new-url', srv200.url, '--no-install', '--reuse-running', '--json'],
      { cwd: repo.dir }
    );
    assert.equal(verifyReauth.status, 0, verifyReauth.stderr + verifyReauth.stdout);
    assert.equal(fs.readFileSync(recordCountFile, 'utf8'), '1', 'Must NEVER re-run record when verify auth expires');
    assert.equal(fs.readFileSync(verifyCountFile, 'utf8'), '2');
    assert.equal(fs.readFileSync(authSideLog, 'utf8').trim(), 'new');

    // Runtime auth probe: 302 -> /login when needsAuth === false triggers auth-capture before record
    const probeRepo = createRepoWithLegacy({
      '.parity/e2e-auth-profile.json': {
        mechanisms: ['none'],
        needsAuth: false,
        authRoutes: ['/login'],
        loginHosts: [],
        localStorageKeys: [],
        sessionStorageKeys: [],
        customAuthRoutes: [],
        authEndpoints: [],
        devProxyPrefixes: []
      }
    });
    const probeE2e = makeTempDir();
    const probeAuthLog = path.join(probeE2e, 'probe-auth.log');
    try {
      seedFakePlaywright(
        probeE2e,
        'process.exit(0);\n',
        `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(probeAuthLog)}, process.env.AUTH_SIDE || 'shared', 'utf8');\n`
      );
      const probeRes = await runCliAsync(
        PARITY_SCRIPT,
        ['e2e-run', '--dir', probeE2e, '--mode', 'record', '--old-url', srvRedirect.url, '--no-install', '--reuse-running'],
        { cwd: probeRepo.repo.dir }
      );
      assert.equal(probeRes.status, 0, probeRes.stderr + probeRes.stdout);
      assert.equal(fs.existsSync(probeAuthLog), true, 'Runtime auth probe should trigger auth capture on 302 -> /login');
    } finally {
      probeRepo.cleanup();
      fs.rmSync(probeE2e, { recursive: true, force: true });
    }
  } finally {
    await srv404.close();
    await srv500.close();
    await srv200.close();
    await srvRedirect.close();
    cleanup();
    fs.rmSync(e2eDir, { recursive: true, force: true });
  }
});

test('parity-e2e.spec.ts passes typecheck and satisfies security, reliability, determinism, and shadowRoot requirements', () => {
  const tc = runCli('scripts/typecheck-repo.mjs');
  assert.equal(tc.status, 0, tc.stderr + tc.stdout);

  const spec = fs.readFileSync(SPEC_PATH, 'utf8');
  assert.match(spec, /try\s*\{[\s\S]*finally\s*\{[\s\S]*context\?\.close\(\)[\s\S]*browser\?\.close\(\)/);
  assert.match(spec, /PARITY_WRITE_BLOCKED_IN_RECORD/);
  assert.match(spec, /PARITY_ALLOW_REAL_WRITES/);
  assert.match(spec, /PARITY_HEADED/);
  assert.match(spec, /shadowRoot/);
  assert.match(spec, /crypto\.randomUUID/);
  assert.match(spec, /Date\.now/);
  assert.match(spec, /Math\.random/);
  assert.match(spec, /new Date|FrozenDate/);
  assert.match(spec, /schemaVersion:\s*2/);
  assert.match(spec, /manifest\.json/);
  assert.match(spec, /legacyHead/);
  assert.match(spec, /page\.on\('response'/);
  assert.match(spec, /input\[type="password"\]/);
  assert.match(spec, /PARITY_AUTH_EXPIRED/);
  assert.match(spec, /auth-old\.json/);
  assert.match(spec, /auth-new\.json/);
  assert.match(spec, /auth-session-old\.json/);
  assert.match(spec, /auth-session-new\.json/);
  assert.match(spec, /PARITY_VISUAL_CHECK/);
  assert.match(spec, /toHaveScreenshot/);
  assert.match(spec, /PARITY_SEMANTIC_HEADERS/);
  assert.match(spec, /storageAllowlist/);
  assert.doesNotMatch(spec, /waitUntil:\s*['"]networkidle['"]/);
  assert.doesNotMatch(spec, /waitForLoadState\(['"]networkidle['"]\)/);
  // 项目专属鉴权路由不得硬编码：已由 tests/p1-17-neutrality.test.mjs 的通用守卫统一覆盖

  // readySelector wait must NOT swallow errors via .catch(() => {})
  const readyLines = spec.split(/\r?\n/).filter((l) => l.includes('readySelector'));
  assert.ok(readyLines.length > 0);
  for (const line of readyLines) {
    assert.doesNotMatch(line, /\.catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/, `readySelector line swallows error: ${line}`);
  }

  // detectLocalBrowserChannel in parity.mjs scans PATH directly without invoking which
  const paritySrc = fs.readFileSync(PARITY_MJS_PATH, 'utf8');
  const helperStart = paritySrc.indexOf('function findExecutableInPath(');
  const fnStart = paritySrc.indexOf('function detectLocalBrowserChannel()');
  assert.ok(helperStart !== -1 && fnStart !== -1);
  const fnSlice = paritySrc.slice(helperStart, fnStart + 1600);
  assert.doesNotMatch(fnSlice, /spawnSync\(['"]which['"]/);
  assert.match(fnSlice, /accessSync/);
  assert.match(fnSlice, /X_OK/);
  assert.match(fnSlice, /PARITY_BROWSER_PATH/);
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']) {
    assert.ok(fnSlice.includes(bin), `detectLocalBrowserChannel missing ${bin}`);
  }
});

test('preflight-e2e-fix.md exists and covers oracle, allowed-diffs, tests, commit rules, and AUTH_BLOCKED', () => {
  assert.ok(fs.existsSync(E2E_FIX_PLAYBOOK_PATH), 'Missing preflight-e2e-fix.md');
  const text = fs.readFileSync(E2E_FIX_PLAYBOOK_PATH, 'utf8');
  for (const token of [
    '.parity/e2e-report.md',
    '../legacy-ref',
    '.parity/allowed-diffs.md',
    'parity.mjs run-tests',
    'parity.mjs recheck',
    '--no-verify',
    'git push',
    'STATUS: FIXED',
    'STATUS: CLEAN',
    'STATUS: AUTH_BLOCKED'
  ]) {
    assert.ok(text.includes(token), `preflight-e2e-fix.md missing ${token}`);
  }
  assert.ok(!text.includes('--passWithNoTests'), 'preflight-e2e-fix.md must not include literal --passWithNoTests');
});

function getUnusedPort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      s.close(() => resolve(addr.port));
    });
  });
}

function loadSpecRedactionHelpers() {
  const ts = resolveTypeScript();
  const spec = fs.readFileSync(SPEC_PATH, 'utf8');
  const keyReMatch = spec.match(/const SENSITIVE_KEY_RE =[\s\S]*?;/);
  const startIdx = spec.indexOf('function escapeRegExp(');
  const endIdx = spec.indexOf('function createApiMatcher(');
  assert.ok(keyReMatch && startIdx !== -1 && endIdx > startIdx, 'Could not locate redaction helpers in parity-e2e.spec.ts');
  const snippet = `${keyReMatch[0]}\n${spec.slice(startIdx, endIdx)}\nmodule.exports = { redactSensitiveText, redactFormUrlEncoded, redactHarFileOnDisk };`;
  const transpiled = ts.transpileModule(snippet, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'fs', transpiled)(mod, mod.exports, fs);
  return mod.exports;
}

function loadParityHelperExports(names) {
  const ts = resolveTypeScript();
  const src = fs.readFileSync(PARITY_MJS_PATH, 'utf8');
  const sf = ts.createSourceFile(PARITY_MJS_PATH, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const wanted = new Set(names.map((n) => (typeof n === 'string' ? n : n.name)));
  const parts = [];
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && wanted.has(stmt.name.text)) {
      parts.push(src.slice(stmt.getStart(sf), stmt.getEnd()));
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && wanted.has(decl.name.text)) {
          parts.push(src.slice(stmt.getStart(sf), stmt.getEnd()));
        }
      }
    }
  }
  const exportNames = [...wanted].join(', ');
  assert.equal(parts.length, wanted.size, `Missing helpers in parity.mjs; requested=${exportNames}, found=${parts.length}`);
  return new Function(`${parts.join('\n')}\nreturn { ${exportNames} };`)();
}

test('BLOCKER #1: e2e-run handles ENOENT on nonexistent --old-cmd without unhandled error and exits 4 quickly', async () => {
  const { repo, cleanup } = createRepoWithLegacy();
  const e2eDir = makeTempDir();
  const unusedPort = await getUnusedPort();
  try {
    seedFakePlaywright(e2eDir, 'process.exit(0);\n');
    const t0 = Date.now();
    const res = await runCliAsync(
      PARITY_SCRIPT,
      [
        'e2e-run',
        '--dir',
        e2eDir,
        '--mode',
        'record',
        '--old-url',
        `http://127.0.0.1:${unusedPort}`,
        '--old-cmd',
        'definitely-nonexistent-fmk-bin-xyz',
        '--no-install'
      ],
      { cwd: repo.dir }
    );
    const elapsedMs = Date.now() - t0;
    assert.equal(res.status, 4, `Expected exit 4 SERVER_FAILED, got ${res.status}\nstderr=${res.stderr}\nstdout=${res.stdout}`);
    assert.ok(elapsedMs < 10000, `Expected immediate abort (<10s), took ${elapsedMs}ms`);
    assert.doesNotMatch(res.stderr, /Unhandled ['"]error['"] event|node:events/);
    const report = fs.readFileSync(path.join(repo.dir, '.parity/e2e-report.md'), 'utf8');
    assert.match(report, /SERVER_FAILED/);
    assert.match(report, /ENOENT|SERVER_SPAWN_ERROR/);
    const hist = readHistory(repo.dir);
    assert.ok(hist.some((h) => h.action === 'E2E_SERVER_FAILED'));
  } finally {
    cleanup();
    fs.rmSync(e2eDir, { recursive: true, force: true });
  }
});

test('FIX #2: Windows .cmd/.bat spawn uses quoted verbatim command string with windowsVerbatimArguments and rejects metacharacters', () => {
  const { quoteWinCmdArg, resolveSafeSpawnTarget } = loadParityHelperExports([
    { name: 'SHELL_METACHAR_RE', isConst: true },
    'makeCliError',
    'quoteWinCmdArg',
    'resolveSafeSpawnTarget'
  ]);
  const winEnv = { ComSpec: 'C:\\Windows\\System32\\cmd.exe', npm_execpath: 'C:\\nodejs\\npm-cli.js' };

  // npm.cmd prefers process.execPath + npm_execpath
  const npmTarget = resolveSafeSpawnTarget('npm.cmd', ['install'], { platform: 'win32', env: winEnv });
  assert.equal(npmTarget.bin, process.execPath);
  assert.deepEqual(npmTarget.args, ['C:\\nodejs\\npm-cli.js', 'install']);
  assert.equal(npmTarget.windowsVerbatimArguments, false);

  // Generic .cmd wrapper quotes spaces and sets windowsVerbatimArguments: true
  const cmdTarget = resolveSafeSpawnTarget('C:\\Program Files\\tool.cmd', ['--port', '3000', '--dir', 'my app'], {
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  });
  assert.equal(cmdTarget.bin, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(cmdTarget.windowsVerbatimArguments, true);
  assert.deepEqual(cmdTarget.args, ['/d', '/s', '/c', '""C:\\Program Files\\tool.cmd" --port 3000 --dir "my app""']);

  // Direct .exe binary skips cmd.exe and verbatim mode
  const exeTarget = resolveSafeSpawnTarget('C:\\Program Files\\node.exe', ['server.js'], {
    platform: 'win32',
    env: winEnv
  });
  assert.equal(exeTarget.bin, 'C:\\Program Files\\node.exe');
  assert.equal(exeTarget.windowsVerbatimArguments, false);

  // Reject metacharacters and embedded double quotes
  for (const bad of ['a;b', 'a&b', '%COMSPEC%', 'a"b']) {
    assert.throws(
      () => quoteWinCmdArg(bad),
      (err) => err instanceof Error && err.exitCode === 2,
      `Expected exitCode 2 rejecting ${bad}`
    );
  }

  // Generated run-e2e.mjs mirrors quoteWinCmdArg and windowsVerbatimArguments: true
  const repo = initTempGitRepo({
    'src/index.ts': 'export const ok = true;\n',
    '.parity/config.json': { legacyRoot: '../missing', newRoot: 'src' }
  });
  const e2eDir = makeTempDir();
  try {
    const res = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', e2eDir], { cwd: repo.dir });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const runE2eSrc = fs.readFileSync(path.join(e2eDir, 'run-e2e.mjs'), 'utf8');
    assert.match(runE2eSrc, /quoteWinCmdArg/);
    assert.match(runE2eSrc, /windowsVerbatimArguments:\s*true/);
  } finally {
    repo.cleanup();
    fs.rmSync(e2eDir, { recursive: true, force: true });
  }
});

test('FIX #3: URL-encoded form, multipart/form-data, and corrupt HAR fail-closed redaction', () => {
  const { redactSensitiveText, redactFormUrlEncoded, redactHarFileOnDisk } = loadSpecRedactionHelpers();
  const parityHelpers = loadParityHelperExports([
    { name: 'SENSITIVE_KEY_EXACT_RE', isConst: true },
    { name: 'SENSITIVE_KEY_BROAD_RE', isConst: true },
    'escapeRegExp',
    'isSensitiveKey',
    'redactPlainSensitiveText',
    'extractMultipartBoundary',
    'parseMultipartPartHeaders',
    'redactMultipartText',
    'redactSensitiveText'
  ]);

  // URL-encoded form bodies preserve non-sensitive params
  const urlEnc1 = redactFormUrlEncoded('password=credential&next=/');
  assert.equal(urlEnc1, 'password=[REDACTED]&next=/');
  assert.equal(parityHelpers.redactSensitiveText('password=credential&next=/'), 'password=[REDACTED]&next=/');

  const urlEnc2 = redactFormUrlEncoded('user=alice&user_password=p%40ss&csrf_token=tok9&next=/home');
  assert.equal(urlEnc2, 'user=alice&user_password=[REDACTED]&csrf_token=[REDACTED]&next=/home');

  // Multipart form-data redacts sensitive fields and preserves non-sensitive ones
  const mpRaw =
    '--b\r\nContent-Disposition: form-data; name="username"\r\n\r\nalice\r\n' +
    '--b\r\nContent-Disposition: form-data; name="password"\r\n\r\nmp-secret-999\r\n--b--';
  const mpSpec = redactSensitiveText(mpRaw);
  assert.ok(!mpSpec.includes('mp-secret-999'), `Spec leaked multipart secret: ${mpSpec}`);
  assert.ok(mpSpec.includes('alice'));
  assert.ok(mpSpec.includes('[REDACTED]'));
  const mpParity = parityHelpers.redactSensitiveText(mpRaw);
  assert.ok(!mpParity.includes('mp-secret-999'), `parity.mjs leaked multipart secret: ${mpParity}`);
  assert.ok(mpParity.includes('alice'));
  assert.ok(mpParity.includes('[REDACTED]'));

  // Valid HAR with URL-encoded and multipart postData
  const harDir = makeTempDir('fmk-pkgd-har-');
  try {
    const validHarPath = path.join(harDir, 'valid.har');
    fs.writeFileSync(
      validHarPath,
      JSON.stringify({
        log: {
          entries: [
            {
              request: {
                url: 'http://127.0.0.1:3000/api/login',
                postData: { mimeType: 'application/x-www-form-urlencoded', text: 'password=credential&next=/' }
              }
            },
            {
              request: {
                url: 'http://127.0.0.1:3000/api/upload',
                postData: { mimeType: 'multipart/form-data; boundary=b', text: mpRaw }
              }
            }
          ]
        }
      }),
      'utf8'
    );
    redactHarFileOnDisk(validHarPath);
    const cleaned = fs.readFileSync(validHarPath, 'utf8');
    assert.ok(!cleaned.includes('credential'));
    assert.ok(!cleaned.includes('mp-secret-999'));
    assert.ok(cleaned.includes('next=/'));
    assert.ok(cleaned.includes('alice'));

    // Corrupt HAR MUST fail closed: delete file and throw PARITY_HAR_REDACTION_FAILED
    const badHarPath = path.join(harDir, 'corrupt.har');
    fs.writeFileSync(badHarPath, '{not-json password=raw-leak', 'utf8');
    assert.throws(
      () => redactHarFileOnDisk(badHarPath),
      (err) => err instanceof Error && /PARITY_HAR_REDACTION_FAILED/.test(err.message)
    );
    assert.equal(fs.existsSync(badHarPath), false, 'Corrupt unredacted HAR must be deleted fail-closed');
  } finally {
    fs.rmSync(harDir, { recursive: true, force: true });
  }
});

test('FIX #3b: nested multipart HAR redaction respects declared boundaries and malformed multipart fails closed', () => {
  const { redactHarFileOnDisk } = loadSpecRedactionHelpers();
  const parityHelpers = loadParityHelperExports([
    { name: 'SENSITIVE_KEY_EXACT_RE', isConst: true },
    { name: 'SENSITIVE_KEY_BROAD_RE', isConst: true },
    'escapeRegExp',
    'isSensitiveKey',
    'redactPlainSensitiveText',
    'extractMultipartBoundary',
    'parseMultipartPartHeaders',
    'redactMultipartText',
    'redactSensitiveText'
  ]);

  const innerMultipart = [
    '--innerB',
    'Content-Disposition: form-data; name="note"',
    '',
    'keep-sibling-note',
    '--innerB',
    'Content-Disposition: form-data; name="password"',
    '',
    'nested-credential-123',
    '--innerB--'
  ].join('\r\n');

  const nestedOuter = [
    '--outerB',
    'Content-Disposition: form-data; name="username"',
    '',
    'alice',
    '--outerB',
    'Content-Disposition: form-data; name="bundle"',
    'Content-Type: multipart/mixed; boundary=innerB',
    '',
    innerMultipart,
    '--outerB',
    'Content-Disposition: form-data; name="password"',
    '',
    'first-half\r\n--fake-inner\r\nsecond-half-secret',
    '--outerB--'
  ].join('\r\n');

  const harDir = makeTempDir('fmk-pkgd-nested-har-');
  try {
    // 1. Boundary declared in postData.mimeType
    const nestedHar1 = path.join(harDir, 'nested-mime.har');
    fs.writeFileSync(
      nestedHar1,
      JSON.stringify({
        log: {
          entries: [
            {
              request: {
                url: 'http://127.0.0.1:3000/api/nested',
                postData: { mimeType: 'multipart/form-data; boundary=outerB', text: nestedOuter }
              }
            }
          ]
        }
      }),
      'utf8'
    );
    redactHarFileOnDisk(nestedHar1);
    const cleaned1 = fs.readFileSync(nestedHar1, 'utf8');
    assert.ok(!cleaned1.includes('nested-credential-123'), `Leaked nested secret: ${cleaned1}`);
    assert.ok(!cleaned1.includes('first-half'), `Leaked first half before fake boundary: ${cleaned1}`);
    assert.ok(!cleaned1.includes('second-half-secret'), `Leaked second half after fake boundary: ${cleaned1}`);
    assert.ok(cleaned1.includes('alice'));
    assert.ok(cleaned1.includes('keep-sibling-note'));
    assert.ok(cleaned1.includes('[REDACTED]'));

    // 2. Boundary declared in request Content-Type header (omitted from postData.mimeType)
    const nestedHar2 = path.join(harDir, 'nested-header.har');
    fs.writeFileSync(
      nestedHar2,
      JSON.stringify({
        log: {
          entries: [
            {
              request: {
                url: 'http://127.0.0.1:3000/api/nested-header',
                headers: [{ name: 'Content-Type', value: 'multipart/form-data; boundary="outerB"' }],
                postData: { mimeType: 'multipart/form-data', text: nestedOuter }
              }
            }
          ]
        }
      }),
      'utf8'
    );
    redactHarFileOnDisk(nestedHar2);
    const cleaned2 = fs.readFileSync(nestedHar2, 'utf8');
    assert.ok(!cleaned2.includes('nested-credential-123'), `Leaked nested secret (header boundary): ${cleaned2}`);
    assert.ok(!cleaned2.includes('first-half'));
    assert.ok(!cleaned2.includes('second-half-secret'));
    assert.ok(cleaned2.includes('alice'));
    assert.ok(cleaned2.includes('keep-sibling-note'));

    // 3. Mirror check on parity.mjs redactSensitiveText
    const parityCleaned = parityHelpers.redactSensitiveText(nestedOuter);
    assert.ok(!parityCleaned.includes('nested-credential-123'), `parity.mjs leaked nested secret: ${parityCleaned}`);
    assert.ok(!parityCleaned.includes('first-half'));
    assert.ok(!parityCleaned.includes('second-half-secret'));
    assert.ok(parityCleaned.includes('alice'));
    assert.ok(parityCleaned.includes('keep-sibling-note'));

    // 4. Malformed HAR: missing closing boundary -> fail closed & delete
    const missingCloseHar = path.join(harDir, 'missing-close.har');
    fs.writeFileSync(
      missingCloseHar,
      JSON.stringify({
        log: {
          entries: [
            {
              request: {
                url: 'http://127.0.0.1:3000/api/broken',
                postData: {
                  mimeType: 'multipart/form-data; boundary=outerB',
                  text: '--outerB\r\nContent-Disposition: form-data; name="password"\r\n\r\nleak-1'
                }
              }
            }
          ]
        }
      }),
      'utf8'
    );
    assert.throws(
      () => redactHarFileOnDisk(missingCloseHar),
      (err) => err instanceof Error && /PARITY_HAR_REDACTION_FAILED/.test(err.message)
    );
    assert.equal(fs.existsSync(missingCloseHar), false, 'Missing-closing-boundary HAR must be deleted fail-closed');

    // 5. Malformed HAR: missing header/body blank-line separator -> fail closed & delete
    const badHeaderHar = path.join(harDir, 'bad-header.har');
    fs.writeFileSync(
      badHeaderHar,
      JSON.stringify({
        log: {
          entries: [
            {
              request: {
                url: 'http://127.0.0.1:3000/api/broken-header',
                postData: {
                  mimeType: 'multipart/form-data; boundary=outerB',
                  text: '--outerB\r\nnot-a-valid-header-or-body\r\n--outerB--'
                }
              }
            }
          ]
        }
      }),
      'utf8'
    );
    assert.throws(
      () => redactHarFileOnDisk(badHeaderHar),
      (err) => err instanceof Error && /PARITY_HAR_REDACTION_FAILED/.test(err.message)
    );
    assert.equal(fs.existsSync(badHeaderHar), false, 'Malformed-header HAR must be deleted fail-closed');

    // 6. Excessive multipart nesting (> 8 levels) -> fail closed & delete
    let deepBody = '--b10\r\nContent-Disposition: form-data; name="password"\r\n\r\ntoo-deep-secret\r\n--b10--';
    for (let i = 9; i >= 0; i--) {
      deepBody = [
        `--b${i}`,
        `Content-Disposition: form-data; name="wrap${i}"`,
        `Content-Type: multipart/mixed; boundary=b${i + 1}`,
        '',
        deepBody,
        `--b${i}--`
      ].join('\r\n');
    }
    const tooDeepHar = path.join(harDir, 'too-deep.har');
    fs.writeFileSync(
      tooDeepHar,
      JSON.stringify({
        log: {
          entries: [
            {
              request: {
                url: 'http://127.0.0.1:3000/api/deep',
                postData: { mimeType: 'multipart/form-data; boundary=b0', text: deepBody }
              }
            }
          ]
        }
      }),
      'utf8'
    );
    assert.throws(
      () => redactHarFileOnDisk(tooDeepHar),
      (err) => err instanceof Error && /PARITY_HAR_REDACTION_FAILED/.test(err.message)
    );
    assert.equal(fs.existsSync(tooDeepHar), false, 'Over-deep nested multipart HAR must be deleted fail-closed');
  } finally {
    fs.rmSync(harDir, { recursive: true, force: true });
  }
});

test('FIX #4: detectProjectAuthProfile deep-clones existing profile preserving unknown keys, nested objects, and non-string items', () => {
  const repo = initTempGitRepo({
    'src/api.ts': "export const run = () => fetch('/api/orders');\n",
    '.parity/config.json': { legacyRoot: '../missing-legacy', newRoot: 'src' },
    '.parity/e2e-auth-profile.json': {
      mechanisms: ['oauth-sso'],
      customAuthRoutes: ['/my-auth', { pattern: '/rx-auth', exact: true }],
      customTeamTag: 'checkout-v2',
      customSso: { tenant: 'acme', retryPolicy: { max: 3, codes: [401, 403] } },
      detectedPorts: { oldPort: 4100, newPort: 4200, customPort: 9000 }
    }
  });
  const e2eDir = makeTempDir();
  try {
    const res1 = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', e2eDir], { cwd: repo.dir });
    assert.equal(res1.status, 0, res1.stderr + res1.stdout);
    const p1 = readJson(path.join(repo.dir, '.parity/e2e-auth-profile.json'));
    assert.equal(p1.customTeamTag, 'checkout-v2');
    assert.deepEqual(p1.customSso, { tenant: 'acme', retryPolicy: { max: 3, codes: [401, 403] } });
    assert.deepEqual(p1.customAuthRoutes, ['/my-auth', { pattern: '/rx-auth', exact: true }]);
    assert.deepEqual(p1.detectedPorts, { oldPort: 4100, newPort: 4200, customPort: 9000 });

    const res2 = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', e2eDir, '--refresh-auth-profile'], { cwd: repo.dir });
    assert.equal(res2.status, 0, res2.stderr + res2.stdout);
    const p2 = readJson(path.join(repo.dir, '.parity/e2e-auth-profile.json'));
    assert.equal(p2.customTeamTag, undefined);
    assert.equal(p2.customSso, undefined);
  } finally {
    repo.cleanup();
    fs.rmSync(e2eDir, { recursive: true, force: true });
  }
});

test('FIX #5: golden freshness gate rejects null manifest.legacyHead and stale/null per-case legacyHead', async () => {
  const { repo, legacyHead, cleanup } = createRepoWithLegacy();
  const e2eDir = makeTempDir();
  const srv200 = await startMockServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('ok');
  });
  try {
    seedFakePlaywright(e2eDir, 'process.exit(0);\n');

    // manifest.legacyHead === null
    writeFile(e2eDir, '.parity/golden/manifest.json', {
      schemaVersion: 2,
      legacyHead: null,
      cases: { 'case-a': { recordedAt: new Date().toISOString(), legacyHead } }
    });
    const nullManifestReject = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'verify', '--new-url', srv200.url, '--no-install', '--reuse-running'],
      { cwd: repo.dir }
    );
    assert.equal(nullManifestReject.status, 3, `Expected exit 3 for null manifest.legacyHead, got ${nullManifestReject.status}`);

    const nullManifestAllow = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'verify', '--new-url', srv200.url, '--no-install', '--reuse-running', '--allow-stale-golden'],
      { cwd: repo.dir }
    );
    assert.equal(nullManifestAllow.status, 0, nullManifestAllow.stderr + nullManifestAllow.stdout);

    // Per-case stale legacyHead
    writeFile(e2eDir, '.parity/golden/manifest.json', {
      schemaVersion: 2,
      legacyHead,
      cases: {
        'case-a': { recordedAt: new Date().toISOString(), legacyHead },
        'case-b': { recordedAt: new Date().toISOString(), legacyHead: '1111111111111111111111111111111111111111' }
      }
    });
    const staleCaseReject = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'verify', '--new-url', srv200.url, '--no-install', '--reuse-running'],
      { cwd: repo.dir }
    );
    assert.equal(staleCaseReject.status, 3, `Expected exit 3 for stale per-case legacyHead, got ${staleCaseReject.status}`);

    const staleCaseAllow = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'verify', '--new-url', srv200.url, '--no-install', '--reuse-running', '--allow-stale-golden'],
      { cwd: repo.dir }
    );
    assert.equal(staleCaseAllow.status, 0, staleCaseAllow.stderr + staleCaseAllow.stdout);

    // Per-case null legacyHead
    writeFile(e2eDir, '.parity/golden/manifest.json', {
      schemaVersion: 2,
      legacyHead,
      cases: { 'case-a': { recordedAt: new Date().toISOString(), legacyHead: null } }
    });
    const nullCaseReject = await runCliAsync(
      PARITY_SCRIPT,
      ['e2e-run', '--dir', e2eDir, '--mode', 'verify', '--new-url', srv200.url, '--no-install', '--reuse-running'],
      { cwd: repo.dir }
    );
    assert.equal(nullCaseReject.status, 3, `Expected exit 3 for null per-case legacyHead, got ${nullCaseReject.status}`);

    // Spec enforces freshness and supports PARITY_ALLOW_STALE_GOLDEN
    const spec = fs.readFileSync(SPEC_PATH, 'utf8');
    assert.match(spec, /PARITY_ALLOW_STALE_GOLDEN/);
    assert.match(spec, /manifest\.legacyHead/);
    assert.match(spec, /golden\.legacyHead/);
  } finally {
    await srv200.close();
    cleanup();
    fs.rmSync(e2eDir, { recursive: true, force: true });
  }
});

test('FIX #6: e2e-init without --force skips existing valid parity package.json, e2e-config.json, and auth-profile.json', () => {
  const repo = initTempGitRepo({
    'src/index.ts': 'export const ok = true;\n',
    '.parity/config.json': { legacyRoot: '../missing-legacy', newRoot: 'src' }
  });
  const e2eDir = makeTempDir();
  try {
    const r1 = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', e2eDir], { cwd: repo.dir });
    assert.equal(r1.status, 0, r1.stderr + r1.stdout);

    const pkgPath = path.join(e2eDir, 'package.json');
    const cfgPath = path.join(e2eDir, '.parity/e2e-config.json');
    const authPath = path.join(e2eDir, '.parity/auth-profile.json');

    const pkg = readJson(pkgPath);
    pkg.scripts['custom:smoke'] = 'node run-e2e.mjs verify';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

    const cfg = readJson(cfgPath);
    cfg.customNote = 'keep-me';
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');

    const auth = readJson(authPath);
    auth.manualLocal = true;
    fs.writeFileSync(authPath, JSON.stringify(auth, null, 2) + '\n', 'utf8');

    // Without --force: preserves all 3 customized files
    const r2 = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', e2eDir], { cwd: repo.dir });
    assert.equal(r2.status, 0, r2.stderr + r2.stdout);
    assert.equal(readJson(pkgPath).scripts['custom:smoke'], 'node run-e2e.mjs verify');
    assert.equal(readJson(cfgPath).customNote, 'keep-me');
    assert.equal(readJson(authPath).manualLocal, true);
    assert.match(r2.stdout, /package\.json/);
    assert.match(r2.stdout, /\.parity\/e2e-config\.json/);
    assert.match(r2.stdout, /\.parity\/auth-profile\.json/);

    // With --force: overwrites cleanly
    const r3 = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', e2eDir, '--force'], { cwd: repo.dir });
    assert.equal(r3.status, 0, r3.stderr + r3.stdout);
    assert.equal(readJson(pkgPath).scripts['custom:smoke'], undefined);
    assert.equal(readJson(cfgPath).customNote, undefined);
    assert.equal(readJson(authPath).manualLocal, undefined);
  } finally {
    repo.cleanup();
    fs.rmSync(e2eDir, { recursive: true, force: true });
  }
});

test('FIX #7: e2e-init rejects symlinked parent dir pointing into repo even when leaf does not exist', () => {
  const repo = initTempGitRepo({
    'src/index.ts': 'export const ok = true;\n',
    '.parity/config.json': { legacyRoot: '../missing-legacy', newRoot: 'src' }
  });
  const symHost = makeTempDir('fmk-pkgd-sym-');
  try {
    const linkIntoSrc = path.join(symHost, 'link-into-src');
    const linkToRoot = path.join(symHost, 'link-to-root');
    fs.symlinkSync(path.join(repo.dir, 'src'), linkIntoSrc, 'dir');
    fs.symlinkSync(repo.dir, linkToRoot, 'dir');

    const newLeaf = path.join(linkIntoSrc, 'new-leaf');
    const r1 = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', newLeaf], { cwd: repo.dir });
    assert.equal(r1.status, 2, `Expected exit 2 for symlink parent + missing leaf, got ${r1.status}\n${r1.stderr}`);
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/new-leaf')), false);

    const r2 = runCli(PARITY_SCRIPT, ['e2e-init', '--dir', linkToRoot, '--allow-inside-repo'], { cwd: repo.dir });
    assert.equal(r2.status, 2, `Expected exit 2 for symlink pointing to repo root, got ${r2.status}\n${r2.stderr}`);
  } finally {
    repo.cleanup();
    fs.rmSync(symHost, { recursive: true, force: true });
  }
});
