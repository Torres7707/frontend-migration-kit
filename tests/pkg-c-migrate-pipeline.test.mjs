import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, initTempGitRepo, runCli, resolveTypeScriptPath } from './helpers/test-env.mjs';
import { detectStack } from '../.github/skills/migrate-core/scripts/lib/stack-detect.mjs';
import { buildDependencyGraph } from '../.github/skills/migrate-core/scripts/lib/dep-graph.mjs';
import { runModuleCodemod } from '../.github/skills/migrate-core/scripts/lib/codemod.mjs';

const MIGRATE_CLI = '.github/skills/migrate-core/scripts/migrate.mjs';

function runInCwd(moduleRel, exportName, argObj, cwd) {
  const modUrl = pathToFileURL(path.join(REPO_ROOT, moduleRel)).href;
  const tsPath = resolveTypeScriptPath();
  const script = [
    `import { ${exportName} } from ${JSON.stringify(modUrl)};`,
    `try {`,
    `  const res = ${exportName}(JSON.parse(process.env.FMK_ARG || '{}'));`,
    `  console.log(JSON.stringify({ ok: true, res }));`,
    `} catch (err) {`,
    `  console.log(JSON.stringify({ ok: false, message: err.message, code: err.code || null, exitCode: err.exitCode || null }));`,
    `}`
  ].join('\n');
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd,
    env: {
      ...process.env,
      ...(tsPath ? { PARITY_TS_PATH: tsPath } : {}),
      FMK_ARG: JSON.stringify(argObj || {})
    },
    encoding: 'utf8'
  });
  assert.equal(res.status, 0, `Helper script failed: ${res.stderr}\n${res.stdout}`);
  return JSON.parse(res.stdout.trim());
}

function writeFilesAndCommit(dir, files, message = 'chore: update') {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (typeof content === 'string' || Buffer.isBuffer(content)) {
      fs.writeFileSync(abs, content);
    } else {
      fs.writeFileSync(abs, JSON.stringify(content, null, 2) + '\n', 'utf8');
    }
  }
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '--no-verify', '-m', message], { cwd: dir, stdio: 'ignore' });
}

test('stack-detect: React with Emotion css template and customElements.define stays react', () => {
  const repo = initTempGitRepo({
    'package.json': {
      name: 'react-emotion-app',
      dependencies: { react: '^18.2.0', 'react-dom': '^18.2.0', '@emotion/react': '^11.11.0' }
    },
    'src/App.tsx': [
      "import { css } from '@emotion/react';",
      'const box = css`color: red;`;',
      "class XBadge extends HTMLElement {}",
      "customElements.define('x-badge', XBadge);",
      'export function App() { return box; }'
    ].join('\n'),
    'src/Page.tsx': [
      "import { css } from '@emotion/react';",
      'export const style = css`padding: 8px;`;'
    ].join('\n')
  });
  try {
    const stack = detectStack(repo.dir);
    assert.equal(stack.framework, 'react');
    assert.deepEqual(stack.frameworks, ['react']);
    assert.notEqual(stack.styleSystem, 'shadow-dom-lit-css');
  } finally {
    repo.cleanup();
  }
});

test('stack-detect: Vue with one customElements.define wrapper stays vue', () => {
  const repo = initTempGitRepo({
    'package.json': {
      name: 'vue-app',
      dependencies: { vue: '^3.4.0' }
    },
    'src/App.vue': '<template><div>Hello</div></template>\n<script setup>\nexport const ok = true;\n</script>\n',
    'src/wc-wrapper.js': "class MyWrap extends HTMLElement {}\ncustomElements.define('my-wrap', MyWrap);\n"
  });
  try {
    const stack = detectStack(repo.dir);
    assert.equal(stack.framework, 'vue');
    assert.deepEqual(stack.frameworks, ['vue']);
  } finally {
    repo.cleanup();
  }
});

test('stack-detect: React + Lit populates frameworks with both and sets shadow-dom-lit-css', () => {
  const repo = initTempGitRepo({
    'package.json': {
      name: 'hybrid-app',
      dependencies: { react: '^18.2.0', lit: '^3.1.0' }
    },
    'src/widget.ts': [
      "import { LitElement, html, css } from 'lit';",
      "import { customElement } from 'lit/decorators.js';",
      "@customElement('app-widget')",
      'export class AppWidget extends LitElement {',
      '  static styles = css`:host { display: block; }`;',
      '  render() { return html`<span>ok</span>`; }',
      '}'
    ].join('\n')
  });
  try {
    const stack = detectStack(repo.dir);
    assert.equal(stack.framework, 'openwc');
    assert.ok(stack.frameworks.includes('openwc'), `Expected openwc in ${JSON.stringify(stack.frameworks)}`);
    assert.ok(stack.frameworks.includes('react'), `Expected react in ${JSON.stringify(stack.frameworks)}`);
    assert.equal(stack.styleSystem, 'shadow-dom-lit-css');
  } finally {
    repo.cleanup();
  }
});

