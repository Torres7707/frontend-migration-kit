import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { initTempGitRepo, runCli } from './helpers/test-env.mjs';
import { buildNeutralityRules, loadExtraNeutralityTerms } from './helpers/neutrality.mjs';
import {
  TERMS_FILE_BASENAMES,
  collectInternalNameCandidates,
  findNeutralityTermsLeaks,
  forEachFileLine,
  formatNeutralityHomeForDisplay,
  formatTermsPathForDisplay,
  isInsideOrEqual,
  isTermsFilePath,
  normalizeRelPath,
  resolveRealPath
} from '../.github/skills/migrate-core/scripts/lib/neutrality-terms.mjs';

// 本地「内部名称清单」：探测时自动生成在仓库之外，且从机制上保证不会被提交。
// 所有夹具名称均为明显虚构（fictitiouscorp），不指向任何真实组织。

const MIGRATE = '.github/skills/migrate-core/scripts/migrate.mjs';
const PARITY = '.github/skills/migrate-core/scripts/parity.mjs';
const LINT = 'scripts/lint-repo.mjs';
const TERMS_FILE = 'neutrality-terms.json';
const STATE_FILE = 'neutrality-terms.state.json';
const LOCAL_TERMS_FILE = '.neutrality-terms.local.json';

function makeHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-neutrality-home-'));
}

function probeEnv(home) {
  return { FMK_NEUTRALITY_HOME: home, FMK_NEUTRALITY_TERMS: '' };
}

function readTerms(home) {
  const p = path.join(home, TERMS_FILE);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function legacyFixture() {
  return {
    'legacy-app/package.json': {
      name: '@fictitiouscorp/legacy-portal',
      version: '1.0.0',
      author: 'Jane Doe <jane.doe@fictitiouscorp.test>',
      repository: {
        type: 'git',
        url: 'git+https://git.fictitiouscorp-internal.test/fictitiouscorp/legacy-portal.git'
      },
      homepage: 'https://portal.fictitiouscorp-internal.test/app',
      scripts: { build: 'vite build', test: 'vitest run' },
      dependencies: {
        '@fictitiouscorp/ui-kit': '1.2.3',
        react: '18.2.0',
        'react-dom': '18.2.0'
      },
      devDependencies: { '@types/node': '20.0.0', vitest: '1.0.0' }
    },
    'legacy-app/.npmrc': [
      'registry=https://npm.fictitiouscorp-internal.test/',
      '//npm.fictitiouscorp-internal.test/:_authToken=LEAK_ME_NOT_TOKEN_VALUE',
      ''
    ].join('\n'),
    'legacy-app/.env.local': 'VITE_SECRET=LEAK_ME_NOT_ENV_VALUE\n',
    'legacy-app/src/index.js':
      "export const api = 'https://api.fictitiouscorp-internal.test/v1/orders';\n",
    'legacy-app/src/base-element.js':
      "import { LitElement } from 'lit';\nexport class FictitiousBaseElement extends LitElement {}\n",
    'legacy-app/src/button.js':
      "import { FictitiousBaseElement } from './base-element.js';\nexport class FictitiousButton extends FictitiousBaseElement {}\ncustomElements.define('fictitiouscorp-button', FictitiousButton);\n"
  };
}

function withLegacyRepo(extraFiles = {}, setup) {
  const repo = initTempGitRepo({ ...legacyFixture(), ...extraFiles });
  const home = makeHome();
  try {
    if (setup) setup(repo.dir);
    return { repo, home };
  } catch (err) {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
    throw err;
  }
}

function snapshotDir(root) {
  const out = new Map();
  const walk = (dir) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else out.set(path.relative(root, full), fs.readFileSync(full, 'utf8'));
    }
  };
  walk(root);
  return out;
}

function collectFilesRecursive(root) {
  const out = [];
  if (!fs.existsSync(root)) return out;
  const walk = (dir) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(root);
  return out;
}

