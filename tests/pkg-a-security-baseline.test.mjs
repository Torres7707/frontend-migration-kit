import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { REPO_ROOT } from './helpers/test-env.mjs';

function stripJsoncComments(input) {
  let out = '';
  let inString = false;
  let escape = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      } else if (ch === '\n' || ch === '\r') {
        out += ch;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }

    out += ch;
  }

  return out;
}

function loadAllowList() {
  const settingsPath = path.join(REPO_ROOT, '.vscode/settings.migration.example.json');
  const raw = fs.readFileSync(settingsPath, 'utf8');
  const parsed = JSON.parse(stripJsoncComments(raw));
  const allowList = parsed['github.copilot.chat.agent.terminal.allowList'];
  return { raw, parsed, allowList };
}

function compileAllowList(allowList) {
  return Object.entries(allowList).map(([pattern, value]) => {
    assert.equal(value, true, `allowList value must be true for ${pattern}`);
    assert.ok(
      pattern.startsWith('/^') && pattern.endsWith('$/'),
      `allowList entry must be a /^...$/ anchored regex, got: ${pattern}`
    );
    return { pattern, re: new RegExp(pattern.slice(1, -1)) };
  });
}

test('.vscode/settings.migration.example.json keeps JSONC guidance and anchored regex allowList entries', () => {
  const { raw, allowList } = loadAllowList();
  assert.match(raw, /\/\/.*\.vscode\/settings\.json/, 'Expected JSONC comment noting copy/rename to .vscode/settings.json');
  assert.ok(allowList && typeof allowList === 'object', 'Expected allowList object');
  const entries = compileAllowList(allowList);
  assert.ok(entries.length >= 6, `Expected hardened allowList entries, got ${entries.length}`);
});

test('allowList regexes allow safe migration, parity, test, and git commands', () => {
  const { allowList } = loadAllowList();
  const compiled = compileAllowList(allowList);
  const isAllowed = (cmd) => compiled.some(({ re }) => re.test(cmd));

  const migrateSubcommands = [
    'probe-exemplar',
    'probe-legacy',
    'plan',
    'bootstrap-done',
    'bootstrap-fail',
    'codemod',
    'wave-next',
    'start-migrate',
    'mark-migrated',
    'block-module',
    'guard-commit',
    'status',
    'report'
  ];

  const paritySubcommands = [
    'init',
    'adopt',
    'verify-map',
    'status',
    'next',
    'audit',
    'diagnose',
    'verify-diagnosis',
    'start-fix',
    'mark-fixed',
    'recheck',
    'mark-verified',
    'reopen',
    'quarantine',
    'restore-patch',
    'retry',
    'unblock-plan',
    'sync-legacy',
    'preflight',
    'e2e-init',
    'e2e-run',
    'dirty-check',
    'run-tests',
    'report'
  ];

  const mustAllow = [
    "node .github/skills/migrate-core/scripts/parity.mjs quarantine mod1 --reason 'err'",
    'node .github/skills/migrate-core/scripts/parity.mjs e2e-run',
    'node .github/skills/migrate-core/scripts/parity.mjs e2e-init',
    'node .github/skills/migrate-core/scripts/parity.mjs dirty-check --json',
    "node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd 'npx vitest run a.test.ts'",
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd "npx vitest run a.test.ts"',
    "node .github/skills/migrate-core/scripts/migrate.mjs block-module mod1 --reason 'blocked'",
    "node .github/skills/migrate-core/scripts/migrate.mjs bootstrap-fail --reason 'err'",
    'node .github/skills/migrate-core/scripts/migrate.mjs guard-commit --json',
    'npx tsc --noEmit',
    'npm run build',
    'npx vitest related --run src/a.ts',
    'npx web-test-runner test/a.test.js',
    'npx wtr test/a.test.js',
    'npx jest --findRelatedTests src/a.ts',
    'git status --short',
    'git diff HEAD -- src/a.ts',
    'git log -n 5 --oneline',
    'git add src/a.ts src/b.test.ts',
    'git add .github/foo.md',
    'git add .gitignore .github/copilot-instructions.md',
    "git commit -m 'fix: align legacy behavior'",
    'git commit -m "fix: clean up button state"',
    "git commit -m 'title' -m 'body'",
    "git commit --message='fix: title' --message \"body\"",
    "node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd='npx vitest run a.test.ts'",
    "git commit -m 'fix: no issue'",
    ...migrateSubcommands.map((cmd) => `node .github/skills/migrate-core/scripts/migrate.mjs ${cmd}`),
    ...paritySubcommands.map((cmd) => `node .github/skills/migrate-core/scripts/parity.mjs ${cmd}`)
  ];

  for (const cmd of mustAllow) {
    assert.equal(isAllowed(cmd), true, `Expected ALLOW for: ${cmd}`);
  }
});