test('stack-detect: vitest and jest targetedCmdTemplate omit --passWithNoTests', () => {
  const vitestRepo = initTempGitRepo({
    'package.json': { name: 'v', devDependencies: { vitest: '^2.0.0' } },
    'src/a.js': 'export const a = 1;\n'
  });
  const jestRepo = initTempGitRepo({
    'package.json': { name: 'j', devDependencies: { jest: '^29.0.0' } },
    'src/a.js': 'export const a = 1;\n'
  });
  try {
    const vStack = detectStack(vitestRepo.dir);
    assert.equal(vStack.unitTest.framework, 'vitest');
    assert.ok(!vStack.unitTest.targetedCmdTemplate.includes('--passWithNoTests'));

    const jStack = detectStack(jestRepo.dir);
    assert.equal(jStack.unitTest.framework, 'jest');
    assert.ok(!jStack.unitTest.targetedCmdTemplate.includes('--passWithNoTests'));
  } finally {
    vitestRepo.cleanup();
    jestRepo.cleanup();
  }
});

test('dep-graph: elevates wave for cross-wave dep, detects cycles, parses JSONC URLs, ignores commented/string imports', () => {
  const repo = initTempGitRepo({
    'tsconfig.json': [
      '{',
      '  // line comment',
      '  "compilerOptions": {',
      '    "baseUrl": ".",',
      '    "paths": { "@/*": ["src/*"] }, /* block comment */',
      '    "typeRoots": ["https://example.com/types"]',
      '  }',
      '}'
    ].join('\n'),
    'src/utils/helper.js': [
      "import { sessionState } from '@/stores/session';",
      "// import { ghost1 } from './ghost1';",
      "/* const g = require('./ghost2'); */",
      'const str = "import \'./ghost3\'";',
      'export const useSession = () => sessionState + str;'
    ].join('\n'),
    'src/utils/ghost1.js': 'export const ghost1 = 1;\n',
    'src/utils/ghost2.js': 'export const ghost2 = 2;\n',
    'src/utils/ghost3.js': 'export const ghost3 = 3;\n',
    'src/stores/session.js': 'export const sessionState = 1;\n',
    'src/stores/a.js': "import { b } from './b';\nexport const a = () => b;\n",
    'src/stores/b.js': "import { a } from './a';\nexport const b = () => a;\n"
  });
  try {
    const dagAst = buildDependencyGraph(repo.dir, 'src');
    assert.deepEqual(dagAst.fileGraph['src/utils/helper.js'], ['src/stores/session.js']);
    assert.equal(dagAst.moduleGraph['utils-helper'].wave, 2);
    assert.equal(dagAst.moduleGraph['utils-helper'].effectiveWave, 2);
    assert.equal(dagAst.moduleGraph['utils-helper'].codemodEligible, false);
    const names = dagAst.waveOrder.map((m) => m.name);
    assert.ok(
      names.indexOf('stores-session') < names.indexOf('utils-helper'),
      `Expected stores-session before utils-helper in ${JSON.stringify(names)}`
    );

    assert.ok(
      dagAst.cycles.some((c) => JSON.stringify(c) === JSON.stringify(['stores-a', 'stores-b'])),
      `Expected cycle [stores-a, stores-b] in ${JSON.stringify(dagAst.cycles)}`
    );
    assert.equal(dagAst.moduleGraph['stores-a'].inCycle, true);
    assert.deepEqual(dagAst.moduleGraph['stores-a'].cycleGroup, ['stores-a', 'stores-b']);
    assert.equal(dagAst.moduleGraph['stores-b'].inCycle, true);
    assert.deepEqual(dagAst.moduleGraph['stores-b'].cycleGroup, ['stores-a', 'stores-b']);

    // Fallback regex mode without TS AST
    const dagNoTs = buildDependencyGraph(repo.dir, 'src', { ts: null });
    assert.deepEqual(dagNoTs.fileGraph['src/utils/helper.js'], ['src/stores/session.js']);
  } finally {
    repo.cleanup();
  }
});