function gitIn(dir, args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

test('首次探测在仓库之外生成本地内部名称清单', () => {
  const { repo, home } = withLegacyRepo({}, (dir) => {
    gitIn(dir, ['remote', 'add', 'origin', 'https://git.fictitiouscorp-internal.test/fictitiouscorp/legacy-portal.git']);
  });
  try {
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app', '--json'], {
      cwd: repo.dir,
      env: probeEnv(home)
    });
    assert.equal(res.status, 0, `probe-legacy failed: ${res.stderr}\n${res.stdout}`);

    const terms = readTerms(home);
    assert.ok(Array.isArray(terms), '清单必须是 JSON 字符串数组');
    assert.ok(terms.every((t) => typeof t === 'string'), '清单条目必须是字符串');

    const lower = terms.map((t) => t.toLowerCase());
    // package.json name / 依赖 scope
    assert.ok(lower.some((t) => t.includes('fictitiouscorp')), `缺少包名/scope 候选: ${JSON.stringify(terms)}`);
    // git remote / repository / homepage 主机
    assert.ok(
      lower.includes('git.fictitiouscorp-internal.test'),
      `缺少 git remote 主机候选: ${JSON.stringify(terms)}`
    );
    // .npmrc registry 主机（只取 registry 行）
    assert.ok(
      lower.includes('npm.fictitiouscorp-internal.test'),
      `缺少 registry 主机候选: ${JSON.stringify(terms)}`
    );
    // 源码里的非公共主机名
    assert.ok(
      lower.includes('api.fictitiouscorp-internal.test'),
      `缺少源码主机名候选: ${JSON.stringify(terms)}`
    );
    // 自定义元素标签前缀与内部标签
    assert.ok(lower.some((t) => t.startsWith('fictitiouscorp-')), `缺少标签前缀候选: ${JSON.stringify(terms)}`);
    // 自定义基类名
    assert.ok(lower.includes('fictitiousbaseelement'), `缺少自定义基类候选: ${JSON.stringify(terms)}`);

    // 绝不写入密钥 / token / .env 值 / 个人姓名邮箱
    const blob = JSON.stringify(terms);
    assert.ok(!blob.includes('LEAK_ME_NOT'), '清单不得包含 token 或 .env 值');
    assert.ok(!blob.includes('jane.doe'), '清单不得包含作者邮箱');
    assert.ok(!blob.includes('Jane Doe'), '清单不得包含作者姓名');
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('再次探测只做并集：保留手动添加条目，不重复，不加回手动删除的自动条目', () => {
  const { repo, home } = withLegacyRepo();
  try {
    const first = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(first.status, 0, `首次探测失败: ${first.stderr}`);
    const initial = readTerms(home);
    assert.ok(initial && initial.length > 0, '首次探测必须生成清单');

    const removedTerm = initial.find((t) => t.toLowerCase().includes('api.fictitiouscorp-internal.test'));
    assert.ok(removedTerm, `需要一个可删除的自动条目: ${JSON.stringify(initial)}`);

    const manual = 'manual-keep-marker-term';
    const edited = [...initial.filter((t) => t !== removedTerm), manual];
    fs.writeFileSync(path.join(home, TERMS_FILE), JSON.stringify(edited, null, 2) + '\n', 'utf8');

    const second = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(second.status, 0, `二次探测失败: ${second.stderr}`);

    const merged = readTerms(home);
    assert.ok(merged.includes(manual), '手动添加的条目必须保留');
    assert.ok(!merged.includes(removedTerm), `手动删除的自动条目不得被重新加回: ${removedTerm}`);
    assert.equal(new Set(merged).size, merged.length, '清单不得出现重复条目');
    for (const t of initial) {
      if (t === removedTerm) continue;
      assert.ok(merged.includes(t), `原有条目不得丢失: ${t}`);
    }
    // 状态文件同样在仓库之外
    assert.ok(fs.existsSync(path.join(home, STATE_FILE)), '应存在仓库外的自动候选状态文件');
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('非 --json 模式：stdout 与 stderr 都不含清单目录的本机绝对路径，但仍给条目与编辑指引', () => {
  const { repo, home } = withLegacyRepo();
  try {
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], {
      cwd: repo.dir,
      env: probeEnv(home)
    });
    assert.equal(res.status, 0, 'probe-legacy failed: ' + res.stderr + res.stdout);

    const terms = readTerms(home) || [];
    assert.ok(terms.length > 0, '需要先有清单条目');

    // 绝对路径不得出现在任何终端输出里
    assert.ok(!res.stdout.includes(home), 'stdout 不得包含清单目录绝对路径: ' + res.stdout);
    assert.ok(!res.stderr.includes(home), 'stderr 不得包含清单目录绝对路径: ' + res.stderr);
    assert.ok(
      !res.stderr.includes(path.join(home, TERMS_FILE)),
      'stderr 不得包含清单文件绝对路径: ' + res.stderr
    );
    assert.ok(
      !res.stderr.includes(path.join(home, STATE_FILE)),
      'stderr 不得包含 state 文件绝对路径: ' + res.stderr
    );

    // 但必须给出文件名、本机仓库之外说明、条目本身与手动增删指引
    assert.ok(res.stderr.includes(TERMS_FILE), 'stderr 必须给出清单文件名: ' + res.stderr);
    assert.match(res.stderr, /本机、仓库之外/, 'stderr 必须说明清单在本机、仓库之外: ' + res.stderr);
    for (const term of terms) {
      assert.ok(res.stderr.includes(term), 'stderr 必须打印清单条目: ' + term);
    }
    assert.match(res.stderr, /可随时手动编辑该文件增删条目/, 'stderr 必须保留手动增删指引: ' + res.stderr);
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('清单路径展示形式：主目录下缩写为 ~，否则只给文件名（纯函数，不写任何文件）', () => {
  const homeDir = os.homedir();
  const under = path.join(homeDir, '.frontend-migration-kit', TERMS_FILE);
  assert.equal(
    formatTermsPathForDisplay(under),
    '~' + path.sep + '.frontend-migration-kit' + path.sep + TERMS_FILE,
    '位于主目录下时必须缩写为 ~/...'
  );
  assert.equal(formatTermsPathForDisplay(path.join(homeDir, TERMS_FILE)), '~' + path.sep + TERMS_FILE);

  // 仓库之外、且不在主目录下：只给文件名，绝不给绝对路径
  const outside = path.join(path.sep, 'nonexistent-fmk-display-root', 'sub', TERMS_FILE);
  assert.equal(formatTermsPathForDisplay(outside), TERMS_FILE, '主目录之外只给文件名');
  assert.ok(!formatTermsPathForDisplay(outside).includes(path.sep + 'nonexistent-fmk-display-root'));
  assert.equal(formatTermsPathForDisplay(''), '');
});

test('通用词、过短词与纯数字不会进入清单', () => {
  const repo = initTempGitRepo({
    'legacy-app/package.json': {
      name: 'app',
      dependencies: { react: '18.2.0' },
      devDependencies: { '@types/node': '20.0.0' }
    },
    'legacy-app/src/index.js':
      "export const a = 'https://example.com/login';\nexport const b = 'https://localhost/admin';\nexport const c = 'https://127.0.0.1/api';\n"
  });
  const home = makeHome();
  try {
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(res.status, 0, `probe-legacy failed: ${res.stderr}`);
    const terms = readTerms(home) || [];
    const banned = [
      'login', 'user', 'home', 'admin', 'api', 'src', 'components', 'utils',
      'common', 'shared', 'index', 'app', 'main', 'test', 'config'
    ];
    for (const term of terms) {
      const lower = term.toLowerCase();
      for (const word of banned) {
        assert.notEqual(lower, word, `通用词不得进入清单: ${term}`);
      }
      assert.ok(!/^\d+$/.test(lower), `纯数字不得进入清单: ${term}`);
      assert.ok(lower.length >= 3, `过短候选不得进入清单: ${term}`);
    }
    assert.ok(
      !terms.some((t) => t.includes('example.com') || t.includes('localhost') || t.includes('127.0.0.1')),
      `公共/本地主机不得进入清单: ${JSON.stringify(terms)}`
    );
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('清单文件被忽略规则覆盖，且本机清单位于仓库之外', () => {
  const { repo, home } = withLegacyRepo({ '.gitignore': 'node_modules/\n' });
  try {
    // 仓库内确实存在清单文件时，探测才会补根 .gitignore 规则（避免无谓弄脏工作区）
    fs.writeFileSync(path.join(repo.dir, LOCAL_TERMS_FILE), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');

    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(res.status, 0, `probe-legacy failed: ${res.stderr}`);

    const gitignore = fs.readFileSync(path.join(repo.dir, '.gitignore'), 'utf8');
    assert.ok(gitignore.includes('node_modules/'), '不得改写已有 .gitignore 内容');
    const ruleLines = gitignore.split(/\r?\n/).filter((l) => l.trim() === LOCAL_TERMS_FILE);
    assert.equal(ruleLines.length, 1, `忽略规则必须存在且唯一: ${gitignore}`);

    // 本地排除规则同样幂等写入（不进入工作区、不会被提交）
    const exclude = fs.readFileSync(path.join(repo.dir, '.git/info/exclude'), 'utf8');
    assert.ok(exclude.includes(LOCAL_TERMS_FILE), `.git/info/exclude 必须含清单规则: ${exclude}`);

    // 位置层：本机清单在仓库之外，git 看不到
    const termsPath = path.join(home, TERMS_FILE);
    assert.ok(fs.existsSync(termsPath), '本机清单必须存在');
    assert.ok(!termsPath.startsWith(repo.dir + path.sep), '本机清单必须位于仓库之外');

    // 清单文件被忽略规则覆盖：git status 完全看不到它
    const status = gitIn(repo.dir, ['status', '--porcelain', '-uall']);
    assert.ok(!status.includes(LOCAL_TERMS_FILE), `清单文件不得出现在 git status: ${status}`);
    assert.ok(!status.includes(TERMS_FILE), `本机清单不得出现在 git status: ${status}`);

    // 已被忽略的清单文件不阻塞提交门禁（这正是防护层 2 的目的）
    const guard = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(guard.status, 0, `已被忽略的清单文件不应阻塞门禁: ${guard.stderr}`);

    // 幂等：再次探测不重复追加规则
    const again = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(again.status, 0, `二次探测失败: ${again.stderr}`);
    const gitignore2 = fs.readFileSync(path.join(repo.dir, '.gitignore'), 'utf8');
    assert.equal(
      gitignore2.split(/\r?\n/).filter((l) => l.trim() === LOCAL_TERMS_FILE).length,
      1,
      '忽略规则必须幂等'
    );
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('探测不会弄脏没有清单文件的项目工作区', () => {
  const { repo, home } = withLegacyRepo();
  try {
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(res.status, 0, `probe-legacy failed: ${res.stderr}`);
    const status = gitIn(repo.dir, ['status', '--porcelain', '-uall']);
    assert.ok(!status.includes('.gitignore'), `探测不得改写或新建根 .gitignore: ${status}`);
    const exclude = fs.readFileSync(path.join(repo.dir, '.git/info/exclude'), 'utf8');
    assert.ok(exclude.includes(LOCAL_TERMS_FILE), '.git/info/exclude 必须含清单规则');
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('提交类操作遇到清单文件被暂存或出现在工作区时立即拦截', () => {
  const repo = initTempGitRepo({ 'src/a.js': 'export const a = 1;\n' });
  const home = makeHome();
  try {
    fs.writeFileSync(path.join(repo.dir, LOCAL_TERMS_FILE), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
    gitIn(repo.dir, ['add', '-f', LOCAL_TERMS_FILE]);

    const env = probeEnv(home);
    const cases = [
      ['guard-commit', [MIGRATE, ['guard-commit']]],
      ['wave-next', [MIGRATE, ['wave-next', '--json']]],
      ['bootstrap-done', [MIGRATE, ['bootstrap-done']]],
      ['mark-migrated', [MIGRATE, ['mark-migrated', 'some-module']]],
      ['parity quarantine', [PARITY, ['quarantine', 'some-module', '--reason', 'test']]]
    ];
    for (const [label, [script, args]] of cases) {
      const res = runCli(script, args, { cwd: repo.dir, env });
      assert.notEqual(res.status, 0, `${label} 必须非零退出: stdout=${res.stdout} stderr=${res.stderr}`);
      assert.match(
        res.stderr,
        /清单文件不得提交/,
        `${label} 必须给出明确中文提示: ${res.stderr}`
      );
    }

    // 从暂存区移除后，守卫命令恢复通过
    gitIn(repo.dir, ['reset', 'HEAD', '--', LOCAL_TERMS_FILE]);
    fs.rmSync(path.join(repo.dir, LOCAL_TERMS_FILE), { force: true });
    const clean = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env });
    assert.equal(clean.status, 0, `移除清单后 guard-commit 应通过: ${clean.stderr}`);
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('工作区中未暂存的清单文件同样被守卫识别', () => {
  const repo = initTempGitRepo({ 'src/a.js': 'export const a = 1;\n' });
  const home = makeHome();
  try {
    fs.writeFileSync(path.join(repo.dir, LOCAL_TERMS_FILE), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
    const res = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env: probeEnv(home) });
    assert.notEqual(res.status, 0, `工作区清单文件必须被拦截: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /清单文件不得提交/);
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('scripts/lint-repo.mjs 拒绝被 git 跟踪的清单文件', () => {
  const repo = initTempGitRepo({
    'README.md': '# kit\n',
    [LOCAL_TERMS_FILE]: JSON.stringify(['fictitiouscorp']) + '\n',
    'neutrality-terms.json': JSON.stringify(['fictitiouscorp']) + '\n'
  });
  const home = makeHome();
  try {
    const res = runCli(LINT, [], {
      cwd: repo.dir,
      env: { LINT_REPO_ROOT: repo.dir, ...probeEnv(home) }
    });
    assert.equal(res.status, 1, `期望 lint-repo 失败: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /\[terms-leak\].*\.neutrality-terms\.local\.json/);
    assert.match(res.stderr, /\[terms-leak\].*neutrality-terms\.json/);
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('探测的 --json 输出、.migrate 产物与 history.jsonl 不包含清单条目', () => {
  const { repo, home } = withLegacyRepo({}, (dir) => {
    gitIn(dir, ['remote', 'add', 'origin', 'https://git.fictitiouscorp-internal.test/fictitiouscorp/legacy-portal.git']);
  });
  try {
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app', '--json'], {
      cwd: repo.dir,
      env: probeEnv(home)
    });
    assert.equal(res.status, 0, `probe-legacy failed: ${res.stderr}`);

    const terms = readTerms(home) || [];
    assert.ok(terms.length > 0, '需要先有清单条目');

    // 清单本身与本机清单路径绝不出现在任何输出或产物中
    const forbiddenMarkers = ['npm.fictitiouscorp-internal.test', 'git.fictitiouscorp-internal.test'];
    const machinePath = path.join(home, TERMS_FILE);

    assert.ok(!res.stdout.includes(machinePath), '--json 输出不得包含本机清单路径');
    assert.ok(!res.stderr.includes(machinePath), 'stderr 不得包含本机清单路径');
    for (const marker of forbiddenMarkers) {
      assert.ok(!res.stdout.includes(marker), `--json 输出不得包含清单条目: ${marker}`);
    }

    const artifactFiles = collectFilesRecursive(path.join(repo.dir, '.migrate'));
    assert.ok(artifactFiles.length > 0, '应生成 .migrate 产物');
    assert.ok(
      artifactFiles.some((f) => f.endsWith('history.jsonl')),
      '应生成 history.jsonl'
    );
    for (const file of artifactFiles) {
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(!text.includes(machinePath), `产物不得包含本机清单路径: ${file}`);
      for (const marker of forbiddenMarkers) {
        assert.ok(!text.includes(marker), `产物不得包含清单条目 ${marker}: ${file}`);
      }
    }

    // 探测不得改写被探测项目
    const before = snapshotDir(path.join(repo.dir, 'legacy-app'));
    const second = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(second.status, 0, `二次探测失败: ${second.stderr}`);
    const after = snapshotDir(path.join(repo.dir, 'legacy-app'));
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), '被探测项目文件集合不得变化');
    for (const [rel, content] of before) {
      assert.equal(after.get(rel), content, `被探测项目文件不得被改写: ${rel}`);
    }
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('发布面走查：.parity 产物、parity 控制台输出与仓库外 e2e 目录均不含清单条目', () => {
  const { repo, home } = withLegacyRepo({
    '.parity/config.json': { legacyRoot: '../nonexistent-legacy', newRoot: 'src' },
    '.parity/modules.json': {
      modules: [{ name: 'mod-a', layer: 1, summary: 'demo', oldPaths: ['old/a.js'], newPaths: ['src/a.ts'] }],
      deprecatedOldFiles: [],
      ignoredNewFiles: []
    },
    '.parity/state.json': { modules: { 'mod-a': { status: 'BLOCKED', blockReason: 'demo blocker' } } }
  }, (dir) => {
    gitIn(dir, ['remote', 'add', 'origin', 'https://git.fictitiouscorp-internal.test/fictitiouscorp/legacy-portal.git']);
  });
  const e2eDir = fs.mkdtempSync(path.join(path.dirname(repo.dir), 'fmk-e2e-walk-'));
  try {
    const probe = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app', '--json'], {
      cwd: repo.dir,
      env: probeEnv(home)
    });
    assert.equal(probe.status, 0, `probe-legacy failed: ${probe.stderr}`);
    const terms = readTerms(home) || [];
    assert.ok(terms.length > 0, '需要先有清单条目');

    const machinePath = path.join(home, TERMS_FILE);
    const forbidden = ['npm.fictitiouscorp-internal.test', 'git.fictitiouscorp-internal.test'];
    const outputs = [probe.stdout, probe.stderr];

    for (const [script, args] of [
      [PARITY, ['unblock-plan', '--json']],
      [PARITY, ['report']],
      [PARITY, ['e2e-init', '--dir', e2eDir]]
    ]) {
      const res = runCli(script, args, { cwd: repo.dir, env: probeEnv(home) });
      assert.equal(res.status, 0, `${args.join(' ')} 失败，走查无效: ${res.stderr}`);
      outputs.push(res.stdout, res.stderr);
    }

    for (const text of outputs) {
      assert.ok(!text.includes(machinePath), '输出不得包含本机清单路径');
      for (const marker of forbidden) {
        assert.ok(!text.includes(marker), `输出不得包含清单条目: ${marker}`);
      }
    }

    const surfaces = [
      ...collectFilesRecursive(path.join(repo.dir, '.parity')),
      ...collectFilesRecursive(path.join(repo.dir, '.migrate')),
      ...collectFilesRecursive(e2eDir)
    ];
    assert.ok(surfaces.length > 0, '应生成 .parity / .migrate / e2e 产物');
    for (const file of surfaces) {
      let text = '';
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      assert.ok(!text.includes(machinePath), `产物不得包含本机清单路径: ${file}`);
      for (const marker of forbidden) {
        assert.ok(!text.includes(marker), `产物不得包含清单条目 ${marker}: ${file}`);
      }
    }
  } finally {
    fs.rmSync(e2eDir, { recursive: true, force: true });
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 反例：清单目录必须在任何 git 工作树之外（硬性），且绝不写入
// ---------------------------------------------------------------------------

function writeParityBase(root, modules = [], state = { modules: {} }) {
  const write = (rel, obj) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  };
  write('.parity/config.json', {
    legacyRoot: 'old',
    newRoot: 'src',
    sinceRev: null,
    lastLegacyHead: null,
    unitTest: { framework: 'none', runCmd: null }
  });
  write('.parity/project-rules.json', { adapted: true, authRoutePatterns: [] });
  write('.parity/modules.json', { modules, deprecatedOldFiles: [], ignoredNewFiles: [] });
  write('.parity/state.json', state);
  write('.parity/ledger.json', { fingerprints: {} });
}

test('probe-exemplar 首次运行即在仓库之外生成清单，且不泄露 state 路径与条目', () => {
  const repo = initTempGitRepo({
    'exemplar/package.json': {
      name: '@fictitiouscorp/exemplar-app',
      version: '1.0.0',
      repository: { type: 'git', url: 'git+https://git.fictitiouscorp-internal.test/fictitiouscorp/exemplar-app.git' },
      dependencies: { '@fictitiouscorp/ui-kit': '1.0.0', lit: '^3.1.0' }
    },
    'exemplar/src/badge.js':
      "import { LitElement } from 'lit';\nexport class FictitiousBadgeBase extends LitElement {}\ncustomElements.define('fictitiouscorp-badge', FictitiousBadgeBase);\n",
    'exemplar/src/api.js': "export const api = 'https://api.fictitiouscorp-internal.test/v1/orders';\n"
  });
  const home = makeHome();
  try {
    const res = runCli(MIGRATE, ['probe-exemplar', '--dir', 'exemplar', '--json'], {
      cwd: repo.dir,
      env: probeEnv(home)
    });
    assert.equal(res.status, 0, 'probe-exemplar failed: ' + res.stderr + res.stdout);

    const terms = readTerms(home);
    assert.ok(Array.isArray(terms) && terms.length > 0, '首次 probe-exemplar 必须生成清单');
    assert.ok(
      terms.some((t) => t.toLowerCase().includes('fictitiouscorp')),
      '缺少候选: ' + JSON.stringify(terms)
    );

    const statePath = path.join(home, STATE_FILE);
    assert.ok(fs.existsSync(statePath), '应生成 state 文件');
    assert.ok(!statePath.startsWith(repo.dir + path.sep), 'state 文件必须位于仓库之外');
    assert.ok(!res.stdout.includes(statePath), '--json 输出不得包含 state 路径');
    assert.ok(!res.stderr.includes(statePath), 'stderr 不得包含 state 路径');

    for (const file of collectFilesRecursive(path.join(repo.dir, '.migrate'))) {
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(!text.includes(statePath), '产物不得包含 state 路径: ' + file);
      assert.ok(!text.includes('npm.fictitiouscorp-internal.test'), '产物不得包含清单条目: ' + file);
    }

    // state 必须记录自动候选；且整份 state 内容块与本机清单路径都不得进入输出或产物。
    // 注意：单个条目本身（如标杆项目自己的包名 / 标签前缀）属于迁移核心数据，
    // 按主人决定不做逐条脱敏，这里只断言「完整清单内容块」与本机路径不外泄。
    const stateRaw = fs.readFileSync(statePath, 'utf8');
    const autoTerms = JSON.parse(stateRaw).autoTerms || [];
    assert.ok(autoTerms.length > 0, 'state 必须记录自动候选');
    const stateBlob = JSON.stringify(autoTerms);
    assert.ok(!res.stdout.includes(stateBlob), '--json 输出不得包含完整 state 内容块');
    assert.ok(!res.stderr.includes(stateBlob), 'stderr 不得包含完整 state 内容块');
    for (const file of collectFilesRecursive(path.join(repo.dir, '.migrate'))) {
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(!text.includes(stateBlob), '产物不得包含完整 state 内容块: ' + file);
    }

    const status = gitIn(repo.dir, ['status', '--porcelain', '-uall']);
    assert.ok(!status.includes(TERMS_FILE), '本机清单不得出现在 git status: ' + status);
    assert.ok(!status.includes(STATE_FILE), 'state 文件不得出现在 git status: ' + status);
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('覆盖目录落在 CWD 仓库内：探测直接失败，绝不写入任何文件', () => {
  const { repo } = withLegacyRepo();
  const insideHome = path.join(repo.dir, 'machine-terms');
  try {
    const before = snapshotDir(repo.dir);
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], {
      cwd: repo.dir,
      env: probeEnv(insideHome)
    });
    assert.notEqual(res.status, 0, '仓库内覆盖目录必须失败: ' + res.stdout + res.stderr);
    assert.match(res.stderr, /git 仓库工作树内/, '必须给出明确中文提示: ' + res.stderr);
    assert.equal(fs.existsSync(insideHome), false, '绝不能创建仓库内的清单目录');
    assert.equal(fs.existsSync(path.join(repo.dir, TERMS_FILE)), false, '绝不能写入清单文件');
    assert.equal(fs.existsSync(path.join(repo.dir, STATE_FILE)), false, '绝不能写入 state 文件');

    const after = snapshotDir(repo.dir);
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), '失败时不得新增或删除工作区文件');
    for (const [rel, content] of before) {
      assert.equal(after.get(rel), content, '失败时不得改写工作区文件: ' + rel);
    }
  } finally {
    repo.cleanup();
  }
});

test('覆盖目录落在外部 --dir 业务仓库内：探测直接失败，绝不写入任何文件', () => {
  const { repo, home } = withLegacyRepo();
  const external = initTempGitRepo({
    'package.json': { name: '@fictitiouscorp/external-app', version: '1.0.0' },
    'src/index.js': "export const api = 'https://api.fictitiouscorp-internal.test/v1';\n"
  });
  const insideExternal = path.join(external.dir, 'nested-terms');
  try {
    const res = runCli(MIGRATE, ['probe-exemplar', '--dir', external.dir], {
      cwd: repo.dir,
      env: probeEnv(insideExternal)
    });
    assert.notEqual(res.status, 0, '外部仓库内覆盖目录必须失败: ' + res.stdout + res.stderr);
    assert.match(res.stderr, /git 仓库工作树内/, '必须给出明确中文提示: ' + res.stderr);
    assert.equal(fs.existsSync(insideExternal), false, '绝不能创建外部仓库内的清单目录');
    assert.equal(fs.existsSync(path.join(external.dir, TERMS_FILE)), false, '绝不能写入外部仓库');
    assert.equal(fs.existsSync(path.join(external.dir, STATE_FILE)), false, '绝不能写入外部仓库');
    assert.equal(readTerms(home), null, '失败时不得写入任何清单');
  } finally {
    external.cleanup();
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('清单目录落在与探测无关的第三方 git 仓库内：探测直接失败，绝不写入任何文件', () => {
  // 反例：清单目录自身所属的仓库与工具仓库、CWD、被探测目录都无关。
  // 只从 TOOL_REPO_ROOT / CWD / probeDirs 收集 git 根的实现会漏掉这一类，必须靠 home 自身兜底判定。
  for (const mode of ['root', 'untracked-subdir']) {
    const { repo } = withLegacyRepo();
    const third = initTempGitRepo({ 'src/other.js': 'export const other = 1;\n' });
    const homeInThird =
      mode === 'root' ? third.dir : path.join(third.dir, 'untracked', 'terms-home');
    try {
      if (mode === 'untracked-subdir') {
        fs.mkdirSync(path.dirname(homeInThird), { recursive: true });
      }
      const before = snapshotDir(third.dir);
      const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], {
        cwd: repo.dir,
        env: probeEnv(homeInThird)
      });
      assert.notEqual(res.status, 0, mode + '：第三方仓库内清单目录必须失败: ' + res.stdout + res.stderr);
      assert.match(res.stderr, /git 仓库工作树内/, mode + '：必须给出明确中文提示: ' + res.stderr);

      assert.equal(
        fs.existsSync(path.join(homeInThird, TERMS_FILE)),
        false,
        mode + '：绝不能写入第三方仓库的清单文件'
      );
      assert.equal(
        fs.existsSync(path.join(homeInThird, STATE_FILE)),
        false,
        mode + '：绝不能写入第三方仓库的 state 文件'
      );
      if (mode === 'untracked-subdir') {
        assert.equal(fs.existsSync(homeInThird), false, mode + '：绝不能创建第三方仓库内的清单目录');
      }

      const after = snapshotDir(third.dir);
      assert.deepEqual(
        [...after.keys()].sort(),
        [...before.keys()].sort(),
        mode + '：失败时不得在第三方仓库新增或删除文件'
      );
      for (const [rel, content] of before) {
        assert.equal(after.get(rel), content, mode + '：失败时不得改写第三方仓库文件: ' + rel);
      }

      const status = gitIn(third.dir, ['status', '--porcelain', '-uall']);
      assert.equal(status.trim(), '', mode + '：第三方仓库工作树必须保持干净: ' + status);
    } finally {
      third.cleanup();
      repo.cleanup();
    }
  }
});

test('清单目录落在第三方仓库内且 git 可执行文件缺失：兜底判定同样拒绝，绝不写入任何文件', () => {
  const { repo } = withLegacyRepo();
  const third = initTempGitRepo({ 'src/other.js': 'export const other = 1;\n' });
  const homeInThird = path.join(third.dir, 'untracked', 'terms-home');
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-empty-bin-'));
  try {
    fs.mkdirSync(path.dirname(homeInThird), { recursive: true });
    const before = snapshotDir(third.dir);
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], {
      cwd: repo.dir,
      env: { ...probeEnv(homeInThird), PATH: emptyBin }
    });
    assert.notEqual(res.status, 0, 'git 不可用时第三方仓库内清单目录必须失败: ' + res.stdout + res.stderr);
    assert.match(res.stderr, /git 仓库工作树内/, '必须给出明确中文提示: ' + res.stderr);
    assert.equal(fs.existsSync(homeInThird), false, '绝不能创建第三方仓库内的清单目录');
    assert.equal(fs.existsSync(path.join(third.dir, TERMS_FILE)), false, '绝不能写入清单文件');

    const after = snapshotDir(third.dir);
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), '失败时不得新增或删除文件');
  } finally {
    fs.rmSync(emptyBin, { recursive: true, force: true });
    third.cleanup();
    repo.cleanup();
  }
});

test('symlink 指向仓库内：探测直接失败，绝不写入任何文件', () => {
  const { repo, home } = withLegacyRepo();
  const linkDir = path.join(repo.dir, 'link-terms');
  const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-neutrality-link-'));
  const link = path.join(linkParent, 'neutrality-home');
  try {
    fs.symlinkSync(linkDir, link, 'dir');
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], {
      cwd: repo.dir,
      env: probeEnv(link)
    });
    assert.notEqual(res.status, 0, 'symlink 指向仓库内必须失败: ' + res.stdout + res.stderr);
    assert.match(res.stderr, /git 仓库工作树内/, '必须给出明确中文提示: ' + res.stderr);
    assert.equal(fs.existsSync(linkDir), false, '绝不能通过 symlink 在仓库内落盘');
    assert.equal(fs.existsSync(path.join(repo.dir, TERMS_FILE)), false, '绝不能写入清单文件');
    assert.equal(fs.existsSync(path.join(repo.dir, STATE_FILE)), false, '绝不能写入 state 文件');
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(linkParent, { recursive: true, force: true });
  }
});

test('忽略规则与守卫同时覆盖三个清单文件名', () => {
  const { repo, home } = withLegacyRepo({ '.gitignore': 'node_modules/\n' });
  try {
    for (const name of [...TERMS_FILE_BASENAMES]) {
      fs.writeFileSync(path.join(repo.dir, name), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
    }
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], {
      cwd: repo.dir,
      env: probeEnv(home)
    });
    assert.equal(res.status, 0, 'probe-legacy failed: ' + res.stderr);

    const gitignore = fs.readFileSync(path.join(repo.dir, '.gitignore'), 'utf8');
    assert.ok(gitignore.includes('node_modules/'), '不得改写已有 .gitignore 内容');
    for (const name of [...TERMS_FILE_BASENAMES]) {
      const lines = gitignore.split(/\r?\n/).filter((l) => l.trim() === name);
      assert.equal(lines.length, 1, '.gitignore 必须含且仅含一条 ' + name + ' 规则: ' + gitignore);
    }

    const exclude = fs.readFileSync(path.join(repo.dir, '.git/info/exclude'), 'utf8');
    for (const name of [...TERMS_FILE_BASENAMES]) {
      assert.ok(exclude.includes(name), '.git/info/exclude 必须含 ' + name + ': ' + exclude);
    }

    const status = gitIn(repo.dir, ['status', '--porcelain', '-uall']);
    for (const name of [...TERMS_FILE_BASENAMES]) {
      assert.ok(!status.includes(name), name + ' 不得出现在 git status: ' + status);
    }
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('三个清单文件名任一被暂存或出现在工作区都被守卫拦截', () => {
  for (const name of [...TERMS_FILE_BASENAMES]) {
    const repo = initTempGitRepo({ 'src/a.js': 'export const a = 1;\n' });
    const home = makeHome();
    try {
      fs.writeFileSync(path.join(repo.dir, name), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
      gitIn(repo.dir, ['add', '-f', name]);
      const staged = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env: probeEnv(home) });
      assert.notEqual(staged.status, 0, name + ' 被暂存必须被拦截');
      assert.match(staged.stderr, /清单文件不得提交/);

      gitIn(repo.dir, ['reset', 'HEAD', '--', name]);
      const worktree = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env: probeEnv(home) });
      assert.notEqual(worktree.status, 0, name + ' 在工作区必须被拦截');
      assert.match(worktree.stderr, /清单文件不得提交/);
    } finally {
      repo.cleanup();
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// 反例：守卫 fail-closed、特殊文件名、restore-patch
// ---------------------------------------------------------------------------

test('git 调用失败时守卫 fail-closed（非零退出），不得当作无泄露', () => {
  const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-non-git-'));
  const home = makeHome();
  try {
    const res = runCli(MIGRATE, ['guard-commit'], { cwd: nonGit, env: probeEnv(home) });
    assert.notEqual(res.status, 0, '非 git 目录必须非零退出: ' + res.stdout + res.stderr);
    assert.match(res.stderr, /守卫按失败处理|无法确认清单文件状态/, '必须给出明确错误: ' + res.stderr);
    assert.ok(!res.stdout.includes('守卫通过'), '绝不能打印通过');
  } finally {
    fs.rmSync(nonGit, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('git 可执行文件缺失时守卫同样 fail-closed', () => {
  const repo = initTempGitRepo({ 'src/a.js': 'export const a = 1;\n' });
  const home = makeHome();
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-empty-bin-'));
  try {
    const res = runCli(MIGRATE, ['guard-commit'], {
      cwd: repo.dir,
      env: { ...probeEnv(home), PATH: emptyBin }
    });
    assert.notEqual(res.status, 0, 'git 不可用必须非零退出: ' + res.stdout + res.stderr);
    assert.ok(!res.stdout.includes('守卫通过'), '绝不能打印通过');
  } finally {
    fs.rmSync(emptyBin, { recursive: true, force: true });
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('带引号 / 换行 / 重命名的特殊文件名无法绕过守卫', () => {
  const repo = initTempGitRepo({ 'src/a.js': 'export const a = 1;\n' });
  const home = makeHome();
  const weirdDir = 'q"uote\ndir';
  const weirdPath = path.posix.join(weirdDir, TERMS_FILE);
  try {
    fs.mkdirSync(path.join(repo.dir, weirdDir), { recursive: true });
    fs.writeFileSync(path.join(repo.dir, weirdPath), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
    gitIn(repo.dir, ['add', '-f', '--', weirdPath]);

    const staged = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env: probeEnv(home) });
    assert.notEqual(staged.status, 0, '特殊文件名被暂存必须被拦截: ' + staged.stdout + staged.stderr);
    assert.match(staged.stderr, /清单文件不得提交/);

    gitIn(repo.dir, ['reset', 'HEAD', '--', weirdPath]);
    fs.rmSync(path.join(repo.dir, weirdPath), { force: true });
    fs.rmSync(path.join(repo.dir, weirdDir), { recursive: true, force: true });

    fs.writeFileSync(path.join(repo.dir, 'plain-name.json'), JSON.stringify(['x']) + '\n', 'utf8');
    gitIn(repo.dir, ['add', '-f', 'plain-name.json']);
    gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'add plain']);
    gitIn(repo.dir, ['mv', 'plain-name.json', TERMS_FILE]);

    const renamed = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env: probeEnv(home) });
    assert.notEqual(renamed.status, 0, '重命名到清单文件名必须被拦截: ' + renamed.stdout + renamed.stderr);
    assert.match(renamed.stderr, /清单文件不得提交/);
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('历史/手动备份目录里已含清单文件：restore-patch 拒绝并给出移出备份目录的指引', () => {
  const repo = initTempGitRepo({ 'src/m.ts': 'export const m = 1;\n' });
  const home = makeHome();
  try {
    writeParityBase(repo.dir, [
      { name: 'mod-m', layer: 1, summary: 'm', oldPaths: ['old/m.js'], newPaths: ['src/m.ts'] }
    ]);
    gitIn(repo.dir, ['add', '-A']);
    gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'chore: init parity']);

    // 工作区本身干净，清单文件只存在于历史/手动备份目录里
    const quarantine = path.join(repo.dir, '.parity/quarantine');
    fs.mkdirSync(path.join(quarantine, 'mod-m-untracked/src'), { recursive: true });
    fs.writeFileSync(path.join(quarantine, 'mod-m-untracked/src/extra.ts'), 'export const extra = 1;\n', 'utf8');
    fs.writeFileSync(
      path.join(quarantine, 'mod-m-untracked', TERMS_FILE),
      JSON.stringify(['fictitiouscorp']) + '\n',
      'utf8'
    );

    const res = runCli(PARITY, ['restore-patch', 'mod-m'], { cwd: repo.dir, env: probeEnv(home) });
    assert.notEqual(res.status, 0, '备份目录含清单文件时必须拒绝: ' + res.stdout + res.stderr);
    assert.match(res.stderr, /清单文件不得提交/, '必须给出明确中文提示: ' + res.stderr);
    assert.match(res.stderr, /从备份目录中移出/, '必须给出可操作指引: ' + res.stderr);
    assert.match(res.stderr, /不要再放回工作区/, '指引必须说明不要放回工作区: ' + res.stderr);
    assert.equal(
      fs.existsSync(path.join(repo.dir, TERMS_FILE)),
      false,
      '绝不能把清单文件复制回工作区'
    );
    assert.equal(
      fs.existsSync(path.join(repo.dir, 'src/extra.ts')),
      false,
      '拒绝时不得复制任何备份文件'
    );

    // 按指引把清单文件移出备份目录后，恢复恢复正常
    fs.rmSync(path.join(quarantine, 'mod-m-untracked', TERMS_FILE), { force: true });
    const ok = runCli(PARITY, ['restore-patch', 'mod-m'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(ok.status, 0, '移出清单文件后应恢复: ' + ok.stderr + ok.stdout);
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/extra.ts')), true);
    assert.equal(fs.existsSync(path.join(repo.dir, TERMS_FILE)), false, '恢复后工作区仍不得有清单文件');
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('restore-patch 恢复补丁或复制备份前先跑守卫，命中即拒绝', () => {
  const repo = initTempGitRepo({ 'src/m.ts': 'export const m = 1;\n' });
  const home = makeHome();
  try {
    writeParityBase(repo.dir, [
      { name: 'mod-m', layer: 1, summary: 'm', oldPaths: ['old/m.js'], newPaths: ['src/m.ts'] }
    ]);
    gitIn(repo.dir, ['add', '-A']);
    gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'chore: init parity']);

    fs.writeFileSync(path.join(repo.dir, 'src/m.ts'), 'export const m = 2;\n', 'utf8');
    const patch = gitIn(repo.dir, ['diff', '--', 'src/m.ts']);
    const quarantine = path.join(repo.dir, '.parity/quarantine');
    fs.mkdirSync(path.join(quarantine, 'mod-m-untracked/src'), { recursive: true });
    fs.writeFileSync(path.join(quarantine, 'mod-m.patch'), patch, 'utf8');
    fs.writeFileSync(path.join(quarantine, 'mod-m-untracked/src/extra.ts'), 'export const extra = 1;\n', 'utf8');
    gitIn(repo.dir, ['checkout', '--', 'src/m.ts']);

    fs.writeFileSync(path.join(repo.dir, LOCAL_TERMS_FILE), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
    gitIn(repo.dir, ['add', '-f', LOCAL_TERMS_FILE]);

    const blocked = runCli(PARITY, ['restore-patch', 'mod-m'], { cwd: repo.dir, env: probeEnv(home) });
    assert.notEqual(blocked.status, 0, 'restore-patch 必须拒绝: ' + blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, /清单文件不得提交/, '必须给出明确中文提示: ' + blocked.stderr);
    assert.match(
      blocked.stderr,
      /从备份目录中移出/,
      '被守卫拒绝时必须给出可操作指引: ' + blocked.stderr
    );
    assert.equal(fs.readFileSync(path.join(repo.dir, 'src/m.ts'), 'utf8'), 'export const m = 1;\n', '补丁不得被应用');
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/extra.ts')), false, '备份不得被复制');

    gitIn(repo.dir, ['reset', 'HEAD', '--', LOCAL_TERMS_FILE]);
    fs.rmSync(path.join(repo.dir, LOCAL_TERMS_FILE), { force: true });
    const ok = runCli(PARITY, ['restore-patch', 'mod-m'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(ok.status, 0, '移除清单后应恢复: ' + ok.stderr + ok.stdout);
    assert.equal(fs.readFileSync(path.join(repo.dir, 'src/m.ts'), 'utf8'), 'export const m = 2;\n');
    assert.equal(fs.existsSync(path.join(repo.dir, 'src/extra.ts')), true);
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 反例：state 损坏不静默丢失、.npmrc 流式读取、读取语义、路径规范化
// ---------------------------------------------------------------------------

test('state 文件损坏时探测失败并保留原文件，不静默丢失手动删除记录', () => {
  const { repo, home } = withLegacyRepo();
  try {
    const first = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], { cwd: repo.dir, env: probeEnv(home) });
    assert.equal(first.status, 0, '首次探测失败: ' + first.stderr);

    const statePath = path.join(home, STATE_FILE);
    const broken = '{ "autoTerms": [broken';
    fs.writeFileSync(statePath, broken, 'utf8');
    const termsBefore = readTerms(home);

    const second = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], { cwd: repo.dir, env: probeEnv(home) });
    assert.notEqual(second.status, 0, 'state 损坏必须失败: ' + second.stdout + second.stderr);
    assert.equal(fs.readFileSync(statePath, 'utf8'), broken, '损坏的 state 原文件必须保留，不得覆盖');
    assert.deepEqual(readTerms(home), termsBefore, '清单不得被改写');
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('.npmrc 按行流式读取：凭据行不进入待处理文本', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-npmrc-'));
  try {
    const npmrc = path.join(dir, '.npmrc');
    fs.writeFileSync(
      npmrc,
      [
        'registry=https://npm.fictitiouscorp-internal.test/',
        '//npm.fictitiouscorp-internal.test/:_authToken=LEAK_ME_NOT_TOKEN_VALUE',
        '@fictitiouscorp:registry=https://scope.fictitiouscorp-internal.test/',
        'certfile=/etc/LEAK_ME_NOT_CERT.pem',
        'passwd=LEAK_ME_NOT_PASSWORD_VALUE',
        'registry=https://second.fictitiouscorp-internal.test/'
      ].join('\n'),
      'utf8'
    );

    const seen = [];
    let longestLine = 0;
    forEachFileLine(npmrc, (line) => {
      longestLine = Math.max(longestLine, line.length);
      if (/auth|token|passw|secret|cert|key/i.test(line)) return;
      const m = /^\s*(?:@[^\s:=]+\s*:\s*)?registry\s*=\s*(\S+)\s*$/i.exec(line);
      if (m) seen.push(m[1]);
    });

    assert.deepEqual(
      seen,
      [
        'https://npm.fictitiouscorp-internal.test/',
        'https://scope.fictitiouscorp-internal.test/',
        'https://second.fictitiouscorp-internal.test/'
      ],
      '只应保留 registry 行'
    );
    assert.ok(!seen.some((s) => s.includes('LEAK_ME_NOT')), '凭据值不得进入待处理文本');
    assert.ok(longestLine < 4096, '流式读取不得把整份文件读进内存');

    const candidates = collectInternalNameCandidates({ projectDirs: [dir], stacks: [] });
    const blob = JSON.stringify(candidates);
    assert.ok(!blob.includes('LEAK_ME_NOT'), '候选不得包含凭据值: ' + blob);
    assert.ok(blob.includes('npm.fictitiouscorp-internal.test'), '应识别 registry 主机: ' + blob);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('读取语义：FMK_NEUTRALITY_TERMS 存在即完全覆盖（不读 local 与本机清单）', () => {
  const home = makeHome();
  const savedEnv = process.env.FMK_NEUTRALITY_TERMS;
  const savedHome = process.env.FMK_NEUTRALITY_HOME;
  try {
    fs.writeFileSync(path.join(home, TERMS_FILE), JSON.stringify(['machine-only-term']) + '\n', 'utf8');
    process.env.FMK_NEUTRALITY_HOME = home;

    process.env.FMK_NEUTRALITY_TERMS = JSON.stringify(['env-only-term']);
    assert.deepEqual(loadExtraNeutralityTerms(), ['env-only-term'], 'env 存在即覆盖');
    const labels = buildNeutralityRules().filter((r) => r.label.startsWith('local term'));
    assert.equal(labels.length, 1, 'env 存在时只有一条 local term');

    delete process.env.FMK_NEUTRALITY_TERMS;
    const merged = loadExtraNeutralityTerms();
    assert.ok(merged.includes('machine-only-term'), 'env 缺省时应读取本机清单: ' + JSON.stringify(merged));
  } finally {
    if (savedEnv === undefined) delete process.env.FMK_NEUTRALITY_TERMS;
    else process.env.FMK_NEUTRALITY_TERMS = savedEnv;
    if (savedHome === undefined) delete process.env.FMK_NEUTRALITY_HOME;
    else process.env.FMK_NEUTRALITY_HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('basename 与路径比较统一规范化（大小写、斜杠、realpath）', () => {
  for (const name of [...TERMS_FILE_BASENAMES]) {
    assert.equal(isTermsFilePath(name), true, name + ' 必须被识别');
    assert.equal(isTermsFilePath(name.toUpperCase()), true, name.toUpperCase() + ' 必须被识别');
    assert.equal(isTermsFilePath('deep/dir/' + name), true, '嵌套路径必须被识别');
    assert.equal(isTermsFilePath('.\\deep\\' + name), true, 'Windows 反斜杠路径必须被识别');
    assert.equal(isTermsFilePath('./' + name), true, './ 前缀必须被识别');
  }
  assert.equal(isTermsFilePath('src/neutrality-terms.json.bak'), false, '不同文件名不得误判');
  assert.equal(isTermsFilePath(''), false);

  assert.equal(normalizeRelPath('.\\a\\b\\'), 'a/b');
  assert.equal(normalizeRelPath('./a//b'), 'a/b');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-realpath-'));
  try {
    const real = path.join(dir, 'real');
    fs.mkdirSync(real, { recursive: true });
    const link = path.join(dir, 'link');
    fs.symlinkSync(real, link, 'dir');
    assert.equal(isInsideOrEqual(link, real), true, 'symlink 必须被 realpath 归一');
    assert.equal(isInsideOrEqual(path.join(link, 'child'), real), true);
    assert.equal(isInsideOrEqual(real, path.join(real, 'child')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T3: parity.mjs dirty-check / next / mark-fixed 清单守卫
// ---------------------------------------------------------------------------

test('parity.mjs dirty-check / next / mark-fixed 在暂存、工作区、已跟踪与 .parity/ 命中清单时均以退出码 2 拦截', () => {
  const repo = initTempGitRepo({
    'old/a.js': 'export const a = 1;\n',
    'src/a.ts': 'export const a = 1;\n'
  });
  const home = makeHome();
  try {
    writeParityBase(
      repo.dir,
      [{ name: 'mod-a', layer: 1, summary: 'a', oldPaths: ['old/a.js'], newPaths: ['src/a.ts'] }],
      { modules: { 'mod-a': { status: 'FIXING' } } }
    );
    gitIn(repo.dir, ['add', '-A']);
    gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'chore: init parity']);

    const statePath = path.join(repo.dir, '.parity/state.json');
    const stateBefore = fs.readFileSync(statePath, 'utf8');
    const env = probeEnv(home);
    const cmds = [
      ['dirty-check', ['dirty-check']],
      ['dirty-check --json', ['dirty-check', '--json']],
      ['next', ['next']],
      ['next --json', ['next', '--json']],
      ['next --dry-run', ['next', '--dry-run']],
      ['next --dry-run --json', ['next', '--dry-run', '--json']],
      ['mark-fixed mod-a', ['mark-fixed', 'mod-a']]
    ];

    const assertAllBlocked = (scenario) => {
      for (const [label, args] of cmds) {
        const res = runCli(PARITY, args, { cwd: repo.dir, env });
        assert.equal(res.status, 2, `${scenario} / ${label} 应以退出码 2 拦截: stdout=${res.stdout} stderr=${res.stderr}`);
        assert.match(res.stderr, /清单文件不得提交/, `${scenario} / ${label} stderr 应说明清单文件不得提交: ${res.stderr}`);
      }
      assert.equal(
        fs.readFileSync(statePath, 'utf8'),
        stateBefore,
        `${scenario}：mark-fixed 被拦时 .parity/state.json 不得被改动`
      );
    };

    // 1. 暂存（git add -f）
    fs.writeFileSync(path.join(repo.dir, LOCAL_TERMS_FILE), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
    gitIn(repo.dir, ['add', '-f', LOCAL_TERMS_FILE]);
    assertAllBlocked('staged');

    // 2. 未忽略出现在工作区（取消暂存但保留文件）
    gitIn(repo.dir, ['reset', 'HEAD', '--', LOCAL_TERMS_FILE]);
    assertAllBlocked('worktree');

    // 3. 已跟踪（提交进仓库且工作区干净）
    gitIn(repo.dir, ['add', '-f', LOCAL_TERMS_FILE]);
    gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'chore: leak terms']);
    assert.equal(gitIn(repo.dir, ['status', '--porcelain', '-uall']).trim(), '', '已跟踪场景下工作区应干净');
    assertAllBlocked('tracked');

    // 清除已跟踪的 LOCAL_TERMS_FILE，再测已提交的 TERMS_FILE（clean worktree）对 dirty-check 的拦截
    gitIn(repo.dir, ['rm', '-f', LOCAL_TERMS_FILE]);
    gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'chore: remove local terms']);
    fs.writeFileSync(path.join(repo.dir, TERMS_FILE), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
    gitIn(repo.dir, ['add', '-f', TERMS_FILE]);
    gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'chore: leak machine terms']);
    assert.equal(gitIn(repo.dir, ['status', '--porcelain', '-uall']).trim(), '', 'dirty-check 已提交清单场景工作区应干净');
    for (const [label, args] of [['dirty-check', ['dirty-check']], ['dirty-check --json', ['dirty-check', '--json']]]) {
      const res = runCli(PARITY, args, { cwd: repo.dir, env });
      assert.equal(res.status, 2, `committed ${TERMS_FILE} / ${label} 应以退出码 2 拦截: stdout=${res.stdout} stderr=${res.stderr}`);
      assert.match(res.stderr, /清单文件不得提交/);
    }
    gitIn(repo.dir, ['rm', '-f', TERMS_FILE]);
    gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'chore: remove machine terms']);

    // 4. 放在 .parity/ 里的未忽略清单文件（getDirtyWorkspaceFiles 默认跳过 .parity/）
    const parityTerms = path.join(repo.dir, '.parity', TERMS_FILE);
    fs.writeFileSync(parityTerms, JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
    for (const [label, args] of [['dirty-check', ['dirty-check']], ['dirty-check --json', ['dirty-check', '--json']]]) {
      const res = runCli(PARITY, args, { cwd: repo.dir, env });
      assert.equal(res.status, 2, `.parity/ ${TERMS_FILE} / ${label} 应以退出码 2 拦截: stdout=${res.stdout} stderr=${res.stderr}`);
      assert.match(res.stderr, /清单文件不得提交/);
    }
    fs.rmSync(parityTerms, { force: true });

    // 5. 移除后三个子命令全部恢复正常执行
    for (const [label, args] of [
      ['dirty-check', ['dirty-check']],
      ['dirty-check --json', ['dirty-check', '--json']],
      ['next', ['next']],
      ['next --dry-run --json', ['next', '--dry-run', '--json']],
      ['mark-fixed mod-a', ['mark-fixed', 'mod-a']]
    ]) {
      const ok = runCli(PARITY, args, { cwd: repo.dir, env });
      assert.equal(ok.status, 0, `移除清单后 ${label} 应恢复通过: stdout=${ok.stdout} stderr=${ok.stderr}`);
    }
    const stateAfter = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(stateAfter.modules['mod-a'].status, 'FIXED', 'mark-fixed 恢复正常后应将状态更新为 FIXED');
  } finally {
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('parity.mjs dirty-check / next / mark-fixed 在非 git 目录或缺失 git 时均 fail-closed 返回退出码 3', () => {
  const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-parity-nongit-'));
  const repo = initTempGitRepo({
    'old/a.js': 'export const a = 1;\n',
    'src/a.ts': 'export const a = 1;\n'
  });
  const home = makeHome();
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-parity-emptybin-'));
  try {
    writeParityBase(
      repo.dir,
      [{ name: 'mod-a', layer: 1, summary: 'a', oldPaths: ['old/a.js'], newPaths: ['src/a.ts'] }],
      { modules: { 'mod-a': { status: 'FIXING' } } }
    );
    gitIn(repo.dir, ['add', '-A']);
    gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'chore: init parity']);

    const cmds = [
      ['dirty-check', ['dirty-check']],
      ['dirty-check --json', ['dirty-check', '--json']],
      ['next', ['next']],
      ['next --dry-run --json', ['next', '--dry-run', '--json']],
      ['mark-fixed mod-a', ['mark-fixed', 'mod-a']]
    ];

    for (const [label, args] of cmds) {
      const nonGitRes = runCli(PARITY, args, { cwd: nonGit, env: probeEnv(home) });
      assert.equal(nonGitRes.status, 3, `非 git 目录 / ${label} 应退出码 3: stdout=${nonGitRes.stdout} stderr=${nonGitRes.stderr}`);
      assert.match(nonGitRes.stderr, /守卫按失败处理|无法确认清单文件状态/);

      const noGitBinRes = runCli(PARITY, args, { cwd: repo.dir, env: { ...probeEnv(home), PATH: emptyBin } });
      assert.equal(noGitBinRes.status, 3, `缺失 git / ${label} 应退出码 3: stdout=${noGitBinRes.stdout} stderr=${noGitBinRes.stderr}`);
      assert.match(noGitBinRes.stderr, /守卫按失败处理|无法确认清单文件状态/);
    }
  } finally {
    fs.rmSync(emptyBin, { recursive: true, force: true });
    fs.rmSync(nonGit, { recursive: true, force: true });
    repo.cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// T4: assertNeutralityHomeOutsideGitWorktrees 不再打印本机绝对路径
// ---------------------------------------------------------------------------

test('formatNeutralityHomeForDisplay：主目录下缩写为 ~/...，等于主目录返回 ~，主目录外返回 null', () => {
  const homeDir = os.homedir();
  assert.equal(
    formatNeutralityHomeForDisplay(path.join(homeDir, '.frontend-migration-kit')),
    '~/.frontend-migration-kit'
  );
  assert.equal(
    formatNeutralityHomeForDisplay(path.join(homeDir, 'a', 'b')),
    '~/a/b'
  );
  assert.equal(formatNeutralityHomeForDisplay(homeDir), '~');
  const outside = path.join(path.sep, 'nonexistent-fmk-display-root', 'sub');
  assert.equal(formatNeutralityHomeForDisplay(outside), null);
  assert.equal(formatNeutralityHomeForDisplay(''), '');
});

test('FMK_NEUTRALITY_HOME 落在主目录外的 git 仓库内：报错不含任何本机绝对路径或用户目录前缀', () => {
  const { repo } = withLegacyRepo();
  const insideHome = path.join(repo.dir, 'nested-terms');
  const altHome = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-alt-home-'));
  const personalPrefixes = [
    ['', 'Users', ''].join('/'),
    ['', 'home', ''].join('/'),
    ['C:', 'Users', ''].join('\\')
  ];
  try {
    const env = isInsideOrEqual(insideHome, os.homedir())
      ? { ...probeEnv(insideHome), HOME: altHome, USERPROFILE: altHome }
      : probeEnv(insideHome);
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], {
      cwd: repo.dir,
      env
    });
    assert.equal(res.status, 2, '应以退出码 2 拒绝: ' + res.stdout + res.stderr);
    assert.ok(res.stderr.includes('FMK_NEUTRALITY_HOME 指向的目录'), '应使用不泄露路径的占位描述: ' + res.stderr);
    assert.ok(res.stderr.includes('清单目录不得位于任何 git 仓库工作树内'), '应说明清单目录不得位于任何 git 仓库工作树内: ' + res.stderr);
    assert.ok(res.stderr.includes('移出'), '应提示移出 git 仓库工作树: ' + res.stderr);

    for (const forbidden of [
      insideHome,
      resolveRealPath(insideHome),
      repo.dir,
      resolveRealPath(repo.dir),
      os.homedir(),
      ...personalPrefixes
    ]) {
      assert.ok(!res.stderr.includes(forbidden), `stderr 不得包含 ${forbidden}: ${res.stderr}`);
    }
    assert.equal(fs.existsSync(insideHome), false, '不得创建目录');
    assert.equal(fs.existsSync(path.join(repo.dir, TERMS_FILE)), false, '不得写入清单文件');
    assert.equal(fs.existsSync(path.join(repo.dir, STATE_FILE)), false, '不得写入 state 文件');
  } finally {
    fs.rmSync(altHome, { recursive: true, force: true });
    repo.cleanup();
  }
});

test('FMK_NEUTRALITY_HOME 落在主目录下 git 仓库内：报错缩写为 ~/... 且不含真实主目录绝对路径', () => {
  const { repo } = withLegacyRepo();
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-fake-home-'));
  const repoInFakeHome = path.join(fakeHome, 'my-repo');
  const targetHome = path.join(repoInFakeHome, 'nested-terms');
  const personalPrefixes = [
    ['', 'Users', ''].join('/'),
    ['', 'home', ''].join('/'),
    ['C:', 'Users', ''].join('\\')
  ];
  try {
    fs.mkdirSync(repoInFakeHome, { recursive: true });
    gitIn(repoInFakeHome, ['init', '-q']);
    const res = runCli(MIGRATE, ['probe-legacy', '--dir', 'legacy-app'], {
      cwd: repo.dir,
      env: { ...probeEnv(targetHome), HOME: fakeHome, USERPROFILE: fakeHome }
    });
    assert.equal(res.status, 2, '应以退出码 2 拒绝: ' + res.stdout + res.stderr);
    assert.ok(res.stderr.includes('~/my-repo/nested-terms'), 'stderr 应展示缩写路径 ~/my-repo/nested-terms: ' + res.stderr);
    assert.ok(res.stderr.includes('清单目录不得位于任何 git 仓库工作树内'), '应说明清单目录不得位于任何 git 仓库工作树内: ' + res.stderr);

    for (const forbidden of [
      fakeHome,
      resolveRealPath(fakeHome),
      targetHome,
      resolveRealPath(targetHome),
      ...personalPrefixes
    ]) {
      assert.ok(!res.stderr.includes(forbidden), `stderr 不得包含 ${forbidden}: ${res.stderr}`);
    }
    assert.equal(fs.existsSync(targetHome), false, '不得创建目录');
    assert.equal(fs.existsSync(path.join(repoInFakeHome, TERMS_FILE)), false, '不得写入清单文件');
    assert.equal(fs.existsSync(path.join(repoInFakeHome, STATE_FILE)), false, '不得写入 state 文件');
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    repo.cleanup();
  }
});

// ---------------------------------------------------------------------------
// T5: findNeutralityTermsLeaks 按规范化路径去重
// ---------------------------------------------------------------------------

function countOccurrences(text, needle) {
  return String(text || '').split(needle).length - 1;
}

function withTempHomeEnv(home, fn) {
  const saved = process.env.FMK_NEUTRALITY_HOME;
  process.env.FMK_NEUTRALITY_HOME = home;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.FMK_NEUTRALITY_HOME;
    else process.env.FMK_NEUTRALITY_HOME = saved;
  }
}

test('findNeutralityTermsLeaks 对同一清单文件去重并合并 sources/where，guard-commit stderr 仅打印一次', () => {
  // 用例 1：新建未跟踪清单文件并 git add -f
  {
    const repo = initTempGitRepo({ 'src/a.js': 'export const a = 1;\n' });
    const home = makeHome();
    try {
      fs.writeFileSync(path.join(repo.dir, TERMS_FILE), JSON.stringify(['fictitiouscorp']) + '\n', 'utf8');
      gitIn(repo.dir, ['add', '-f', TERMS_FILE]);

      const leaks = withTempHomeEnv(home, () => findNeutralityTermsLeaks(repo.dir));
      assert.equal(leaks.length, 1, `期望仅 1 条去重结果，实际: ${JSON.stringify(leaks)}`);
      assert.equal(leaks[0].path, TERMS_FILE);
      assert.deepEqual(leaks[0].sources, ['tracked', 'staged', 'worktree']);
      assert.equal(leaks[0].where, 'tracked/staged/worktree');

      const res = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env: probeEnv(home) });
      assert.equal(res.status, 2, `期望退出码 2: stdout=${res.stdout} stderr=${res.stderr}`);
      assert.equal(
        countOccurrences(res.stderr, TERMS_FILE),
        1,
        `stderr 中 ${TERMS_FILE} 应恰好出现 1 次: ${res.stderr}`
      );
    } finally {
      repo.cleanup();
      fs.rmSync(home, { recursive: true, force: true });
    }
  }

  // 用例 2：已提交 + 修改后暂存 + 工作区继续修改（tracked/staged/worktree 同时命中）
  {
    const repo = initTempGitRepo({ 'src/a.js': 'export const a = 1;\n' });
    const home = makeHome();
    try {
      const target = path.join(repo.dir, TERMS_FILE);
      fs.writeFileSync(target, JSON.stringify(['v1']) + '\n', 'utf8');
      gitIn(repo.dir, ['add', '-f', TERMS_FILE]);
      gitIn(repo.dir, ['commit', '-q', '--no-verify', '-m', 'chore: commit terms']);

      fs.writeFileSync(target, JSON.stringify(['v2']) + '\n', 'utf8');
      gitIn(repo.dir, ['add', '-f', TERMS_FILE]);
      fs.writeFileSync(target, JSON.stringify(['v3']) + '\n', 'utf8');

      const leaks = withTempHomeEnv(home, () => findNeutralityTermsLeaks(repo.dir));
      assert.equal(leaks.length, 1, `期望仅 1 条去重结果，实际: ${JSON.stringify(leaks)}`);
      assert.deepEqual(leaks[0].sources, ['tracked', 'staged', 'worktree']);
      assert.equal(leaks[0].where, 'tracked/staged/worktree');

      const res = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env: probeEnv(home) });
      assert.equal(res.status, 2, `期望退出码 2: stdout=${res.stdout} stderr=${res.stderr}`);
      assert.equal(
        countOccurrences(res.stderr, TERMS_FILE),
        1,
        `stderr 中 ${TERMS_FILE} 应恰好出现 1 次: ${res.stderr}`
      );
    } finally {
      repo.cleanup();
      fs.rmSync(home, { recursive: true, force: true });
    }
  }

  // 用例 3：两个不同清单文件同时泄露（.neutrality-terms.local.json 暂存 + neutrality-terms.json 工作区未跟踪）
  {
    const repo = initTempGitRepo({ 'src/a.js': 'export const a = 1;\n' });
    const home = makeHome();
    try {
      fs.writeFileSync(path.join(repo.dir, LOCAL_TERMS_FILE), JSON.stringify(['local']) + '\n', 'utf8');
      gitIn(repo.dir, ['add', '-f', LOCAL_TERMS_FILE]);
      fs.writeFileSync(path.join(repo.dir, TERMS_FILE), JSON.stringify(['machine']) + '\n', 'utf8');

      const leaks = withTempHomeEnv(home, () => findNeutralityTermsLeaks(repo.dir));
      assert.equal(leaks.length, 2, `期望 2 条去重结果，实际: ${JSON.stringify(leaks)}`);

      const res = runCli(MIGRATE, ['guard-commit'], { cwd: repo.dir, env: probeEnv(home) });
      assert.equal(res.status, 2, `期望退出码 2: stdout=${res.stdout} stderr=${res.stderr}`);
      assert.equal(
        countOccurrences(res.stderr, LOCAL_TERMS_FILE),
        1,
        `stderr 中 ${LOCAL_TERMS_FILE} 应恰好出现 1 次: ${res.stderr}`
      );
      assert.equal(
        countOccurrences(res.stderr, TERMS_FILE),
        1,
        `stderr 中 ${TERMS_FILE} 应恰好出现 1 次: ${res.stderr}`
      );
    } finally {
      repo.cleanup();
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
});