test('allowList regexes reject dangerous git flags, unknown subcommands, and shell metacharacters', () => {
  const { allowList } = loadAllowList();
  const compiled = compileAllowList(allowList);
  const isAllowed = (cmd) => compiled.some(({ re }) => re.test(cmd));

  const mustReject = [
    'git add .',
    'git add ./',
    'git add .//',
    'git add *',
    'git add -A',
    'git add --all',
    'git add -u',
    'git add --update',
    'git add -vA',
    'git add src/a.ts .',
    'git add src/a.ts ./',
    'git add \\.',
    'git add \\*',
    'git add "--all"',
    'git add --pathspec-from-file=list',
    'git add :/',
    "git commit --no-verify -m 'x'",
    'git commit "--no-verify" -m x',
    'git commit --no\\-verify -m x',
    'git commit -c HEAD',
    'git commit --pathspec-from-file=list',
    'git commit -am x',
    'git commit --all -m x',
    'git commit -m\nwhoami',
    "git commit -nm 'x'",
    "git commit -n -m 'x'",
    "git commit -anm 'x'",
    "git commit -m 'x' --no-verify",
    "git commit --amend -m 'x'",
    'git status; rm -rf /',
    'git status\nrm -rf /',
    'node .github/skills/migrate-core/scripts/parity.mjs status && git push',
    'node .github/skills/migrate-core/scripts/parity.mjs unknown-cmd',
    'node .github/skills/migrate-core/scripts/migrate.mjs unknown-cmd',
    'node .github/skills/migrate-core/scripts/migrate.mjs guard-commit && git push',
    'node .github/skills/migrate-core/scripts/migrate.mjs guard-commit; whoami',
    'npx jest --findRelatedTests a.ts | sh',
    'npx jest --passWithNoTests',
    'npx jest --passWithNoTests=true',
    'npx jest "--passWithNoTests"',
    "npx jest '--passWithNoTests'",
    'npx jest --pass-with-no-tests',
    'npx jest --pass\\WithNoTests',
    'npx vitest related --run a.ts --passWithNoTests',
    'npx vitest related --run a.ts --passWithNoTests=true',
    "node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd 'npx jest --passWithNoTests'",
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd "npx jest --passWithNoTests=true"',
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd "npx jest --passWith\'NoTests\'"',
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd "npx vitest run a.test.ts --passWith\'NoTests\'"',
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd \'npx jest --passWith"NoTests"\'',
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd="npx jest --passWith\'NoTests\'"',
    "node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd 'npx jest --passWith''NoTests'",
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd "npx jest --passWith""NoTests"',
    "node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd npx --passWith'NoTests'",
    'npx vitest run a.test.ts $(whoami)',
    'npx web-test-runner `id`',
    'npx tsc --noEmit && git push',
    'npm run build; whoami',
    'node .github/skills/migrate-core/scripts/parity.mjs status > /tmp/out'
  ];

  for (const cmd of mustReject) {
    assert.equal(isAllowed(cmd), false, `Expected REJECT for: ${JSON.stringify(cmd)}`);
  }
});

test('every allowList regex executes in strictly linear time (< 100ms on 20,000-space inputs)', () => {
  const { allowList } = loadAllowList();
  const compiled = compileAllowList(allowList);

  const inputs = [
    'git add' + ' '.repeat(20000) + 'x',
    'git add' + ' '.repeat(20000) + '!',
    'git commit' + ' '.repeat(20000) + '-m x',
    'git commit' + ' '.repeat(20000) + ';',
    'git status' + ' '.repeat(20000) + '--short',
    'git status' + ' '.repeat(20000) + ';',
    'npx jest' + ' '.repeat(20000) + 'a.test.ts',
    'npx jest' + ' '.repeat(20000) + '--passWithNoTests',
    'npx jest' + ' '.repeat(20000) + ';',
    'npx jest ' + 'passWithNoTest'.repeat(1500),
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests' + ' '.repeat(20000) + 'mod1',
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests mod1 --cmd ' + ' '.repeat(20000) + '"npx vitest run a.test.ts"',
    'node .github/skills/migrate-core/scripts/parity.mjs run-tests' + ' '.repeat(20000) + ';',
    'node .github/skills/migrate-core/scripts/migrate.mjs status' + ' '.repeat(20000) + '--json',
    'node .github/skills/migrate-core/scripts/migrate.mjs status' + ' '.repeat(20000) + ';',
    'node .github/skills/migrate-core/scripts/migrate.mjs guard-commit' + ' '.repeat(20000) + '--json',
    'node .github/skills/migrate-core/scripts/migrate.mjs guard-commit' + ' '.repeat(20000) + ';'
  ];

  for (const { pattern, re } of compiled) {
    for (const input of inputs) {
      const t0 = performance.now();
      re.test(input);
      const elapsedMs = performance.now() - t0;
      assert.ok(
        elapsedMs < 100,
        `Regex ${pattern} took ${elapsedMs.toFixed(1)}ms on input length ${input.length} (prefix: ${JSON.stringify(input.slice(0, 40))})`
      );
    }
  }
});