test('codemod: enforces eligibility, path counts, duplicates, src boundary, and symlink escape', () => {
  const outsideDir = fs.mkdtempSync(path.join(path.dirname(REPO_ROOT), '.fmk-outside-'));
  const repo = initTempGitRepo({
    'legacy/src/a.js': 'export const a = 1;\n',
    'legacy/src/b.js': 'export const b = 2;\n'
  });
  try {
    fs.mkdirSync(path.join(repo.dir, 'src'), { recursive: true });
    fs.symlinkSync(outsideDir, path.join(repo.dir, 'src/link-out'));

    assert.throws(
      () => runModuleCodemod({ codemodEligible: false, wave: 0, oldPaths: ['legacy/src/a.js'], newPaths: ['src/a.js'] }, { cwd: repo.dir }),
      (err) => err.code === 'CODEMOD_INELIGIBLE'
    );
    assert.throws(
      () => runModuleCodemod({ codemodEligible: true, wave: 1, oldPaths: ['legacy/src/a.js'], newPaths: ['src/a.js'] }, { cwd: repo.dir }),
      (err) => err.code === 'CODEMOD_INELIGIBLE'
    );
    assert.throws(
      () => runModuleCodemod(
        { codemodEligible: true, wave: 0, oldPaths: ['legacy/src/a.js', 'legacy/src/b.js'], newPaths: ['src/only-one.js'] },
        { cwd: repo.dir }
      ),
      (err) => err.code === 'PATH_COUNT_MISMATCH'
    );
    assert.throws(
      () => runModuleCodemod(
        { codemodEligible: true, wave: 0, oldPaths: ['legacy/src/a.js', 'legacy/src/b.js'], newPaths: ['src/dup.js', 'src/dup.js'] },
        { cwd: repo.dir }
      ),
      (err) => err.code === 'DUPLICATE_TARGET_PATH'
    );
    assert.throws(
      () => runModuleCodemod(
        { codemodEligible: true, wave: 0, oldPaths: ['legacy/src/a.js'], newPaths: ['../../escape.js'] },
        { cwd: repo.dir }
      ),
      (err) => err.code === 'PATH_OUTSIDE_SRC'
    );
    assert.throws(
      () => runModuleCodemod(
        { codemodEligible: true, wave: 0, oldPaths: ['legacy/src/a.js'], newPaths: ['src/link-out/escaped.js'] },
        { cwd: repo.dir }
      ),
      (err) => err.code === 'PATH_OUTSIDE_SRC'
    );

    assert.equal(fs.existsSync(path.join(repo.dir, 'src/only-one.js')), false);
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/dup.js')), false);
    assert.equal(fs.existsSync(path.join(outsideDir, 'escaped.js')), false);
  } finally {
    repo.cleanup();
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('codemod: AST transforms safe CJS, preserves literals, defers unsafe patterns and TS-less CJS', () => {
  const repo = initTempGitRepo({
    'legacy/src/safe-named.js': [
      "const path = require('node:path');",
      "const { foo, bar: baz } = require('./other');",
      'exports.label = "require(\'x\') and module.exports = 1";',
      'module.exports.fn = (n) => path.join(foo, baz, String(n));'
    ].join('\n'),
    'legacy/src/safe-default.js': 'module.exports = { ok: true };\n',
    'legacy/src/unsafe-reserved.js': 'exports.default = 42;\n',
    'legacy/src/unsafe-mixed.js': 'module.exports = 1;\nexports.foo = 2;\n',
    'legacy/src/unsafe-nested.js': "if (Math.random() > 0.5) { const a = require('./a'); console.log(a); }\n",
    'legacy/src/unsafe-dynamic.js': 'const mod = require(name);\nexport default mod;\n',
    'legacy/src/pure-esm.js': 'export const pure = 123;\n'
  });
  try {
    const res = runModuleCodemod(
      {
        codemodEligible: true,
        wave: 0,
        oldPaths: [
          'legacy/src/safe-named.js',
          'legacy/src/safe-default.js',
          'legacy/src/unsafe-reserved.js',
          'legacy/src/unsafe-mixed.js',
          'legacy/src/unsafe-nested.js',
          'legacy/src/unsafe-dynamic.js'
        ],
        newPaths: [
          'src/safe-named.js',
          'src/safe-default.js',
          'src/unsafe-reserved.js',
          'src/unsafe-mixed.js',
          'src/unsafe-nested.js',
          'src/unsafe-dynamic.js'
        ]
      },
      { cwd: repo.dir, legacyRoot: 'legacy/src' }
    );

    assert.equal(res.migratedFiles.length, 2);
    const namedOut = fs.readFileSync(path.join(repo.dir, 'src/safe-named.js'), 'utf8');
    assert.match(namedOut, /import path from 'node:path';/);
    assert.match(namedOut, /import \{ foo, bar as baz \} from '\.\/other';/);
    assert.match(namedOut, /export const label = "require\('x'\) and module\.exports = 1";/);
    assert.match(namedOut, /export const fn = /);

    const defOut = fs.readFileSync(path.join(repo.dir, 'src/safe-default.js'), 'utf8');
    assert.match(defOut, /export default \{ ok: true \};/);

    const reasons = new Map(res.requiresAiFiles.map((f) => [f.oldPath, f.reason]));
    assert.equal(reasons.get('legacy/src/unsafe-reserved.js'), 'unsafe_cjs_pattern');
    assert.equal(reasons.get('legacy/src/unsafe-mixed.js'), 'unsafe_cjs_pattern');
    assert.equal(reasons.get('legacy/src/unsafe-nested.js'), 'unsafe_cjs_pattern');
    assert.equal(reasons.get('legacy/src/unsafe-dynamic.js'), 'unsafe_cjs_pattern');
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/unsafe-reserved.js')), false);
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/unsafe-mixed.js')), false);

    // Without TypeScript: pure ESM allowed, CJS deferred
    const noTsRes = runModuleCodemod(
      {
        codemodEligible: true,
        wave: 0,
        oldPaths: ['legacy/src/pure-esm.js', 'legacy/src/safe-default.js'],
        newPaths: ['src/pure-esm.js', 'src/safe-default-nots.js']
      },
      { cwd: repo.dir, legacyRoot: 'legacy/src', ts: null }
    );
    assert.deepEqual(noTsRes.migratedFiles.map((f) => f.to), ['src/pure-esm.js']);
    assert.deepEqual(noTsRes.requiresAiFiles, [
      { oldPath: 'legacy/src/safe-default.js', reason: 'ts_unavailable_for_safe_codemod' }
    ]);
  } finally {
    repo.cleanup();
  }
});

test('exemplar-prober & legacy-prober: separate tags, contracts, legacyHead, moduleSignals, and exitCode errors', () => {
  const repo = initTempGitRepo({
    'exemplar/package.json': {
      name: 'exemplar-app',
      dependencies: {
        lit: '^3.1.0',
        '@reduxjs/toolkit': '^2.2.0',
        '@vaadin/router': '^1.7.0'
      },
      devDependencies: {
        '@web/test-runner': '^0.18.0',
        typescript: '^5.8.0'
      }
    },
    'exemplar/src/components/user-card.ts': [
      "import { LitElement, html } from 'lit';",
      "import { customElement, property } from 'lit/decorators.js';",
      "@customElement('app-user-card')",
      'export class AppUserCard extends LitElement {',
      '  @property({ type: String }) userId = "";',
      '  emitSelect() {',
      "    this.dispatchEvent(new CustomEvent('user-selected', { bubbles: true, composed: true }));",
      '  }',
      '  render() {',
      '    return html`<ext-icon></ext-icon><slot></slot><slot name="actions"></slot>`;',
      '  }',
      '}'
    ].join('\n'),
    'legacy/package.json': {
      name: 'legacy-app',
      dependencies: {
        react: '^16.14.0',
        redux: '^4.0.0',
        'react-router-dom': '^5.2.0'
      },
      devDependencies: {
        enzyme: '^3.11.0'
      }
    },
    'legacy/src/components/UserCard.jsx': [
      "import React from 'react';",
      "export function UserCard({ userId, onSelect }) { return <button onClick={onSelect}>{userId}</button>; }"
    ].join('\n'),
    'legacy/src/pages/Home.jsx': [
      "import React from 'react';",
      "import { UserCard } from '../components/UserCard';",
      "const route = { path: '/home', beforeEnter: () => true };",
      "export async function load() { return fetch('/api/users'); }",
      "export const Home = (store) => { store.dispatch({ type: 'LOAD' }); return <UserCard userId=\"1\" />; };"
    ].join('\n')
  });
  try {
    const missingEx = runInCwd(
      '.github/skills/migrate-core/scripts/lib/exemplar-prober.mjs',
      'probeExemplar',
      { primaryDir: 'does-not-exist' },
      repo.dir
    );
    assert.equal(missingEx.ok, false);
    assert.equal(missingEx.exitCode, 1);

    const missingLeg = runInCwd(
      '.github/skills/migrate-core/scripts/lib/legacy-prober.mjs',
      'probeLegacy',
      { legacyDir: 'does-not-exist' },
      repo.dir
    );
    assert.equal(missingLeg.ok, false);
    assert.equal(missingLeg.exitCode, 1);

    const exRes = runCli(MIGRATE_CLI, ['probe-exemplar', '--dir', 'exemplar', '--json'], { cwd: repo.dir });
    assert.equal(exRes.status, 0, exRes.stderr);
    const exemplar = JSON.parse(exRes.stdout);
    assert.deepEqual(exemplar.definedElementTags, ['app-user-card']);
    assert.ok(exemplar.usedCustomTags.includes('ext-icon'));
    assert.ok(!exemplar.definedElementTags.includes('ext-icon'));
    assert.ok(exemplar.componentContracts['app-user-card'].props.includes('userId'));
    assert.ok(exemplar.componentContracts['app-user-card'].events.includes('user-selected'));
    assert.ok(exemplar.componentContracts['app-user-card'].slots.includes('default'));
    assert.ok(exemplar.componentContracts['app-user-card'].slots.includes('actions'));

    const expectedHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo.dir, encoding: 'utf8' }).trim();
    const legRes = runCli(MIGRATE_CLI, ['probe-legacy', '--dir', 'legacy', '--json'], { cwd: repo.dir });
    assert.equal(legRes.status, 0, legRes.stderr);
    const legacy = JSON.parse(legRes.stdout);
    assert.equal(legacy.legacyHead, expectedHead);
    const homeSignals = legacy.moduleSignals['pages-home'];
    assert.ok(homeSignals, `Expected moduleSignals.pages-home in ${JSON.stringify(Object.keys(legacy.moduleSignals || {}))}`);
    assert.ok(homeSignals.apiHints.includes('/api/users'));
    assert.ok(homeSignals.routeHints.includes('/home'));
    assert.ok(homeSignals.routeGuards.length >= 1);
    assert.ok(homeSignals.stateActions.length >= 1);
  } finally {
    repo.cleanup();
  }
});

test('blueprint: pathConflicts, real npm package mapping, strict reuse matching, signals, orphanedModules, and missing profile error', () => {
  const repo = initTempGitRepo({
    'exemplar/package.json': {
      name: 'exemplar-app',
      dependencies: {
        lit: '^3.1.0',
        '@reduxjs/toolkit': '^2.2.0',
        '@vaadin/router': '^1.7.0'
      },
      devDependencies: {
        '@web/test-runner': '^0.18.0'
      }
    },
    'exemplar/src/components/user-card.ts': [
      "import { LitElement, html } from 'lit';",
      "import { customElement, property } from 'lit/decorators.js';",
      "@customElement('app-user-card')",
      'export class AppUserCard extends LitElement {',
      '  @property() name = "";',
      '  render() { return html`<ext-button></ext-button><app-superuser-badge></app-superuser-badge>`; }',
      '}'
    ].join('\n'),
    'exemplar/src/components/superuser-badge.ts': [
      "import { LitElement, html } from 'lit';",
      "import { customElement } from 'lit/decorators.js';",
      "@customElement('app-superuser-badge')",
      'export class AppSuperuserBadge extends LitElement { render() { return html`<span></span>`; } }'
    ].join('\n'),
    'legacy/package.json': {
      name: 'legacy-app',
      dependencies: {
        react: '^16.14.0',
        redux: '^4.0.0',
        'react-router-dom': '^5.2.0'
      },
      devDependencies: {
        enzyme: '^3.11.0'
      }
    },
    'legacy/src/components/Foo.jsx': 'export function Foo() { return null; }\n',
    'legacy/src/components/Foo.tsx': 'export function Foo() { return null; }\n',
    'legacy/src/components/UserCard.jsx': 'export function UserCard({ name }) { return name; }\n',
    'legacy/src/components/Button.jsx': 'export function Button() { return null; }\n',
    'legacy/src/components/User.jsx': 'export function User() { return null; }\n',
    'legacy/src/pages/A.jsx': "import { UserCard } from '../components/UserCard';\nimport { Button } from '../components/Button';\nimport { User } from '../components/User';\nexport const A = () => [UserCard, Button, User];\n",
    'legacy/src/pages/B.jsx': "import { UserCard } from '../components/UserCard';\nimport { Button } from '../components/Button';\nimport { User } from '../components/User';\nexport const B = () => [UserCard, Button, User];\n",
    'legacy/src/pages/OldOnly.jsx': 'export const OldOnly = () => null;\n'
  });
  try {
    const missingRes = runInCwd(
      '.github/skills/migrate-core/scripts/lib/blueprint.mjs',
      'generateBlueprint',
      {},
      repo.dir
    );
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.exitCode, 1);

    assert.equal(runCli(MIGRATE_CLI, ['probe-exemplar', '--dir', 'exemplar'], { cwd: repo.dir }).status, 0);
    assert.equal(runCli(MIGRATE_CLI, ['probe-legacy', '--dir', 'legacy'], { cwd: repo.dir }).status, 0);

    const planRes = runCli(MIGRATE_CLI, ['plan', '--mode', 'strict-parity', '--strategy', 'parallel-branch', '--json'], { cwd: repo.dir });
    assert.equal(planRes.status, 0, planRes.stderr);
    const bp = JSON.parse(planRes.stdout);

    // Path conflict detection (Foo.jsx + Foo.tsx -> src/components/Foo.ts)
    assert.ok(
      bp.pathConflicts.some((c) => c.code === 'PATH_CONFLICT' && c.targetPath === 'src/components/Foo.ts' && c.sources.length === 2),
      `Expected PATH_CONFLICT for src/components/Foo.ts in ${JSON.stringify(bp.pathConflicts)}`
    );
    const bpMd = fs.readFileSync(path.join(repo.dir, '.migrate/migration-blueprint.md'), 'utf8');
    assert.match(bpMd, /PATH_CONFLICT/);

    // Real npm package mapping
    const depTargets = new Map(bp.dependencyMap.map((d) => [d.legacy, d.target]));
    assert.equal(depTargets.get('redux'), '@reduxjs/toolkit');
    assert.equal(depTargets.get('enzyme'), '@web/test-runner');
    assert.equal(depTargets.get('react-router-dom'), '@vaadin/router');

    // Strict component reuse matching
    const reuseByName = new Map(bp.componentReuseMap.map((c) => [c.legacyComponent, c]));
    assert.equal(reuseByName.get('UserCard').suggestedTargetTag, 'app-user-card');
    assert.equal(reuseByName.get('UserCard').decision, 'REUSE_CANDIDATE');
    assert.equal(reuseByName.get('UserCard').contractVerified, false);
    assert.equal(reuseByName.get('UserCard').source, 'defined');
    assert.equal(reuseByName.get('UserCard').contractComparison.status, 'needs_verification');

    // External-only used tag & substring collision rejected
    assert.equal(reuseByName.get('Button').suggestedTargetTag, null);
    assert.equal(reuseByName.get('Button').source, 'none');
    assert.equal(reuseByName.get('User').suggestedTargetTag, null);
    assert.equal(reuseByName.get('User').source, 'none');

    // Re-plan preserves previously verified contractVerified: true entry & orphanedModules
    reuseByName.get('UserCard').contractVerified = true;
    fs.writeFileSync(path.join(repo.dir, '.migrate/migration-blueprint.json'), JSON.stringify(bp, null, 2) + '\n');
    const stPath = path.join(repo.dir, '.migrate/state.json');
    const st = JSON.parse(fs.readFileSync(stPath, 'utf8'));
    st.modules['pages-oldonly'] = { status: 'MIGRATED', wave: 4, layer: 1 };
    fs.writeFileSync(stPath, JSON.stringify(st, null, 2) + '\n');

    fs.rmSync(path.join(repo.dir, 'legacy/src/pages/OldOnly.jsx'));
    assert.equal(runCli(MIGRATE_CLI, ['probe-legacy', '--dir', 'legacy'], { cwd: repo.dir }).status, 0);
    const replanRes = runCli(MIGRATE_CLI, ['plan', '--json'], { cwd: repo.dir });
    assert.equal(replanRes.status, 0, replanRes.stderr);
    const bp2 = JSON.parse(replanRes.stdout);
    const uc2 = bp2.componentReuseMap.find((c) => c.legacyComponent === 'UserCard');
    assert.equal(uc2.decision, 'REUSE_EXEMPLAR_COMPONENT');
    assert.equal(uc2.contractVerified, true);

    const st2 = JSON.parse(fs.readFileSync(stPath, 'utf8'));
    assert.equal(st2.orphanedModules['pages-oldonly']?.status, 'MIGRATED');
    assert.ok(bp2.waves.every((w) => 'signals' in w));
    assert.ok(bp2.executionGuidance);
  } finally {
    repo.cleanup();
  }
});

