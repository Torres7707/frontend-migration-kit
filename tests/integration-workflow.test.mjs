import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { REPO_ROOT, resolveTypeScriptPath, runCli } from './helpers/test-env.mjs';

const MIGRATE_CLI = '.github/skills/migrate-core/scripts/migrate.mjs';
const PARITY_CLI = '.github/skills/migrate-core/scripts/parity.mjs';

function writeFiles(root, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(root, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    if (typeof content === 'string' || Buffer.isBuffer(content)) {
      fs.writeFileSync(absPath, content);
    } else {
      fs.writeFileSync(absPath, JSON.stringify(content, null, 2) + '\n', 'utf8');
    }
  }
}

function runGit(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function commitAll(dir, message) {
  runGit(dir, ['add', '-A']);
  runGit(dir, ['commit', '-q', '--no-verify', '-m', message]);
  return runGit(dir, ['rev-parse', 'HEAD']).trim();
}

function initGitRepo(dir, files, message = 'chore: init fixture repo') {
  fs.mkdirSync(dir, { recursive: true });
  runGit(dir, ['init', '-q']);
  runGit(dir, ['config', 'user.name', 'Test User']);
  runGit(dir, ['config', 'user.email', 'test@example.com']);
  runGit(dir, ['config', 'commit.gpgsign', 'false']);
  writeFiles(dir, files);
  return commitAll(dir, message);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function runCliCleanTestEnv(scriptRel, args, cwd) {
  const tsPath = resolveTypeScriptPath();
  const env = { ...process.env, ...(tsPath ? { PARITY_TS_PATH: tsPath } : {}) };
  delete env.NODE_TEST_CONTEXT;
  const res = spawnSync(process.execPath, [path.join(REPO_ROOT, scriptRel), ...args], {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

test('dual-source integration workflow: probe -> plan -> bootstrap -> codemod -> verify -> unblock -> preflight -> e2e-init', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-e2e-workflow-'));
  const exemplarDir = path.join(tmpRoot, 'exemplar');
  const legacyDir = path.join(tmpRoot, 'legacy-ref');
  const workspaceDir = path.join(tmpRoot, 'new-workspace');
  const e2eDir = path.join(tmpRoot, 'parity-e2e');

  try {
    // Seed Open-WC exemplar sibling directory
    writeFiles(exemplarDir, {
      'package.json': {
        name: 'exemplar-openwc-app',
        dependencies: {
          lit: '^3.1.0',
          '@reduxjs/toolkit': '^2.2.0',
          '@vaadin/router': '^1.7.0',
          dayjs: '^1.11.0'
        },
        devDependencies: {
          '@web/test-runner': '^0.18.0',
          vite: '^5.4.0',
          typescript: '^5.8.0'
        },
        scripts: {
          build: 'vite build',
          test: 'web-test-runner'
        }
      },
      'src/components/order-badge.ts': [
        "import { LitElement, html, css } from 'lit';",
        "import { customElement, property } from 'lit/decorators.js';",
        '',
        "@customElement('app-order-badge')",
        'export class AppOrderBadge extends LitElement {',
        '  static styles = css`:host { display: inline-flex; }`;',
        "  @property({ type: String }) status = 'open';",
        '',
        '  private onBadgeClick() {',
        "    this.dispatchEvent(new CustomEvent('badge-click', {",
        '      detail: { status: this.status },',
        '      bubbles: true,',
        '      composed: true',
        '    }));',
        '  }',
        '',
        '  render() {',
        '    return html`<ext-icon></ext-icon><button @click=${this.onBadgeClick}><slot></slot></button>`;',
        '  }',
        '}'
      ].join('\n') + '\n'
    });

    // Seed legacy Vue git repo sibling directory
    const legacyHead = initGitRepo(
      legacyDir,
      {
        'package.json': {
          name: 'legacy-vue-app',
          dependencies: {
            vue: '^2.7.16',
            vuex: '^3.6.2',
            'vue-router': '^3.6.5',
            moment: '^2.30.1'
          },
          devDependencies: {
            webpack: '^5.90.0',
            '@vue/test-utils': '^1.3.6'
          }
        },
        'src/utils/calc.js': [
          'function calcTotal(price, qty) {',
          '  if (qty <= 0) {',
          '    return 0;',
          '  }',
          '  return price * qty;',
          '}',
          'exports.calcTotal = calcTotal;',
          "exports.formatPrice = (amount) => '$' + Number(amount).toFixed(2);"
        ].join('\n') + '\n',
        'src/api/orders.js': [
          "import { calcTotal } from '../utils/calc';",
          '',
          'export async function fetchOrderSummary(price, qty, includeTax) {',
          '  const total = calcTotal(price, qty);',
          "  const token = localStorage.getItem('auth_token');",
          '  if (includeTax && total > 0) {',
          "    return fetch('/api/orders/summary', {",
          '      headers: { Authorization: `Bearer ${token}` }',
          '    });',
          '  }',
          '  return { total };',
          '}'
        ].join('\n') + '\n',
        'src/components/OrderBadge.vue': [
          '<template><span class="badge"><slot /></span></template>',
          '<script>',
          "import { calcTotal } from '../utils/calc';",
          'export default {',
          "  name: 'OrderBadge',",
          "  props: ['status'],",
          '  methods: {',
          '    handleClick() {',
          '      calcTotal(1, 1);',
          "      this.$emit('badge-click', this.status);",
          '    }',
          '  }',
          '};',
          '</script>'
        ].join('\n') + '\n',
        'src/pages/List.vue': [
          '<template><OrderBadge status="open" /></template>',
          '<script>',
          "import OrderBadge from '../components/OrderBadge.vue';",
          "import { fetchOrderSummary } from '../api/orders';",
          'export default {',
          '  components: { OrderBadge },',
          '  created() { fetchOrderSummary(10, 2, true); }',
          '};',
          '</script>'
        ].join('\n') + '\n',
        'src/pages/Detail.vue': [
          '<template><OrderBadge status="closed" /></template>',
          '<script>',
          "import OrderBadge from '../components/OrderBadge.vue';",
          'export default { components: { OrderBadge } };',
          '</script>'
        ].join('\n') + '\n'
      },
      'chore: init legacy vue repo'
    );

    // Seed isolated target workspace git repo
    initGitRepo(
      workspaceDir,
      {
        '.gitkeep': ''
      },
      'chore: init new workspace'
    );

    // 1. probe-exemplar
    const probeExRes = runCli(MIGRATE_CLI, ['probe-exemplar', '--dir', '../exemplar', '--json'], { cwd: workspaceDir });
    assert.equal(probeExRes.status, 0, probeExRes.stderr + probeExRes.stdout);
    const exemplar = JSON.parse(probeExRes.stdout);
    assert.equal(exemplar.stack.framework, 'openwc');
    assert.equal(exemplar.stack.unitTest.framework, 'web-test-runner');
    assert.ok(exemplar.definedElementTags.includes('app-order-badge'));
    assert.ok(!exemplar.definedElementTags.includes('ext-icon'));
    assert.ok(exemplar.usedCustomTags.includes('ext-icon'));
    assert.ok(exemplar.componentContracts['app-order-badge'].props.includes('status'));
    assert.ok(exemplar.componentContracts['app-order-badge'].events.includes('badge-click'));
    assert.ok(exemplar.componentContracts['app-order-badge'].slots.includes('default'));

    // 2. probe-legacy
    const probeLegRes = runCli(MIGRATE_CLI, ['probe-legacy', '--dir', '../legacy-ref', '--json'], { cwd: workspaceDir });
    assert.equal(probeLegRes.status, 0, probeLegRes.stderr + probeLegRes.stdout);
    const legacy = JSON.parse(probeLegRes.stdout);
    assert.equal(legacy.legacyHead, legacyHead);
    assert.equal(legacy.stack.framework, 'vue');
    assert.equal(legacy.authSignals.needsAuth, true);
    assert.ok(legacy.authSignals.localStorageKeys.includes('auth_token'));
    assert.ok(legacy.moduleSignals['api-orders']?.apiHints.includes('/api/orders/summary'));
    assert.ok(legacy.moduleSignals['comp-orderbadge']?.componentContracts.props.includes('status'));

    // 3. plan --mode strict-parity --strategy auto
    const planRes = runCli(MIGRATE_CLI, ['plan', '--mode', 'strict-parity', '--strategy', 'auto', '--json'], { cwd: workspaceDir });
    assert.equal(planRes.status, 0, planRes.stderr + planRes.stdout);
    const bp = JSON.parse(planRes.stdout);
    assert.equal(bp.strategy, 'parallel-branch');
    assert.equal(bp.executionGuidance.strategy, 'parallel-branch');

    const badgeReuse = bp.componentReuseMap.find((c) => c.legacyComponent === 'OrderBadge');
    assert.ok(badgeReuse, `Expected OrderBadge in componentReuseMap: ${JSON.stringify(bp.componentReuseMap)}`);
    assert.equal(badgeReuse.suggestedTargetTag, 'app-order-badge');
    assert.equal(badgeReuse.decision, 'REUSE_CANDIDATE');
    assert.equal(badgeReuse.contractVerified, false);
    assert.equal(badgeReuse.source, 'defined');

    const depTargets = new Map(bp.dependencyMap.map((d) => [d.legacy, d.target]));
    assert.equal(depTargets.get('vuex'), '@reduxjs/toolkit');
    assert.equal(depTargets.get('vue-router'), '@vaadin/router');
    assert.equal(depTargets.get('moment'), 'dayjs');
    assert.equal(depTargets.get('@vue/test-utils'), '@web/test-runner');
    assert.equal(depTargets.get('webpack'), 'vite');

    const calcWave = bp.waves.find((w) => w.name === 'utils-calc');
    const ordersWave = bp.waves.find((w) => w.name === 'api-orders');
    assert.ok(calcWave, 'Expected utils-calc wave');
    assert.equal(calcWave.wave, 0);
    assert.equal(calcWave.codemodEligible, true);
    assert.ok(ordersWave, 'Expected api-orders wave');
    assert.equal(ordersWave.wave, 1);
    assert.ok(ordersWave.dependsOn.includes('utils-calc'));

    // 4. Commit minimal bootstrap shell & bootstrap-done
    writeFiles(workspaceDir, {
      'package.json': { name: 'new-openwc-app', private: true, type: 'module' },
      'src/index.ts': 'export const booted = true;\n'
    });
    commitAll(workspaceDir, 'chore: bootstrap shell');

    const bootRes = runCli(MIGRATE_CLI, ['bootstrap-done'], { cwd: workspaceDir });
    assert.equal(bootRes.status, 0, bootRes.stderr + bootRes.stdout);

    const parityConfig = readJson(path.join(workspaceDir, '.parity/config.json'));
    assert.equal(parityConfig.lastLegacyHead, legacyHead);
    assert.equal(parityConfig.unitTest.framework, 'web-test-runner');

    const projectRules = readJson(path.join(workspaceDir, '.parity/project-rules.json'));
    assert.equal(projectRules.adapted, false);
    assert.ok(Array.isArray(projectRules.authRoutePatterns) && projectRules.authRoutePatterns.length > 0);
    assert.equal(fs.existsSync(path.join(workspaceDir, '.parity/.gitignore')), true);
    assert.equal(fs.existsSync(path.join(workspaceDir, '.migrate/.gitignore')), true);

    // 5. Wave 0 migration: wave-next (before codemod creates untracked files) -> start-migrate -> codemod -> test -> mark-migrated
    const wn0Res = runCli(MIGRATE_CLI, ['wave-next', '--json'], { cwd: workspaceDir });
    assert.equal(wn0Res.status, 0, wn0Res.stderr + wn0Res.stdout);
    const wn0 = JSON.parse(wn0Res.stdout);
    assert.equal(wn0.action, 'RUN_MIGRATE_MODULE');
    assert.equal(wn0.module.name, 'utils-calc');

    assert.equal(runCli(MIGRATE_CLI, ['start-migrate', 'utils-calc'], { cwd: workspaceDir }).status, 0);

    // Dependent Wave 1 module must be blocked before Wave 0 is VERIFIED
    const startBlockedBefore = runCli(MIGRATE_CLI, ['start-migrate', 'api-orders'], { cwd: workspaceDir });
    assert.equal(startBlockedBefore.status, 2);
    assert.match(startBlockedBefore.stderr + startBlockedBefore.stdout, /DEPENDENCY_BLOCKED/);

    const codemodRes = runCli(MIGRATE_CLI, ['codemod', 'utils-calc'], { cwd: workspaceDir });
    assert.equal(codemodRes.status, 0, codemodRes.stderr + codemodRes.stdout);

    const calcOutPath = path.join(workspaceDir, 'src/utils/calc.js');
    assert.equal(fs.existsSync(calcOutPath), true);
    const calcOut = fs.readFileSync(calcOutPath, 'utf8');
    assert.ok(calcOut.includes('export { calcTotal };'), `Expected export { calcTotal }; in:\n${calcOut}`);
    assert.ok(calcOut.includes('export const formatPrice ='), `Expected export const formatPrice = in:\n${calcOut}`);
    assert.ok(!calcOut.includes('exports.'), `Did not expect exports. in:\n${calcOut}`);
    assert.ok(!calcOut.includes('require('), `Did not expect require( in:\n${calcOut}`);

    writeFiles(workspaceDir, {
      'tests/calc.test.mjs': [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { calcTotal, formatPrice } from '../src/utils/calc.js';",
        '',
        "test('calcTotal handles positive and non-positive quantities', () => {",
        '  assert.equal(calcTotal(15, 2), 30);',
        '  assert.equal(calcTotal(15, 0), 0);',
        '});',
        '',
        "test('formatPrice formats currency to two decimal places', () => {",
        "  assert.equal(formatPrice(12.5), '$12.50');",
        '});'
      ].join('\n') + '\n'
    });
    const wave0Head = commitAll(workspaceDir, 'feat(wave0): migrate utils-calc');

    const markCalcRes = runCli(MIGRATE_CLI, ['mark-migrated', 'utils-calc'], { cwd: workspaceDir });
    assert.equal(markCalcRes.status, 0, markCalcRes.stderr + markCalcRes.stdout);

    // 6. dirty-check (exempts .migrate/ & .parity/), audit -> FIXED, recheck, run-tests, mark-verified
    const dirtyRes = runCli(PARITY_CLI, ['dirty-check', '--json'], { cwd: workspaceDir });
    assert.equal(dirtyRes.status, 0, dirtyRes.stderr + dirtyRes.stdout);
    assert.deepEqual(JSON.parse(dirtyRes.stdout), { clean: true, dirtyFiles: [] });

    const auditCalcRes = runCli(PARITY_CLI, ['audit', 'utils-calc'], { cwd: workspaceDir });
    assert.equal(auditCalcRes.status, 0, auditCalcRes.stderr + auditCalcRes.stdout);
    let parityState = readJson(path.join(workspaceDir, '.parity/state.json'));
    assert.equal(parityState.modules['utils-calc'].status, 'FIXED');
    assert.equal(parityState.modules['utils-calc'].zeroSuspectAudit, true);

    // Zero-suspect audit still requires recheck before mark-verified, and api-orders stays DEPENDENCY_BLOCKED
    assert.equal(runCli(PARITY_CLI, ['mark-verified', 'utils-calc'], { cwd: workspaceDir }).status, 2);
    const startBlockedFixed = runCli(MIGRATE_CLI, ['start-migrate', 'api-orders'], { cwd: workspaceDir });
    assert.equal(startBlockedFixed.status, 2);
    assert.match(startBlockedFixed.stderr + startBlockedFixed.stdout, /DEPENDENCY_BLOCKED/);

    const recheckCalcRes = runCli(PARITY_CLI, ['recheck', 'utils-calc'], { cwd: workspaceDir });
    assert.equal(recheckCalcRes.status, 0, recheckCalcRes.stderr + recheckCalcRes.stdout);

    // Fresh test receipt required before mark-verified
    assert.equal(runCli(PARITY_CLI, ['mark-verified', 'utils-calc'], { cwd: workspaceDir }).status, 2);

    const runTestsRes = runCliCleanTestEnv(
      PARITY_CLI,
      ['run-tests', 'utils-calc', '--cmd', 'node --test tests/calc.test.mjs'],
      workspaceDir
    );
    assert.equal(runTestsRes.status, 0, runTestsRes.stderr + runTestsRes.stdout);
    const receipt = readJson(path.join(workspaceDir, '.parity/snapshots/utils-calc-test-receipt.json'));
    assert.equal(receipt.exitCode, 0);
    assert.ok(receipt.passedCount > 0, `Expected passedCount > 0, got ${receipt.passedCount}`);
    assert.equal(receipt.head, wave0Head);

    const mvCalcRes = runCli(PARITY_CLI, ['mark-verified', 'utils-calc'], { cwd: workspaceDir });
    assert.equal(mvCalcRes.status, 0, mvCalcRes.stderr + mvCalcRes.stdout);
    parityState = readJson(path.join(workspaceDir, '.parity/state.json'));
    assert.equal(parityState.modules['utils-calc'].status, 'VERIFIED');

    // 7. Dependent Wave 1 module transitions to runnable in wave-next & uses allowed-diffs.md DIFF-001 flow
    const wn1Res = runCli(MIGRATE_CLI, ['wave-next', '--json'], { cwd: workspaceDir });
    assert.equal(wn1Res.status, 0, wn1Res.stderr + wn1Res.stdout);
    const wn1 = JSON.parse(wn1Res.stdout);
    assert.equal(wn1.action, 'RUN_MIGRATE_MODULE');
    assert.equal(wn1.module.name, 'api-orders');

    assert.equal(runCli(MIGRATE_CLI, ['start-migrate', 'api-orders'], { cwd: workspaceDir }).status, 0);
    writeFiles(workspaceDir, {
      'src/api/orders.js': [
        "import { calcTotal } from '../utils/calc';",
        '',
        'export async function fetchOrderSummary(price, qty) {',
        '  const total = calcTotal(price, qty);',
        "  const token = localStorage.getItem('auth_token');",
        "  return fetch('/api/orders/summary', {",
        '    headers: { Authorization: `Bearer ${token}` }',
        '  }).then(() => ({ total }));',
        '}'
      ].join('\n') + '\n'
    });
    commitAll(workspaceDir, 'feat(wave1): migrate api-orders');

    assert.equal(runCli(MIGRATE_CLI, ['mark-migrated', 'api-orders'], { cwd: workspaceDir }).status, 0);

    writeFiles(workspaceDir, {
      '.parity/allowed-diffs.md': [
        '| 编号 | 模块 | 老项目行为 | 新项目行为 | 变更原因 |',
        '| --- | --- | --- | --- | --- |',
        '| DIFF-001 | api-orders | includeTax conditional skip | always request summary | approved product simplification |'
      ].join('\n') + '\n'
    });

    const auditOrdersRes = runCli(PARITY_CLI, ['audit', 'api-orders'], { cwd: workspaceDir });
    assert.equal(auditOrdersRes.status, 0, auditOrdersRes.stderr + auditOrdersRes.stdout);
    const ordersAudit = readJson(path.join(workspaceDir, '.parity/snapshots/api-orders-active-audit.json'));
    assert.ok(ordersAudit.items.length >= 1, `Expected >=1 audit suspect for api-orders, got ${ordersAudit.items.length}`);

    const diagEntries = ordersAudit.items.map((item) => ({
      id: item.id,
      fp: item.fp,
      verdict: 'ALLOWED_DIFF',
      diffId: 'DIFF-001',
      evidence: 'src/api/orders.js:3 DIFF-001'
    }));
    const diagFile = path.join(workspaceDir, '.parity/tmp-api-orders-diag.json');
    fs.writeFileSync(diagFile, JSON.stringify(diagEntries, null, 2) + '\n', 'utf8');

    const diagRes = runCli(PARITY_CLI, ['diagnose', 'api-orders', '--input', '.parity/tmp-api-orders-diag.json'], { cwd: workspaceDir });
    assert.equal(diagRes.status, 0, diagRes.stderr + diagRes.stdout);

    const vdRes = runCli(PARITY_CLI, ['verify-diagnosis', 'api-orders'], { cwd: workspaceDir });
    assert.equal(vdRes.status, 0, vdRes.stderr + vdRes.stdout);
    parityState = readJson(path.join(workspaceDir, '.parity/state.json'));
    assert.equal(parityState.modules['api-orders'].status, 'FIXED');

    const recheckOrdersRes = runCli(PARITY_CLI, ['recheck', 'api-orders'], { cwd: workspaceDir });
    assert.equal(recheckOrdersRes.status, 0, recheckOrdersRes.stderr + recheckOrdersRes.stdout);

    // 8. Multi-stack preflight scan with secret redaction
    writeFiles(workspaceDir, {
      'src/preflight-samples/react-banner.tsx': [
        "import React, { useEffect } from 'react';",
        'export function ReactBanner() {',
        "  useEffect(() => { fetch('/api/s', { headers: { Authorization: 'Bearer tok-secret-999', apiKey: 'key-secret-888' } }); }, []);",
        '  return null;',
        '}'
      ].join('\n') + '\n',
      'src/preflight-samples/order-panel.vue': [
        '<template><div /></template>',
        '<script setup lang="ts">',
        "import { ref, watch } from 'vue';",
        'const id = ref(1);',
        "watch(() => id.value, async () => { await fetch('/api/orders'); });",
        '</script>'
      ].join('\n') + '\n',
      'src/preflight-samples/sample-el.ts': [
        'export class SampleEl extends HTMLElement {',
        '  connectedCallback() {',
        "    window.addEventListener('resize', () => {});",
        '  }',
        '}',
        "customElements.define('sample-el', SampleEl);"
      ].join('\n') + '\n'
    });

    const preflightRes = runCli(PARITY_CLI, ['preflight', '--stack', 'react,vue,openwc', '--json'], { cwd: workspaceDir });
    assert.equal(preflightRes.status, 0, preflightRes.stderr + preflightRes.stdout);
    const preflightOut = JSON.parse(preflightRes.stdout);
    assert.ok(
      preflightOut.findings.some((f) => String(f.file || '').includes('react-banner.tsx') && f.rule === 'EFFECT_ASYNC_STALE_CLOSURE_OR_NO_CLEANUP'),
      `Expected React finding on react-banner.tsx in ${JSON.stringify(preflightOut.findings)}`
    );
    assert.ok(preflightOut.findings.some((f) => f.rule === 'VUE_WATCH_ASYNC_NO_CLEANUP'));
    assert.ok(preflightOut.findings.some((f) => f.rule === 'OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP'));

    const preflightReportPath = path.join(workspaceDir, '.parity/preflight-report.md');
    assert.equal(fs.existsSync(preflightReportPath), true);
    const preflightReport = fs.readFileSync(preflightReportPath, 'utf8');
    for (const rawSecret of ['tok-secret-999', 'key-secret-888']) {
      assert.ok(!preflightRes.stdout.includes(rawSecret), `preflight JSON leaked ${rawSecret}`);
      assert.ok(!preflightReport.includes(rawSecret), `preflight-report.md leaked ${rawSecret}`);
    }
    assert.ok(preflightReport.includes('[REDACTED]'), 'Expected [REDACTED] in preflight-report.md');

    // 9. Cross-platform e2e-init in sibling ../parity-e2e directory
    const e2eInitRes = runCli(PARITY_CLI, ['e2e-init', '--dir', '../parity-e2e'], { cwd: workspaceDir });
    assert.equal(e2eInitRes.status, 0, e2eInitRes.stderr + e2eInitRes.stdout);

    const runE2ePath = path.join(e2eDir, 'run-e2e.mjs');
    assert.equal(fs.existsSync(runE2ePath), true);
    const syntaxCheck = spawnSync(process.execPath, ['--check', runE2ePath], { encoding: 'utf8' });
    assert.equal(syntaxCheck.status, 0, syntaxCheck.stderr);

    const e2ePkg = readJson(path.join(e2eDir, 'package.json'));
    assert.equal(e2ePkg.$parityE2e, true);
    assert.equal(e2ePkg.version, '1.1.0');
    for (const key of ['install', 'auth', 'codegen', 'record', 'verify', 'verify:headed']) {
      assert.equal(e2ePkg.scripts[key], `node run-e2e.mjs ${key}`);
      assert.ok(!e2ePkg.scripts[key].includes("'"));
      assert.ok(!/[A-Z_]+=\S/.test(e2ePkg.scripts[key]));
    }

    const e2eGitignoreLines = fs
      .readFileSync(path.join(e2eDir, '.gitignore'), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const entry of [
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
      assert.ok(e2eGitignoreLines.includes(entry), `Missing ${entry} in ../parity-e2e/.gitignore`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('version consistency across package.json, CHANGELOG.md, and parity.mjs e2e-init template', () => {
  const pkg = readJson(path.join(REPO_ROOT, 'package.json'));
  assert.equal(pkg.version, '1.1.0');

  const changelog = fs.readFileSync(path.join(REPO_ROOT, 'CHANGELOG.md'), 'utf8');
  const v110Idx = changelog.indexOf('## [v1.1.0] - 2026-12-25');
  const v100Idx = changelog.indexOf('## [v1.0.0]');
  assert.ok(v110Idx !== -1, 'CHANGELOG.md must include ## [v1.1.0] - 2026-12-25');
  assert.ok(v100Idx !== -1, 'CHANGELOG.md must include ## [v1.0.0]');
  assert.ok(v110Idx < v100Idx, 'v1.1.0 section must appear above v1.0.0');

  const paritySrc = fs.readFileSync(path.join(REPO_ROOT, PARITY_CLI), 'utf8');
  const templateMatch = paritySrc.match(/name:\s*'parity-e2e-runner'[\s\S]{0,200}?version:\s*'([^']+)'/);
  assert.ok(templateMatch, 'Could not locate parity-e2e-runner version in parity.mjs');
  assert.equal(templateMatch[1], pkg.version);
});