test('.gitignore covers sensitive/runtime paths and keeps .parity/allowed-diffs.example.md tracked', () => {
  const gitignorePath = path.join(REPO_ROOT, '.gitignore');
  const entries = new Set(
    fs
      .readFileSync(gitignorePath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
  );

  const requiredEntries = [
    '.parity/e2e-report.md',
    '.parity/preflight-report.md',
    '.parity/e2e-auth-profile.json',
    '.migrate/*-profile.json',
    '.migrate/migration-blueprint.json',
    '.migrate/state.json',
    '.migrate/history.jsonl',
    '.neutrality-terms.local.json',
    'neutrality-terms.json',
    'neutrality-terms.state.json'
  ];
  const existingEntries = [
    'node_modules/',
    '.DS_Store',
    '.migrate/tmp-*',
    '.migrate/dependency-dag.json',
    '.parity/har/',
    '.parity/golden/',
    '.parity/auth.json',
    '.parity/auth-session.json'
  ];

  for (const entry of [...requiredEntries, ...existingEntries]) {
    assert.ok(entries.has(entry), `Expected .gitignore to contain ${entry}`);
  }

  const trackedExample = execFileSync('git', ['ls-files', '.parity/allowed-diffs.example.md'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  }).trim();
  assert.equal(trackedExample, '.parity/allowed-diffs.example.md');

  const exampleCheck = spawnSync('git', ['check-ignore', '--no-index', '.parity/allowed-diffs.example.md'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  });
  assert.equal(exampleCheck.status, 1, '.parity/allowed-diffs.example.md must not be ignored');

  const ignoredSamples = [
    '.migrate/exemplar-profile.json',
    '.migrate/legacy-profile.json',
    '.migrate/migration-blueprint.json',
    '.migrate/state.json',
    '.migrate/history.jsonl',
    '.parity/e2e-report.md',
    '.parity/preflight-report.md',
    '.parity/e2e-auth-profile.json',
    '.neutrality-terms.local.json',
    'neutrality-terms.json',
    'neutrality-terms.state.json'
  ];
  for (const sample of ignoredSamples) {
    const res = spawnSync('git', ['check-ignore', '--no-index', sample], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.equal(res.status, 0, `Expected ${sample} to be ignored by .gitignore`);
  }
});

test('.github/copilot-instructions.md lists external parity-e2e read-only/secret paths and tightened redlines', () => {
  const instructionsPath = path.join(REPO_ROOT, '.github/copilot-instructions.md');
  const lines = fs.readFileSync(instructionsPath, 'utf8').split(/\r?\n/);

  const line6 = lines[5] || '';
  for (const token of [
    '.parity/golden/**',
    '.parity/har/**',
    '../parity-e2e/.parity/golden/**',
    '../parity-e2e/.parity/har/**',
    '../parity-e2e/.parity/auth*.json'
  ]) {
    assert.ok(line6.includes(token), `Expected line 6 to include ${token}, got: ${line6}`);
  }

  const redline3 = lines.find((line) => line.startsWith('3. ')) || '';
  assert.ok(redline3.includes('recheck'), `Expected redline 3 to mention recheck, got: ${redline3}`);
  assert.ok(
    redline3.includes('同一会话') || redline3.includes('自审'),
    `Expected redline 3 to forbid same-session self-review, got: ${redline3}`
  );

  const redline4 = lines.find((line) => line.startsWith('4. ')) || '';
  assert.ok(redline4.includes('run-tests'), `Expected redline 4 to mention run-tests, got: ${redline4}`);
  assert.ok(redline4.includes('回执'), `Expected redline 4 to mention verified receipt, got: ${redline4}`);
  assert.ok(
    redline4.includes('--passWithNoTests'),
    `Expected redline 4 to forbid --passWithNoTests, got: ${redline4}`
  );
});