test('migrate.mjs CLI: strict flags, bootstrap-fail breaker, block-module, RETRY_LATER skip, dependency enforcement, and safe syncParityBridge', () => {
  const repo = initTempGitRepo({
    'exemplar/package.json': {
      name: 'exemplar-app',
      dependencies: { lit: '^3.1.0' },
      scripts: { build: 'vite build' }
    },
    'exemplar/src/components/a.ts': "import { LitElement, html } from 'lit';\nexport class A extends LitElement { render() { return html``; } }\n",
    'legacy/package.json': { name: 'legacy-app', dependencies: { react: '^18.0.0' } },
    'legacy/src/utils/base.js': 'export const base = 1;\n',
    'legacy/src/stores/app.js': "import { base } from '../utils/base';\nexport const appVal = base + 1;\n",
    'legacy/src/pages/home.jsx': "import { appVal } from '../stores/app';\nexport const Home = () => appVal;\n"
  });
  try {
    // Unknown flag exits 1
    const badFlag = runCli(MIGRATE_CLI, ['status', '--unknown-flag'], { cwd: repo.dir });
    assert.equal(badFlag.status, 1);

    assert.equal(runCli(MIGRATE_CLI, ['probe-exemplar', '--dir', 'exemplar'], { cwd: repo.dir }).status, 0);
    assert.equal(runCli(MIGRATE_CLI, ['probe-legacy', '--dir', 'legacy'], { cwd: repo.dir }).status, 0);
    assert.equal(runCli(MIGRATE_CLI, ['plan', '--mode', 'strict-parity', '--strategy', 'parallel-branch'], { cwd: repo.dir }).status, 0);

    // bootstrap-fail circuit breaker
    assert.equal(runCli(MIGRATE_CLI, ['bootstrap-fail', '--reason', 'tsc fail 1'], { cwd: repo.dir }).status, 0);
    let st = JSON.parse(fs.readFileSync(path.join(repo.dir, '.migrate/state.json'), 'utf8'));
    assert.equal(st.bootstrapFailCount, 1);
    assert.notEqual(st.bootstrapStatus, 'BLOCKED');

    assert.equal(runCli(MIGRATE_CLI, ['bootstrap-fail', '--reason', 'tsc fail 2'], { cwd: repo.dir }).status, 0);
    st = JSON.parse(fs.readFileSync(path.join(repo.dir, '.migrate/state.json'), 'utf8'));
    assert.equal(st.bootstrapFailCount, 2);
    assert.equal(st.bootstrapStatus, 'BLOCKED');

    const blockedNext = runCli(MIGRATE_CLI, ['wave-next', '--json'], { cwd: repo.dir });
    assert.equal(blockedNext.status, 0);
    assert.equal(JSON.parse(blockedNext.stdout).action, 'BOOTSTRAP_BLOCKED');

    // Pre-populate user parity config to verify fill-missing-only preservation
    writeFilesAndCommit(repo.dir, {
      '.parity/config.json': {
        newRoot: 'custom-src',
        buildCmd: 'custom-build-cmd'
      }
    });

    // bootstrap-done creates .parity/project-rules.json with adapted: false, preserves user config, sets lastLegacyHead, creates .gitignore, avoids phantom newPaths
    assert.equal(runCli(MIGRATE_CLI, ['bootstrap-done'], { cwd: repo.dir }).status, 0);
    const pCfg = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/config.json'), 'utf8'));
    assert.equal(pCfg.newRoot, 'custom-src');
    assert.equal(pCfg.buildCmd, 'custom-build-cmd');
    const legacyProfile = JSON.parse(fs.readFileSync(path.join(repo.dir, '.migrate/legacy-profile.json'), 'utf8'));
    assert.equal(pCfg.lastLegacyHead, legacyProfile.legacyHead);

    const rules = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/project-rules.json'), 'utf8'));
    assert.equal(rules.adapted, false);
    assert.ok(Array.isArray(rules.authRoutePatterns) && rules.authRoutePatterns.length > 0);
    assert.equal(fs.existsSync(path.join(repo.dir, '.parity/.gitignore')), true);
    assert.equal(fs.existsSync(path.join(repo.dir, '.migrate/.gitignore')), true);

    const pMods = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/modules.json'), 'utf8'));
    assert.equal(pMods.modules.length, 0, `Should not insert phantom modules: ${JSON.stringify(pMods.modules)}`);

    // RUN_MIGRATE_MODULE payload includes signals, exemplarExtraSnippets, mode, strategy
    const wn1 = JSON.parse(runCli(MIGRATE_CLI, ['wave-next', '--json'], { cwd: repo.dir }).stdout);
    assert.equal(wn1.action, 'RUN_MIGRATE_MODULE');
    assert.equal(wn1.module.name, 'utils-base');
    assert.ok('signals' in wn1);
    assert.ok(Array.isArray(wn1.exemplarExtraSnippets));
    assert.equal(wn1.mode, 'strict-parity');
    assert.equal(wn1.strategy, 'parallel-branch');

    // start-migrate blocks when dependsOn not VERIFIED
    const startBlocked = runCli(MIGRATE_CLI, ['start-migrate', 'stores-app'], { cwd: repo.dir });
    assert.equal(startBlocked.status, 2);
    assert.match(startBlocked.stderr + startBlocked.stdout, /DEPENDENCY_BLOCKED/);

    // block-module skips utils-base; dependent stores-app & pages-home become DEPENDENCY_BLOCKED
    assert.equal(runCli(MIGRATE_CLI, ['block-module', 'utils-base', '--reason', 'upstream api'], { cwd: repo.dir }).status, 0);
    st = JSON.parse(fs.readFileSync(path.join(repo.dir, '.migrate/state.json'), 'utf8'));
    assert.equal(st.modules['utils-base'].status, 'BLOCKED');
    assert.equal(st.modules['utils-base'].blockReason, 'upstream api');
    assert.ok(st.modules['utils-base'].blockedAt);

    const wnBlocked = JSON.parse(runCli(MIGRATE_CLI, ['wave-next', '--json'], { cwd: repo.dir }).stdout);
    assert.equal(wnBlocked.action, 'DEPENDENCY_BLOCKED');
    assert.ok(wnBlocked.blockedModules.some((m) => m.name === 'stores-app' && m.unmetDeps.includes('utils-base')));

    // RETRY_LATER in parity state is skipped by wave-next
    st.modules['utils-base'].status = 'PENDING';
    fs.writeFileSync(path.join(repo.dir, '.migrate/state.json'), JSON.stringify(st, null, 2) + '\n');
    writeFilesAndCommit(repo.dir, {
      '.parity/state.json': {
        modules: {
          'utils-base': { status: 'RETRY_LATER' }
        }
      }
    });
    const wnSkipRetry = JSON.parse(runCli(MIGRATE_CLI, ['wave-next', '--json'], { cwd: repo.dir }).stdout);
    assert.equal(wnSkipRetry.action, 'DEPENDENCY_BLOCKED');
    assert.ok(!wnSkipRetry.blockedModules.some((m) => m.name === 'utils-base'));

    // When utils-base is VERIFIED, mark-migrated syncs real existing file only (not phantom)
    writeFilesAndCommit(repo.dir, {
      '.parity/state.json': {
        modules: {
          'utils-base': { status: 'VERIFIED' }
        }
      },
      'src/stores/app.ts': 'export const appVal = 2;\n'
    });
    assert.equal(runCli(MIGRATE_CLI, ['start-migrate', 'stores-app'], { cwd: repo.dir }).status, 0);
    assert.equal(runCli(MIGRATE_CLI, ['mark-migrated', 'stores-app', '--new-paths', 'src/stores/app.ts,src/stores/phantom.ts'], { cwd: repo.dir }).status, 0);
    const pMods2 = JSON.parse(fs.readFileSync(path.join(repo.dir, '.parity/modules.json'), 'utf8'));
    const storeMod = pMods2.modules.find((m) => m.name === 'stores-app');
    assert.ok(storeMod);
    assert.deepEqual(storeMod.newPaths, ['src/stores/app.ts']);
  } finally {
    repo.cleanup();
  }
});

