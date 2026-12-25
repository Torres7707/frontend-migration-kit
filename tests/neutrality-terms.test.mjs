import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { initTempGitRepo, runCli } from './helpers/test-env.mjs';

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
