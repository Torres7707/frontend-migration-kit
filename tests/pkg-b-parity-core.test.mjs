import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { initTempGitRepo, runCli } from './helpers/test-env.mjs';
import * as fsGit from '../.github/skills/migrate-core/scripts/lib/fs-git.mjs';

const PARITY_SCRIPT = '.github/skills/migrate-core/scripts/parity.mjs';

function runGit(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function commitAll(cwd, message) {
  runGit(cwd, ['add', '-A']);
  runGit(cwd, ['commit', '-q', '--no-verify', '-m', message]);
  return runGit(cwd, ['rev-parse', 'HEAD']).trim();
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

function makeTempDir(prefix = 'fmk-pkgb-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeBaseParity(root, { modules, unitTest = { framework: 'none', runCmd: null }, state = { modules: {} }, rules = {} }) {
  writeFile(root, '.parity/config.json', {
    legacyRoot: 'old',
    newRoot: 'src',
    sinceRev: null,
    lastLegacyHead: null,
    unitTest
  });
  writeFile(root, '.parity/project-rules.json', {
    adapted: true,
    apiUrlRegex: '^(\\/api\\/|\\/v\\d+\\/|https?:\\/\\/)',
    httpCalleeRegex: '^(axios|fetch|request|http|service|\\$http)(\\.(get|post|put|delete|patch))?$|\\.(post|put|delete|patch)$',
    uiFeedbackCalleeRegex: '^(message|notification|toast|Modal)\\.(error|warn|warning|success|info|confirm)$|^(alert|confirm)$',
    stripUrlPrefixes: [],
    authRoutePatterns: ['/login', '/signin', '/oauth', '/callback', '/auth/callback', '/sso'],
    ...rules
  });
  writeFile(root, '.parity/modules.json', {
    modules,
    deprecatedOldFiles: [],
    ignoredNewFiles: []
  });
  writeFile(root, '.parity/state.json', state);
  writeFile(root, '.parity/ledger.json', { fingerprints: {} });
}

test('fs-git exports, atomic writeJson, throwing readJson, and warning readJsonl', () => {
  for (const name of [
    'SOURCE_EXT_RE',
    'SOURCE_EXT_NO_VUE_RE',
    'execGit',
    'requireGit',
    'ensureToolDirGitignore',
    'readJson',
    'writeJson',
    'readJsonl',
    'collectAllSourceFiles',
    'loadTypeScript',
    'getDirtyWorkspaceFiles'
  ]) {
    assert.ok(name in fsGit, `Expected export ${name} from fs-git.mjs`);
  }

  assert.equal(fsGit.SOURCE_EXT_RE.test('a.mjs'), true);
  assert.equal(fsGit.SOURCE_EXT_RE.test('a.vue'), true);
  assert.equal(fsGit.SOURCE_EXT_NO_VUE_RE.test('a.mjs'), true);
  assert.equal(fsGit.SOURCE_EXT_NO_VUE_RE.test('a.vue'), false);

  const dir = makeTempDir();
  try {
    const goodPath = path.join(dir, 'good.json');
    fsGit.writeJson(goodPath, { hello: 'world' });
    assert.deepEqual(fsGit.readJson(goodPath, {}), { hello: 'world' });
    const leftTmp = fs.readdirSync(dir).filter((f) => f.includes('.tmp.'));
    assert.deepEqual(leftTmp, []);

    const badPath = path.join(dir, 'bad.json');
    fs.writeFileSync(badPath, '{not valid json', 'utf8');
    assert.throws(
      () => fsGit.readJson(badPath, {}),
      (err) => err instanceof Error && err.exitCode === 1
    );

    const logPath = path.join(dir, 'history.jsonl');
    fs.writeFileSync(logPath, '{"ok":1}\nnot-json\n{"ok":2}\n', 'utf8');
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    let parsed;
    try {
      parsed = fsGit.readJsonl(logPath);
    } finally {
      console.warn = origWarn;
    }
    assert.deepEqual(parsed, [{ ok: 1 }, { ok: 2 }]);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes(logPath), `Expected file path in warning: ${warnings[0]}`);
    assert.ok(warnings[0].includes('2'), `Expected line number 2 in warning: ${warnings[0]}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fs-git execGit preserves leading spaces, requireGit throws exitCode 3, getDirtyWorkspaceFiles parses renames/quotes and exempts tool dirs', () => {
  const nonGit = makeTempDir();
  try {
    assert.throws(
      () => fsGit.requireGit(['status', '--porcelain'], nonGit),
      (err) => err instanceof Error && err.exitCode === 3
    );
    assert.throws(
      () => fsGit.getDirtyWorkspaceFiles(nonGit),
      (err) => err instanceof Error && err.exitCode === 3
    );
  } finally {
    fs.rmSync(nonGit, { recursive: true, force: true });
  }

  const repo = initTempGitRepo({
    'src/app.js': 'export const a = 1;\n',
    'src/oldName.ts': 'export const oldName = 1;\n'
  });
  try {
    writeFile(repo.dir, 'src/app.js', 'export const a = 2;\n');
    const res = fsGit.execGit(['status', '--porcelain'], repo.dir);
    assert.equal(res.ok, true);
    assert.equal(res.stdout, ' M src/app.js', 'Leading space on porcelain status must be preserved');

    runGit(repo.dir, ['mv', 'src/oldName.ts', 'src/newName.ts']);
    writeFile(repo.dir, 'src/file with spaces.js', 'export const s = 1;\n');
    writeFile(repo.dir, '.parity/state.json', { modules: {} });
    writeFile(repo.dir, '.migrate/state.json', { modules: {} });

    const dirty = fsGit.getDirtyWorkspaceFiles(repo.dir);
    assert.ok(!dirty.some((d) => d.path.startsWith('.parity') || d.path.startsWith('.migrate')));
    const renamed = dirty.find((d) => d.path === 'src/newName.ts');
    assert.ok(renamed, `Expected rename entry in ${JSON.stringify(dirty)}`);
    assert.equal(renamed.origPath, 'src/oldName.ts');
    assert.ok(dirty.some((d) => d.path === 'src/file with spaces.js'), `Expected quoted path parsed in ${JSON.stringify(dirty)}`);
  } finally {
    repo.cleanup();
  }
});

test('fs-git collectAllSourceFiles handles .mjs/.vue, symlinks, dangling symlinks, circular loops, and ensureToolDirGitignore preserves existing files', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'src/a.mjs', 'export const a = 1;\n');
    writeFile(dir, 'src/b.vue', '<template><div/></template>\n');
    writeFile(dir, 'extra/c.ts', 'export const c = 1;\n');
    fs.symlinkSync(path.join(dir, 'extra'), path.join(dir, 'src/linked-extra'), 'dir');
    fs.symlinkSync(path.join(dir, 'does-not-exist'), path.join(dir, 'src/dangling.js'));
    fs.symlinkSync(path.join(dir, 'src'), path.join(dir, 'src/self-loop'), 'dir');

    const withVue = fsGit.collectAllSourceFiles('src', { cwd: dir, includeVue: true }).map((p) => path.relative(dir, p).replace(/\\/g, '/'));
    assert.ok(withVue.includes('src/a.mjs'));
    assert.ok(withVue.includes('src/b.vue'));
    assert.ok(withVue.includes('src/linked-extra/c.ts'));
    assert.ok(!withVue.some((p) => p.includes('dangling')));

    const noVue = fsGit.collectAllSourceFiles('src', { cwd: dir, includeVue: false }).map((p) => path.relative(dir, p).replace(/\\/g, '/'));
    assert.ok(noVue.includes('src/a.mjs'));
    assert.ok(!noVue.includes('src/b.vue'));

    const parityDir = path.join(dir, '.parity');
    const migrateDir = path.join(dir, '.migrate');
    assert.equal(fsGit.ensureToolDirGitignore(parityDir, 'parity'), true);
    const pIgnore = fs.readFileSync(path.join(parityDir, '.gitignore'), 'utf8');
    for (const pat of ['*-audit.md', 'snapshots/', 'diagnosis/', 'quarantine/', 'auth*.json', 'e2e-report.md', 'preflight-report.md', 'e2e-auth-profile.json']) {
      assert.ok(pIgnore.includes(pat), `Missing ${pat} in .parity/.gitignore`);
    }
    fs.writeFileSync(path.join(parityDir, '.gitignore'), '# custom\n', 'utf8');
    assert.equal(fsGit.ensureToolDirGitignore(parityDir, 'parity'), false);
    assert.equal(fs.readFileSync(path.join(parityDir, '.gitignore'), 'utf8'), '# custom\n');

    assert.equal(fsGit.ensureToolDirGitignore(migrateDir, 'migrate'), true);
    const mIgnore = fs.readFileSync(path.join(migrateDir, '.gitignore'), 'utf8');
    for (const pat of ['tmp-*', 'dependency-dag.json', '*-profile.json', 'migration-blueprint.json', 'state.json', 'history.jsonl']) {
      assert.ok(mIgnore.includes(pat), `Missing ${pat} in .migrate/.gitignore`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P0-3: init writes .parity/.gitignore; dirty-check ignores .parity/.migrate, exits 2 when dirty, exits 3 on git error', () => {
  const repo = initTempGitRepo({
    'src/index.ts': 'export const ok = true;\n'
  });
  try {
    const initRes = runCli(PARITY_SCRIPT, ['init', '--legacy', 'old', '--new', 'src'], { cwd: repo.dir });
    assert.equal(initRes.status, 0, initRes.stderr + initRes.stdout);
    assert.ok(fs.existsSync(path.join(repo.dir, '.parity/.gitignore')));

    writeFile(repo.dir, '.migrate/state.json', { modules: {} });
    const cleanRes = runCli(PARITY_SCRIPT, ['dirty-check', '--json'], { cwd: repo.dir });
    assert.equal(cleanRes.status, 0, cleanRes.stderr + cleanRes.stdout);

    writeFile(repo.dir, 'src/dirty.ts', 'export const x = 1;\n');
    const dirtyRes = runCli(PARITY_SCRIPT, ['dirty-check', '--json'], { cwd: repo.dir });
    assert.equal(dirtyRes.status, 2, dirtyRes.stderr + dirtyRes.stdout);
    const payload = JSON.parse(dirtyRes.stdout);
    assert.ok(JSON.stringify(payload).includes('src/dirty.ts'));
  } finally {
    repo.cleanup();
  }

  const nonGit = makeTempDir();
  try {
    const errRes = runCli(PARITY_SCRIPT, ['dirty-check'], { cwd: nonGit });
    assert.equal(errRes.status, 3, errRes.stderr + errRes.stdout);
  } finally {
    fs.rmSync(nonGit, { recursive: true, force: true });
  }
});

test('P2-3: unknown flags exit 1, status is read-only without --apply, next --dry-run does not mutate files', () => {
  const repo = initTempGitRepo({
    'old/a.js': 'export const a = 1;\n',
    'src/a.ts': 'export const a = 1;\n'
  });
  try {
    writeBaseParity(repo.dir, {
      modules: [{ name: 'mod-a', layer: 1, summary: 'A', oldPaths: ['old/a.js'], newPaths: ['src/a.ts'] }],
      state: {
        modules: {
          'mod-a': { status: 'BLOCKED', blockReason: 'legacy v2.0 block' }
        }
      }
    });
    commitAll(repo.dir, 'chore: parity setup');

    const badFlag1 = runCli(PARITY_SCRIPT, ['status', '--unknown-flag'], { cwd: repo.dir });
    assert.equal(badFlag1.status, 1);
    assert.match(badFlag1.stderr, /未知参数:\s*--unknown-flag/);

    const badFlag2 = runCli(PARITY_SCRIPT, ['status', '--unknown-flag=1'], { cwd: repo.dir });
    assert.equal(badFlag2.status, 1);
    assert.match(badFlag2.stderr, /未知参数:\s*--unknown-flag/);

    const beforeState = fs.readFileSync(path.join(repo.dir, '.parity/state.json'), 'utf8');
    const beforeConfig = fs.readFileSync(path.join(repo.dir, '.parity/config.json'), 'utf8');

    const statusRo = runCli(PARITY_SCRIPT, ['status'], { cwd: repo.dir });
    assert.equal(statusRo.status, 0, statusRo.stderr + statusRo.stdout);
    assert.equal(fs.readFileSync(path.join(repo.dir, '.parity/state.json'), 'utf8'), beforeState);
    assert.equal(fs.readFileSync(path.join(repo.dir, '.parity/config.json'), 'utf8'), beforeConfig);

    const nextDry = runCli(PARITY_SCRIPT, ['next', '--dry-run', '--json'], { cwd: repo.dir });
    assert.equal(nextDry.status, 0, nextDry.stderr + nextDry.stdout);
    assert.equal(fs.readFileSync(path.join(repo.dir, '.parity/state.json'), 'utf8'), beforeState);
    assert.equal(fs.readFileSync(path.join(repo.dir, '.parity/config.json'), 'utf8'), beforeConfig);
    assert.equal(fs.existsSync(path.join(repo.dir, '.parity/SUMMARY.md')), false);

    const statusApply = runCli(PARITY_SCRIPT, ['status', '--apply'], { cwd: repo.dir });
    assert.equal(statusApply.status, 0, statusApply.stderr + statusApply.stdout);
    const afterState = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/state.json'), 'utf8'));
    assert.equal(afterState.modules['mod-a'].status, 'RETRY_LATER');
  } finally {
    repo.cleanup();
  }
});

test('P0-8: zero-suspect audit & all-EQUIVALENT verify-diagnosis transition to FIXED, diagnose validates ALLOWED_DIFF/fp/JSON, run-tests & mark-verified seal strictly', () => {
  const repo = initTempGitRepo({
    'old/zero.js': 'export function f(x) { if (x > 1) return x; return 0; }\n',
    'src/zero.ts': 'export function f(x: number) { if (x > 1) return x; return 0; }\n',
    'old/diff.js': 'export function g(a) { if (a === 1) return 1; if (a === 2) return 2; return 0; }\n',
    'src/diff.ts': 'export function g(a: number) { return a; }\n',
    'pass-jest.mjs': "console.log('Tests:       3 passed, 3 total');\n",
    'pass-vitest.mjs': "console.log(' Tests  4 passed (4)');\n",
    'pass-wtr.mjs': "console.log('Passed 2 tests');\n",
    'pass-node.mjs': "console.log('ℹ pass 6');\n",
    'pass-mocha.mjs': "console.log('  7 passing (12ms)');\n",
    'pass-zero.mjs': "console.log('# pass 0');\n",
    'fail-test.mjs': "console.log('Tests: 2 passed'); process.exit(1);\n"
  });
  try {
    writeBaseParity(repo.dir, {
      modules: [
        { name: 'zero-mod', layer: 1, summary: 'zero', oldPaths: ['old/zero.js'], newPaths: ['src/zero.ts'] },
        { name: 'diff-mod', layer: 1, summary: 'diff', oldPaths: ['old/diff.js'], newPaths: ['src/diff.ts'] }
      ],
      unitTest: { framework: 'jest', runCmd: 'node pass-jest.mjs' }
    });
    writeFile(repo.dir, '.parity/allowed-diffs.md', [
      '| 编号 | 模块 | 老项目行为 | 新项目行为 | 变更原因 |',
      '| --- | --- | --- | --- | --- |',
      '| DIFF-001 | diff-mod | old branch | new branch | approved |',
      '| DIFF-002 | other-mod | old | new | wrong mod |'
    ].join('\n') + '\n');
    commitAll(repo.dir, 'chore: baseline');

    // Zero-suspect audit -> FIXED (not VERIFIED), next -> RUN_RECHECK
    const zAudit = runCli(PARITY_SCRIPT, ['audit', 'zero-mod'], { cwd: repo.dir });
    assert.equal(zAudit.status, 0, zAudit.stderr + zAudit.stdout);
    let state = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/state.json'), 'utf8'));
    assert.equal(state.modules['zero-mod'].status, 'FIXED');
    assert.equal(state.modules['zero-mod'].zeroSuspectAudit, true);
    const nextRes = runCli(PARITY_SCRIPT, ['next', '--dry-run', '--json'], { cwd: repo.dir });
    assert.equal(JSON.parse(nextRes.stdout).action, 'RUN_RECHECK');

    // mark-verified rejects non-FIXED status
    const mvNonFixed = runCli(PARITY_SCRIPT, ['mark-verified', 'diff-mod'], { cwd: repo.dir });
    assert.equal(mvNonFixed.status, 2);

    // Audit diff-mod
    const dAudit = runCli(PARITY_SCRIPT, ['audit', 'diff-mod'], { cwd: repo.dir });
    assert.equal(dAudit.status, 0, dAudit.stderr + dAudit.stdout);
    const activeAudit = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/snapshots/diff-mod-active-audit.json'), 'utf8'));
    assert.ok(activeAudit.items.length >= 2, `Expected >=2 suspects, got ${activeAudit.items.length}`);

    // Malformed JSON -> exit 2
    const badJsonFile = writeFile(repo.dir, '.parity/tmp-bad.json', '{broken');
    assert.equal(runCli(PARITY_SCRIPT, ['diagnose', 'diff-mod', '--input', badJsonFile], { cwd: repo.dir }).status, 2);

    // Unmatched entry -> exit 2
    const unmatchFile = writeFile(repo.dir, '.parity/tmp-unmatch.json', [
      { id: 'DEC-OLD-999', verdict: 'EQUIVALENT', evidence: 'src/diff.ts:1' }
    ]);
    assert.equal(runCli(PARITY_SCRIPT, ['diagnose', 'diff-mod', '--input', unmatchFile], { cwd: repo.dir }).status, 2);

    // ALLOWED_DIFF without diffId -> exit 2
    const noDiffIdFile = writeFile(repo.dir, '.parity/tmp-nodiff.json', [
      { id: activeAudit.items[0].id, verdict: 'ALLOWED_DIFF', evidence: 'src/diff.ts:1' }
    ]);
    assert.equal(runCli(PARITY_SCRIPT, ['diagnose', 'diff-mod', '--input', noDiffIdFile], { cwd: repo.dir }).status, 2);

    // ALLOWED_DIFF wrong module -> exit 2
    const wrongModDiff = writeFile(repo.dir, '.parity/tmp-wrongmod.json', [
      { id: activeAudit.items[0].id, verdict: 'ALLOWED_DIFF', diffId: 'DIFF-002', evidence: 'src/diff.ts:1 DIFF-002' }
    ]);
    assert.equal(runCli(PARITY_SCRIPT, ['diagnose', 'diff-mod', '--input', wrongModDiff], { cwd: repo.dir }).status, 2);

    // Valid diagnose matching by fp with shifted id, plus ALLOWED_DIFF DIFF-001
    const shiftedDiag = activeAudit.items.map((item, idx) =>
      idx === 0
        ? { id: 'SHIFTED-ID-99', fp: item.fp, verdict: 'ALLOWED_DIFF', evidence: 'src/diff.ts:1 DIFF-001' }
        : { id: 'SHIFTED-ID-' + idx, fp: item.fp, verdict: 'EQUIVALENT', evidence: 'src/diff.ts:1' }
    );
    const validDiagFile = writeFile(repo.dir, '.parity/tmp-valid.json', shiftedDiag);
    const diagOk = runCli(PARITY_SCRIPT, ['diagnose', 'diff-mod', '--input', validDiagFile], { cwd: repo.dir });
    assert.equal(diagOk.status, 0, diagOk.stderr + diagOk.stdout);
    const diagLines = fs.readFileSync(path.join(repo.dir, '.parity/diagnosis/diff-mod.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(diagLines[0].fp, activeAudit.items[0].fp);
    assert.equal(diagLines[0].diffId, 'DIFF-001');

    // verify-diagnosis matches by fp even with shifted ids; all EQUIVALENT/ALLOWED_DIFF -> FIXED (not VERIFIED)
    const vdOk = runCli(PARITY_SCRIPT, ['verify-diagnosis', 'diff-mod'], { cwd: repo.dir });
    assert.equal(vdOk.status, 0, vdOk.stderr + vdOk.stdout);
    state = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/state.json'), 'utf8'));
    assert.equal(state.modules['diff-mod'].status, 'FIXED');
    assert.equal(state.modules['diff-mod'].needsCodeFix, false);

    // Invalid verdict in JSONL -> exit 2
    const origJsonl = fs.readFileSync(path.join(repo.dir, '.parity/diagnosis/diff-mod.jsonl'), 'utf8');
    fs.writeFileSync(
      path.join(repo.dir, '.parity/diagnosis/diff-mod.jsonl'),
      JSON.stringify({ id: activeAudit.items[0].id, fp: activeAudit.items[0].fp, verdict: 'BOGUS', evidence: 'src/diff.ts:1' }) + '\n',
      'utf8'
    );
    assert.equal(runCli(PARITY_SCRIPT, ['verify-diagnosis', 'diff-mod'], { cwd: repo.dir }).status, 2);
    fs.writeFileSync(path.join(repo.dir, '.parity/diagnosis/diff-mod.jsonl'), origJsonl, 'utf8');

    // run-tests rejects shell metacharacters
    assert.equal(runCli(PARITY_SCRIPT, ['run-tests', 'zero-mod', '--cmd', 'node pass-jest.mjs && echo hi'], { cwd: repo.dir }).status, 1);
    assert.equal(runCli(PARITY_SCRIPT, ['run-tests', 'zero-mod', '--cmd', 'node pass-jest.mjs; ls'], { cwd: repo.dir }).status, 1);
    assert.equal(runCli(PARITY_SCRIPT, ['run-tests', 'zero-mod', '--cmd', 'node $(echo pass-jest.mjs)'], { cwd: repo.dir }).status, 1);

    // run-tests parses Jest/Vitest/WTR/Node/Mocha and fails on 0-pass or non-zero exit
    for (const [script, expectedCount, usePassthrough] of [
      ['pass-vitest.mjs', 4, false],
      ['pass-wtr.mjs', 2, true],
      ['pass-node.mjs', 6, false],
      ['pass-mocha.mjs', 7, true],
      ['pass-jest.mjs', 3, false]
    ]) {
      const args = usePassthrough
        ? ['run-tests', 'zero-mod', '--', 'node', script]
        : ['run-tests', 'zero-mod', '--cmd', `node ${script}`];
      const rt = runCli(PARITY_SCRIPT, args, { cwd: repo.dir });
      assert.equal(rt.status, 0, `${script}: ${rt.stderr}\n${rt.stdout}`);
      const receipt = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/snapshots/zero-mod-test-receipt.json'), 'utf8'));
      assert.equal(receipt.passedCount, expectedCount);
      assert.equal(receipt.exitCode, 0);
      assert.equal(receipt.module, 'zero-mod');
    }

    assert.notEqual(runCli(PARITY_SCRIPT, ['run-tests', 'zero-mod', '--cmd', 'node fail-test.mjs'], { cwd: repo.dir }).status, 0);
    // Test receipt with 0 passed fails and mark-verified rejects it
    assert.notEqual(runCli(PARITY_SCRIPT, ['run-tests', 'zero-mod', '--cmd', 'node pass-zero.mjs'], { cwd: repo.dir }).status, 0);

    // mark-verified rejects missing recheck snapshot
    assert.equal(runCli(PARITY_SCRIPT, ['mark-verified', 'zero-mod'], { cwd: repo.dir }).status, 2);

    // Run recheck on zero-mod, then reject 0-pass receipt
    assert.equal(runCli(PARITY_SCRIPT, ['recheck', 'zero-mod'], { cwd: repo.dir }).status, 0);
    assert.equal(runCli(PARITY_SCRIPT, ['mark-verified', 'zero-mod'], { cwd: repo.dir }).status, 2);

    // Save passing receipt, then make a commit so both recheck & receipt are stale -> exit 2
    assert.equal(runCli(PARITY_SCRIPT, ['run-tests', 'zero-mod', '--cmd', 'node pass-jest.mjs'], { cwd: repo.dir }).status, 0);
    writeFile(repo.dir, 'notes.txt', 'bump head\n');
    commitAll(repo.dir, 'chore: bump head');
    assert.equal(runCli(PARITY_SCRIPT, ['mark-verified', 'zero-mod'], { cwd: repo.dir }).status, 2);

    // Fresh recheck + fresh passing receipt -> rejects unregistered --diff-id
    assert.equal(runCli(PARITY_SCRIPT, ['recheck', 'zero-mod'], { cwd: repo.dir }).status, 0);
    assert.equal(runCli(PARITY_SCRIPT, ['run-tests', 'zero-mod', '--cmd', 'node pass-jest.mjs'], { cwd: repo.dir }).status, 0);
    assert.equal(runCli(PARITY_SCRIPT, ['mark-verified', 'zero-mod', '--diff-id', 'DIFF-999'], { cwd: repo.dir }).status, 2);

    // Now mark-verified succeeds
    const mvOk = runCli(PARITY_SCRIPT, ['mark-verified', 'zero-mod'], { cwd: repo.dir });
    assert.equal(mvOk.status, 0, mvOk.stderr + mvOk.stdout);
    state = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/state.json'), 'utf8'));
    assert.equal(state.modules['zero-mod'].status, 'VERIFIED');
  } finally {
    repo.cleanup();
  }
});

test('P0-8 #4: harvestV1Diagnoses resets currentSectionVerdict on unrelated headings', () => {
  const repo = initTempGitRepo({
    'old/h.js': 'export function h(x) { if (x > 10) return 1; return 0; }\n',
    'src/h.ts': 'export function h() { return 0; }\n'
  });
  try {
    writeBaseParity(repo.dir, {
      modules: [{ name: 'h-mod', layer: 1, summary: 'h', oldPaths: ['old/h.js'], newPaths: ['src/h.ts'] }]
    });
    writeFile(repo.dir, '.parity/h-mod-diagnosis.md', [
      '# Diagnosis',
      '## 3. 🟢 等价已核销 (EQUIVALENT)',
      '- 无',
      '## 4. 备注',
      '- DEC-OLD-1 still needs review'
    ].join('\n') + '\n');
    const res = runCli(PARITY_SCRIPT, ['adopt'], { cwd: repo.dir });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const ledger = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/ledger.json'), 'utf8'));
    assert.equal(Object.keys(ledger.fingerprints || {}).length, 0, `Unexpected ledger entries: ${JSON.stringify(ledger)}`);
  } finally {
    repo.cleanup();
  }
});

test('P0-8 #5: adopt rejects unregistered ALLOWED_DIFF and keeps module AUDITED', () => {
  const repo = initTempGitRepo({
    'old/api.js': "export function load(axios) { axios.get('/api/items'); }\n",
    'src/api.ts': 'export function load(axios: any) {}\n'
  });
  try {
    writeBaseParity(repo.dir, {
      modules: [{ name: 'api-mod', layer: 1, summary: 'api', oldPaths: ['old/api.js'], newPaths: ['src/api.ts'] }]
    });
    writeFile(repo.dir, '.parity/api-mod-diagnosis.md', [
      '# Diagnosis',
      '- [API-OLD-1] `/api/items` ALLOWED_DIFF 历史遗留'
    ].join('\n') + '\n');

    const res = runCli(PARITY_SCRIPT, ['adopt'], { cwd: repo.dir });
    assert.equal(res.status, 0, res.stderr + res.stdout);

    const ledger = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/ledger.json'), 'utf8'));
    assert.equal(
      Object.keys(ledger.fingerprints || {}).length,
      0,
      'unregistered ALLOWED_DIFF must not become a permanent exemption: ' + JSON.stringify(ledger)
    );
    const state = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/state.json'), 'utf8'));
    assert.equal(state.modules['api-mod'].status, 'AUDITED');
    assert.match(res.stdout + res.stderr, /ALLOWED_DIFF/);
  } finally {
    repo.cleanup();
  }
});

test('P0-8 #6: adopt keeps ALLOWED_DIFF registered in allowed-diffs.md for the same module', () => {
  const repo = initTempGitRepo({
    'old/api.js': "export function load(axios) { axios.get('/api/items'); }\n",
    'src/api.ts': 'export function load(axios: any) {}\n'
  });
  try {
    writeBaseParity(repo.dir, {
      modules: [{ name: 'api-mod', layer: 1, summary: 'api', oldPaths: ['old/api.js'], newPaths: ['src/api.ts'] }]
    });
    writeFile(repo.dir, '.parity/allowed-diffs.md', [
      '| 编号 | 模块 | 老项目行为 | 新项目行为 | 变更原因 |',
      '| --- | --- | --- | --- | --- |',
      '| DIFF-001 | api-mod | old call | removed | approved |'
    ].join('\n') + '\n');
    writeFile(repo.dir, '.parity/api-mod-diagnosis.md', [
      '# Diagnosis',
      '- [API-OLD-1] `/api/items` ALLOWED_DIFF DIFF-001 已登记'
    ].join('\n') + '\n');

    const res = runCli(PARITY_SCRIPT, ['adopt'], { cwd: repo.dir });
    assert.equal(res.status, 0, res.stderr + res.stdout);

    const ledger = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/ledger.json'), 'utf8'));
    const entries = Object.values(ledger.fingerprints || {});
    assert.equal(entries.length, 1, 'registered ALLOWED_DIFF should be adopted: ' + JSON.stringify(ledger));
    assert.equal(entries[0].verdict, 'ALLOWED_DIFF');
    assert.equal(entries[0].module, 'api-mod');
  } finally {
    repo.cleanup();
  }
});

test('P0-10 & P2-2: diffByKey frequency, API url+call dedup, 2-pass .vue URL consts, .mjs scan, React callbacks, and Vuex StoreDispatch', () => {
  const repo = initTempGitRepo({
    'old/freq.js': [
      "export function load(axios) {",
      "  axios.get('/api/items');",
      "  axios.get('/api/items');",
      "  axios.get('/api/items');",
      "}"
    ].join('\n') + '\n',
    'src/freq.ts': [
      "export function load(axios: any) {",
      "  axios.get('/api/items');",
      "}"
    ].join('\n') + '\n',
    'old/dedup.js': "export const run = (axios) => axios.get('/api/orders');\n",
    'src/dedup.ts': "export const run = (request: any) => request({ url: '/api/orders' });\n",
    'old/a-view.vue': [
      '<template><div /></template>',
      '<script>',
      "import { ORDER_URL } from './b-urls';",
      'export default {',
      '  methods: {',
      '    load(axios) {',
      '      axios.get(ORDER_URL);',
      "      this.$store.dispatch('orders/fetch');",
      '    }',
      '  }',
      '};',
      '</script>'
    ].join('\n') + '\n',
    'old/b-urls.ts': "import { API_BASE } from './z-base'; export const ORDER_URL = API_BASE + '/orders';\n",
    'old/z-base.ts': "export const API_BASE = '/api/v1';\n",
    'src/a-view.mjs': "export const load = (fetchFn) => fetchFn('/api/v1/orders');\n",
    'old/cb.jsx': [
      'export class Comp {',
      '  fire() {',
      '    this.props.onSelect({ id: 1, name: "a", price: 2 });',
      '    this.props.onClose();',
      '  }',
      '}'
    ].join('\n') + '\n',
    'src/cb.tsx': [
      'export function Comp(props: any) {',
      '  props.onSelect({ id: 1, name: "a" });',
      '  props.onClose();',
      '  return null;',
      '}'
    ].join('\n') + '\n'
  });
  try {
    writeBaseParity(repo.dir, {
      modules: [
        { name: 'freq', layer: 1, summary: 'freq', oldPaths: ['old/freq.js'], newPaths: ['src/freq.ts'] },
        { name: 'dedup', layer: 1, summary: 'dedup', oldPaths: ['old/dedup.js'], newPaths: ['src/dedup.ts'] },
        { name: 'vue-const', layer: 1, summary: 'vue', oldPaths: ['old/a-view.vue'], newPaths: ['src/a-view.mjs'] },
        { name: 'cb', layer: 1, summary: 'cb', oldPaths: ['old/cb.jsx'], newPaths: ['src/cb.tsx'] }
      ]
    });

    assert.equal(runCli(PARITY_SCRIPT, ['audit', 'freq'], { cwd: repo.dir }).status, 0);
    const freqAudit = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/snapshots/freq-active-audit.json'), 'utf8'));
    const freqOld = freqAudit.items.filter((x) => x.section === 'API-OLD');
    assert.equal(freqOld.length, 2, `Expected 2 leftover API-OLD entries for 3 vs 1, got ${JSON.stringify(freqOld)}`);
    assert.deepEqual(freqOld[0].countDiff, { oldCount: 3, newCount: 1 });

    assert.equal(runCli(PARITY_SCRIPT, ['audit', 'dedup'], { cwd: repo.dir }).status, 0);
    const dedupAudit = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/snapshots/dedup-active-audit.json'), 'utf8'));
    assert.equal(dedupAudit.items.filter((x) => x.section.startsWith('API-')).length, 0, `Expected 0 API suspects after dedup: ${JSON.stringify(dedupAudit.items)}`);

    assert.equal(runCli(PARITY_SCRIPT, ['audit', 'vue-const'], { cwd: repo.dir }).status, 0);
    const vueAudit = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/snapshots/vue-const-active-audit.json'), 'utf8'));
    assert.equal(vueAudit.items.filter((x) => x.section.startsWith('API-')).length, 0, `Expected 2-pass vue URL const match: ${JSON.stringify(vueAudit.items)}`);
    assert.equal(vueAudit.items.filter((x) => x.section === 'EFF-OLD' && x.category === 'StoreDispatch').length, 1);
    assert.equal(vueAudit.items.filter((x) => x.section === 'REDUX').length, 0);

    assert.equal(runCli(PARITY_SCRIPT, ['audit', 'cb'], { cwd: repo.dir }).status, 0);
    const cbAudit = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/snapshots/cb-active-audit.json'), 'utf8'));
    const effOldCb = cbAudit.items.filter((x) => x.section === 'EFF-OLD' && x.category === 'ComponentEvent');
    const effNewCb = cbAudit.items.filter((x) => x.section === 'EFF-NEW' && x.category === 'ComponentEvent');
    assert.equal(effOldCb.length, 1);
    assert.equal(effNewCb.length, 1);
    assert.ok(!cbAudit.items.some((x) => String(x.key || '').includes('onClose')));
  } finally {
    repo.cleanup();
  }
});

test('P1-9 & P2-5: quarantine respects module boundary and renames, restore-patch protects modified untracked files, reopen > 2 sets BLOCKED', () => {
  const repo = initTempGitRepo({
    'old/m.js': 'export const m = 1;\n',
    'src/m.ts': 'export const m = 1;\n',
    'src/old-file.ts': 'export const oldFile = 1;\n',
    'src/other.ts': 'export const other = 1;\n'
  });
  try {
    writeBaseParity(repo.dir, {
      modules: [
        { name: 'mod-m', layer: 1, summary: 'm', oldPaths: ['old/m.js'], newPaths: ['src/m.ts', 'src/old-file.ts', 'src/renamed-file.ts', 'src/new-untracked.ts'] }
      ],
      state: { modules: { 'mod-m': { status: 'FIXING', preFixDirtyFiles: [] } } }
    });
    commitAll(repo.dir, 'chore: init');

    writeFile(repo.dir, 'src/m.ts', 'export const m = 2;\n');
    writeFile(repo.dir, 'src/other.ts', 'export const other = 999;\n');
    writeFile(repo.dir, 'src/new-untracked.ts', 'export const u = 1;\n');
    runGit(repo.dir, ['mv', 'src/old-file.ts', 'src/renamed-file.ts']);

    const qRes = runCli(PARITY_SCRIPT, ['quarantine', 'mod-m', '--reason', 'fail 1'], { cwd: repo.dir });
    assert.equal(qRes.status, 0, qRes.stderr + qRes.stdout);

    // Unrelated file untouched
    assert.equal(fs.readFileSync(path.join(repo.dir, 'src/other.ts'), 'utf8'), 'export const other = 999;\n');
    // Module changes rolled back
    assert.equal(fs.readFileSync(path.join(repo.dir, 'src/m.ts'), 'utf8'), 'export const m = 1;\n');
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/old-file.ts')), true);
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/renamed-file.ts')), false);
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/new-untracked.ts')), false);

    // Restore-patch refuses overwriting conflicting untracked file unless --force
    writeFile(repo.dir, 'src/new-untracked.ts', 'export const u = 999;\n');
    const conflictRes = runCli(PARITY_SCRIPT, ['restore-patch', 'mod-m'], { cwd: repo.dir });
    assert.equal(conflictRes.status, 3, conflictRes.stderr + conflictRes.stdout);
    assert.equal(fs.readFileSync(path.join(repo.dir, 'src/new-untracked.ts'), 'utf8'), 'export const u = 999;\n');

    const forceRes = runCli(PARITY_SCRIPT, ['restore-patch', 'mod-m', '--force'], { cwd: repo.dir });
    assert.equal(forceRes.status, 0, forceRes.stderr + forceRes.stdout);
    assert.equal(fs.readFileSync(path.join(repo.dir, 'src/new-untracked.ts'), 'utf8'), 'export const u = 1;\n');
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/renamed-file.ts')), true);

    // Reopen > 2 sets BLOCKED (permanent: true)
    writeFile(repo.dir, '.parity/mod-m-diagnosis.md', '# diag\n');
    const stPath = path.join(repo.dir, '.parity/state.json');
    const st = JSON.parse(fs.readFileSync(stPath, 'utf8'));
    st.modules['mod-m'] = { status: 'FIXED', reopenAttempts: 2 };
    writeFile(repo.dir, '.parity/state.json', st);

    const reopenRes = runCli(PARITY_SCRIPT, ['reopen', 'mod-m', '--reason', 'still broken'], { cwd: repo.dir });
    assert.equal(reopenRes.status, 0, reopenRes.stderr + reopenRes.stdout);
    const stAfter = JSON.parse(fs.readFileSync(stPath, 'utf8'));
    assert.equal(stAfter.modules['mod-m'].status, 'BLOCKED');
    assert.equal(stAfter.modules['mod-m'].permanentBlocked, true);
  } finally {
    repo.cleanup();
  }
});

test('P0-7, P1-5 & P2-7: preflight scans .vue hotspots, Pinia defineStore, multi-stack vue,openwc, and redacts secrets', () => {
  const repo = initTempGitRepo({
    'src/stores/user.ts': [
      "import { defineStore } from 'pinia';",
      "export const useUserStore = defineStore('user', {",
      '  actions: {',
      '    buildPayload(a: any, b: any) {',
      '      const base = a.count * b.price;',
      '      return { base, total: base + 1 };',
      '    }',
      '  }',
      '});',
      "export const useSetupStore = defineStore('setup', () => {",
      '  function calcSummary(x: number, y: number) {',
      '    const sum = x + y;',
      '    return { sum, doubled: sum * 2 };',
      '  }',
      '  return { calcSummary };',
      '});'
    ].join('\n') + '\n',
    'src/services/order.vue': [
      '<template><div /></template>',
      '<script setup lang="ts">',
      'import { watch } from "vue";',
      'export function formatOrder(a: any, b: any) {',
      '  const total = a.qty * b.price;',
      '  return { total, label: a.name };',
      '}',
      'const headers = { Authorization: "Bearer super-secret-jwt-123", apiKey: "k-abc", password: "pw1", token: "tok1", cookie: "sid=1" };',
      'watch(() => headers, async () => { await fetch("/api/orders", { headers }); });',
      '</script>'
    ].join('\n') + '\n',
    'src/wc/my-el.ts': [
      'export class MyEl extends HTMLElement {',
      '  connectedCallback() {',
      '    window.addEventListener("resize", () => {});',
      '  }',
      '}',
      'customElements.define("my-el", MyEl);'
    ].join('\n') + '\n'
  });
  try {
    writeBaseParity(repo.dir, { modules: [] });
    const res = runCli(PARITY_SCRIPT, ['preflight', '--stack', 'vue,openwc', '--json'], { cwd: repo.dir });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const out = JSON.parse(res.stdout);

    assert.ok(out.findings.some((f) => f.rule === 'VUE_WATCH_ASYNC_NO_CLEANUP'), 'Expected Vue finding');
    assert.ok(out.findings.some((f) => f.rule === 'OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP'), 'Expected OpenWC finding');
    const hotspots = out.findings.filter((f) => f.rule === 'CONTRACT_HOTSPOT_CANDIDATE');
    assert.ok(hotspots.some((f) => f.snippet === 'formatOrder'), `Expected .vue hotspot formatOrder in ${JSON.stringify(hotspots)}`);
    assert.ok(hotspots.some((f) => f.snippet === 'buildPayload'), `Expected Pinia options action buildPayload in ${JSON.stringify(hotspots)}`);
    assert.ok(hotspots.some((f) => f.snippet === 'calcSummary'), `Expected Pinia setup fn calcSummary in ${JSON.stringify(hotspots)}`);

    // Secret redaction in both JSON and markdown report
    const reportText = fs.readFileSync(path.join(repo.dir, '.parity/preflight-report.md'), 'utf8');
    const secretFile = path.join(repo.dir, 'src/services/secret-hook.tsx');
    fs.writeFileSync(
      secretFile,
      [
        'import React, { useEffect } from "react";',
        'export function Sec() {',
        '  useEffect(() => { fetch("/api/s", { headers: { Authorization: "Bearer my-live-token-xyz", apiKey: "secret-key-9", password: "pw9", passwd: "pw8", secret: "shh", token: "tok9", cookie: "sess=9" } }); }, []);',
        '  return null;',
        '}'
      ].join('\n') + '\n',
      'utf8'
    );
    const secRes = runCli(PARITY_SCRIPT, ['preflight', '--stack', 'react,vue,openwc', '--json'], { cwd: repo.dir });
    assert.equal(secRes.status, 0, secRes.stderr + secRes.stdout);
    const secReport = fs.readFileSync(path.join(repo.dir, '.parity/preflight-report.md'), 'utf8');
    for (const raw of ['my-live-token-xyz', 'secret-key-9', 'pw9', 'pw8', 'shh', 'tok9', 'sess=9']) {
      assert.ok(!secRes.stdout.includes(raw), `JSON output leaked secret ${raw}`);
      assert.ok(!secReport.includes(raw), `Report leaked secret ${raw}`);
    }
    assert.ok(secReport.includes('[REDACTED]') || secRes.stdout.includes('[REDACTED]'));
    assert.ok(reportText.includes('formatOrder'));
  } finally {
    repo.cleanup();
  }
});

test('FIX: run-tests --cmd rejects Windows cmd and POSIX metacharacters (&, ^, (, ), %ENV%, !)', () => {
  const repo = initTempGitRepo({
    'old/t.js': 'export const t = 1;\n',
    'src/t.ts': 'export const t = 1;\n',
    'pass-jest.mjs': "console.log('Tests: 1 passed, 1 total');\n"
  });
  try {
    writeBaseParity(repo.dir, {
      modules: [{ name: 'mod-t', layer: 1, summary: 't', oldPaths: ['old/t.js'], newPaths: ['src/t.ts'] }],
      unitTest: { framework: 'jest', runCmd: 'node pass-jest.mjs' }
    });
    commitAll(repo.dir, 'chore: init');

    const dangerous = [
      ['lone &', 'node pass-jest.mjs & echo pwn'],
      ['caret ^', 'node pass-jest.mjs ^echo'],
      ['open paren (', 'node pass-jest.mjs ('],
      ['close paren )', 'node pass-jest.mjs )'],
      ['percent env %ENV%', 'node %COMSPEC%'],
      ['bang !', 'node !PATH!']
    ];
    for (const [label, cmdStr] of dangerous) {
      const res = runCli(PARITY_SCRIPT, ['run-tests', 'mod-t', '--cmd', cmdStr], { cwd: repo.dir });
      assert.equal(
        res.status,
        1,
        `Expected exit 1 rejecting ${label} (${cmdStr}), got status=${res.status}\nstdout=${res.stdout}\nstderr=${res.stderr}`
      );
      assert.match(res.stderr, /shell 元字符/, `Expected shell metachar rejection message for ${label}`);
    }
  } finally {
    repo.cleanup();
  }
});

test('FIX: quarantine in FIXING preserves unrelated tests/other.test.ts while quarantining module files and sibling tests', () => {
  const repo = initTempGitRepo({
    'old/m.js': 'export const m = 1;\n',
    'src/m.ts': 'export const m = 1;\n'
  });
  try {
    writeBaseParity(repo.dir, {
      modules: [{ name: 'mod-m', layer: 1, summary: 'm', oldPaths: ['old/m.js'], newPaths: ['src/m.ts'] }],
      state: { modules: { 'mod-m': { status: 'FIXING', preFixDirtyFiles: [] } } }
    });
    commitAll(repo.dir, 'chore: init');

    writeFile(repo.dir, 'src/m.ts', 'export const m = 2;\n');
    writeFile(repo.dir, 'src/m.test.ts', 'export const siblingTest = true;\n');
    writeFile(repo.dir, 'tests/other.test.ts', 'export const unrelatedTest = true;\n');

    const qRes = runCli(PARITY_SCRIPT, ['quarantine', 'mod-m', '--reason', 'fixing fail'], { cwd: repo.dir });
    assert.equal(qRes.status, 0, qRes.stderr + qRes.stdout);

    assert.equal(
      fs.existsSync(path.join(repo.dir, 'tests/other.test.ts')),
      true,
      'Unrelated tests/other.test.ts must not be deleted by quarantine'
    );
    assert.equal(
      fs.readFileSync(path.join(repo.dir, 'tests/other.test.ts'), 'utf8'),
      'export const unrelatedTest = true;\n'
    );
    assert.equal(
      fs.existsSync(path.join(repo.dir, '.parity/quarantine/mod-m-untracked/tests/other.test.ts')),
      false,
      'Unrelated tests/other.test.ts must not be backed up into module quarantine'
    );
    assert.equal(fs.readFileSync(path.join(repo.dir, 'src/m.ts'), 'utf8'), 'export const m = 1;\n');
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/m.test.ts')), false);
    assert.equal(
      fs.readFileSync(path.join(repo.dir, '.parity/quarantine/mod-m-untracked/src/m.test.ts'), 'utf8'),
      'export const siblingTest = true;\n'
    );
  } finally {
    repo.cleanup();
  }
});