test('blueprint: executionGuidance uses resolvedStrategy when --strategy auto resolves to parallel-branch', () => {
  const repo = initTempGitRepo({
    'exemplar/package.json': { name: 'exemplar-app', dependencies: { lit: '^3.1.0' } },
    'exemplar/src/components/a.ts': "import { LitElement, html } from 'lit';\nexport class A extends LitElement { render() { return html``; } }\n",
    'legacy/package.json': { name: 'legacy-app', dependencies: { react: '^18.0.0' } },
    'legacy/src/utils/base.js': 'export const base = 1;\n'
  });
  try {
    assert.equal(runCli(MIGRATE_CLI, ['probe-exemplar', '--dir', 'exemplar'], { cwd: repo.dir }).status, 0);
    assert.equal(runCli(MIGRATE_CLI, ['probe-legacy', '--dir', 'legacy'], { cwd: repo.dir }).status, 0);
    const planRes = runCli(MIGRATE_CLI, ['plan', '--mode', 'strict-parity', '--strategy', 'auto', '--json'], { cwd: repo.dir });
    assert.equal(planRes.status, 0, planRes.stderr);
    const bp = JSON.parse(planRes.stdout);
    assert.equal(bp.strategy, 'parallel-branch');
    assert.equal(bp.executionGuidance.strategy, 'parallel-branch');
    assert.ok(!bp.executionGuidance.strategyRule.includes('in-place'), `Unexpected in-place rule: ${bp.executionGuidance.strategyRule}`);

    const bpMd = fs.readFileSync(path.join(repo.dir, '.migrate/migration-blueprint.md'), 'utf8');
    assert.match(bpMd, /独立新分支\/目录并行构建/);
    assert.ok(!bpMd.includes('就地渐进式重构（in-place）'), 'Markdown should not contain in-place guidance when resolvedStrategy is parallel-branch');
  } finally {
    repo.cleanup();
  }
});

test('codemod: defers __dirname, __filename, and require.resolve outside literals to requiresAiFiles', () => {
  const repo = initTempGitRepo({
    'legacy/src/use-dirname.js': "const path = require('node:path');\nexports.dir = path.join(__dirname, 'sub');\n",
    'legacy/src/use-filename.js': 'exports.file = __filename;\n',
    'legacy/src/use-resolve.js': "exports.resolved = require.resolve('./a');\n",
    'legacy/src/safe-literal.js': "exports.doc = \"__dirname __filename require.resolve('x')\";\n"
  });
  try {
    const res = runModuleCodemod(
      {
        codemodEligible: true,
        wave: 0,
        oldPaths: [
          'legacy/src/use-dirname.js',
          'legacy/src/use-filename.js',
          'legacy/src/use-resolve.js',
          'legacy/src/safe-literal.js'
        ],
        newPaths: [
          'src/use-dirname.js',
          'src/use-filename.js',
          'src/use-resolve.js',
          'src/safe-literal.js'
        ]
      },
      { cwd: repo.dir, legacyRoot: 'legacy/src' }
    );
    const reasons = new Map(res.requiresAiFiles.map((f) => [f.oldPath, f.reason]));
    assert.equal(reasons.get('legacy/src/use-dirname.js'), 'unsafe_cjs_pattern');
    assert.equal(reasons.get('legacy/src/use-filename.js'), 'unsafe_cjs_pattern');
    assert.equal(reasons.get('legacy/src/use-resolve.js'), 'unsafe_cjs_pattern');
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/use-dirname.js')), false);
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/use-filename.js')), false);
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/use-resolve.js')), false);
    assert.deepEqual(res.migratedFiles.map((f) => f.to), ['src/safe-literal.js']);
    const litOut = fs.readFileSync(path.join(repo.dir, 'src/safe-literal.js'), 'utf8');
    assert.match(litOut, /export const doc = "__dirname __filename require\.resolve\('x'\)";/);

    // Without TS: conservative fallback also defers __dirname / __filename / require.resolve
    const noTsRes = runModuleCodemod(
      {
        codemodEligible: true,
        wave: 0,
        oldPaths: ['legacy/src/use-dirname.js', 'legacy/src/use-filename.js', 'legacy/src/use-resolve.js'],
        newPaths: ['src/nots-dirname.js', 'src/nots-filename.js', 'src/nots-resolve.js']
      },
      { cwd: repo.dir, legacyRoot: 'legacy/src', ts: null }
    );
    assert.equal(noTsRes.migratedFiles.length, 0);
    assert.equal(noTsRes.requiresAiFiles.length, 3);
    assert.ok(noTsRes.requiresAiFiles.every((f) => f.reason === 'ts_unavailable_for_safe_codemod'));
  } finally {
    repo.cleanup();
  }
});

test('dep-graph & codemod: treat lit-element, lit-html, react-dom, next, and nuxt imports as non-pure framework code', () => {
  const repo = initTempGitRepo({
    'src/utils/u-lit-el.js': "import { LitElement } from 'lit-element';\nexport const x = LitElement;\n",
    'src/utils/u-lit-html.js': "import { render } from 'lit-html';\nexport const x = render;\n",
    'src/utils/u-react-dom.js': "import { createRoot } from 'react-dom/client';\nexport const x = createRoot;\n",
    'src/utils/u-next.js': "import { useRouter } from 'next/router';\nexport const x = useRouter;\n",
    'src/utils/u-nuxt.js': "import { useNuxtApp } from 'nuxt/app';\nexport const x = useNuxtApp;\n"
  });
  try {
    const dag = buildDependencyGraph(repo.dir, 'src');
    for (const modName of ['utils-u-lit-el', 'utils-u-lit-html', 'utils-u-react-dom', 'utils-u-next', 'utils-u-nuxt']) {
      assert.equal(
        dag.moduleGraph[modName]?.codemodEligible,
        false,
        `Expected ${modName} codemodEligible === false`
      );
    }

    const oldPaths = [
      'src/utils/u-lit-el.js',
      'src/utils/u-lit-html.js',
      'src/utils/u-react-dom.js',
      'src/utils/u-next.js',
      'src/utils/u-nuxt.js'
    ];
    const newPaths = [
      'out/u-lit-el.js',
      'out/u-lit-html.js',
      'out/u-react-dom.js',
      'out/u-next.js',
      'out/u-nuxt.js'
    ];
    const res = runModuleCodemod(
      { codemodEligible: true, wave: 0, oldPaths, newPaths },
      { cwd: repo.dir, targetSrcRoot: 'out' }
    );
    assert.equal(res.migratedFiles.length, 0);
    assert.equal(res.requiresAiFiles.length, 5);
    assert.ok(res.requiresAiFiles.every((f) => f.reason === 'ui_or_framework_syntax'));
    for (const p of newPaths) {
      assert.equal(fs.existsSync(path.join(repo.dir, p)), false);
    }
  } finally {
    repo.cleanup();
  }
});
