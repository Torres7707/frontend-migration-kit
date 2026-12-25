#!/usr/bin/env node
/**
 * frontend-migration-kit orchestrator CLI (migrate.mjs)
 * Dual-source exemplar-driven migration planner & wave scheduler (zero third-party deps).
 *
 * Subcommands:
 *   probe-exemplar --dir <path> [--extra <p2>] [--json]
 *   probe-legacy [--dir ../legacy-ref] [--json]
 *   plan [--mode strict-parity|spec-guided] [--strategy auto|parallel-branch|in-place] [--json]
 *   bootstrap-done
 *   codemod <module> [--force]
 *   wave-next [--json]
 *   start-migrate <module>
 *   mark-migrated <module> [--new-paths a,b]
 *   status
 *   report
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  CWD,
  MIGRATE_DIR,
  PARITY_DIR,
  ensureDir,
  readJson,
  writeJson,
  appendJsonl,
  readJsonl,
  detectCommitConvention,
  getDirtyWorkspaceFiles
} from './lib/fs-git.mjs';
import { probeExemplar } from './lib/exemplar-prober.mjs';
import { probeLegacy } from './lib/legacy-prober.mjs';
import { generateBlueprint } from './lib/blueprint.mjs';
import { runModuleCodemod } from './lib/codemod.mjs';

const EXEMPLAR_PATH = path.join(MIGRATE_DIR, 'exemplar-profile.json');
const LEGACY_PATH = path.join(MIGRATE_DIR, 'legacy-profile.json');
const BLUEPRINT_PATH = path.join(MIGRATE_DIR, 'migration-blueprint.json');
const STATE_PATH = path.join(MIGRATE_DIR, 'state.json');
const HISTORY_PATH = path.join(MIGRATE_DIR, 'history.jsonl');
const SUMMARY_PATH = path.join(MIGRATE_DIR, 'SUMMARY.md');

const BOOLEAN_FLAGS = new Set(['json', 'force']);
const VALUE_FLAGS = new Set(['dir', 'extra', 'mode', 'strategy', 'new-paths']);

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const raw = a.slice(2);
      const eq = raw.indexOf('=');
      if (eq !== -1) flags[raw.slice(0, eq)] = raw.slice(eq + 1);
      else if (BOOLEAN_FLAGS.has(raw)) flags[raw] = true;
      else if (VALUE_FLAGS.has(raw)) flags[raw] = i + 1 < argv.length ? argv[++i] : '';
      else flags[raw] = true;
    } else {
      positional.push(a);
    }
  }
  return { cmd: positional[0], arg1: positional[1], flags };
}

function syncParityBridge(blueprint, exemplar) {
  ensureDir(PARITY_DIR);
  const legacySrc = `${blueprint.legacyDir.replace(/\/$/, '')}/${blueprint.legacySourceRoot}`.replace(/\/\.$/, '');
  const parityConfigPath = path.join(PARITY_DIR, 'config.json');
  const existingCfg = readJson(parityConfigPath, {});
  writeJson(parityConfigPath, {
    ...existingCfg,
    legacyRoot: legacySrc,
    newRoot: 'src',
    unitTest: exemplar?.stack?.unitTest || existingCfg.unitTest || { framework: 'none', runCmd: null },
    buildCmd: exemplar?.stack?.buildCmd || existingCfg.buildCmd || null,
    typecheckCmd: exemplar?.stack?.typecheckCmd || existingCfg.typecheckCmd || null
  });

  const rulesPath = path.join(PARITY_DIR, 'project-rules.json');
  if (!fs.existsSync(rulesPath)) {
    writeJson(rulesPath, {
      adapted: true,
      apiUrlRegex: '^(\\/api\\/|\\/v\\d+\\/|https?:\\/\\/)',
      httpCalleeRegex: '^(axios|fetch|request|http|service|\\$http)(\\.(get|post|put|delete|patch))?$|\\.(post|put|delete|patch)$',
      uiFeedbackCalleeRegex: '^(message|notification|toast|Modal)\\.(error|warn|warning|success|info|confirm)$|^(alert|confirm)$',
      stripUrlPrefixes: [],
      authRoutePatterns: ['/login', '/signin', '/oauth', '/callback', '/auth/callback', '/sso']
    });
  }

  const parityModsPath = path.join(PARITY_DIR, 'modules.json');
  const existingMods = readJson(parityModsPath, { modules: [], deprecatedOldFiles: [], ignoredNewFiles: [] });
  const byName = new Map((existingMods.modules || []).map((m) => [m.name, m]));
  for (const w of blueprint.waves || []) {
    const validNew = (w.newPaths || []).filter((p) => fs.existsSync(path.resolve(CWD, p)));
    if (!byName.has(w.name)) {
      byName.set(w.name, {
        name: w.name,
        layer: w.layer,
        summary: w.summary,
        oldPaths: w.oldPaths,
        newPaths: validNew.length > 0 ? validNew : w.newPaths
      });
    } else if (validNew.length > 0) {
      byName.get(w.name).newPaths = validNew;
    }
  }
  writeJson(parityModsPath, {
    ...existingMods,
    modules: [...byName.values()]
  });
}

function generateMigrationSummary() {
  const blueprint = readJson(BLUEPRINT_PATH, { waves: [], route: '-', strategy: '-', mode: '-', cycles: [], riskyLegacyPackages: [] });
  const state = readJson(STATE_PATH, { bootstrapStatus: 'PENDING', modules: {} });
  const parityState = readJson(path.join(PARITY_DIR, 'state.json'), { modules: {} });
  const history = readJsonl(HISTORY_PATH);

  const counts = { PENDING: 0, MIGRATING: 0, MIGRATED: 0, VERIFIED: 0, BLOCKED: 0 };
  const rows = (blueprint.waves || []).map((w, i) => {
    const ms = state.modules?.[w.name]?.status || 'PENDING';
    const ps = parityState.modules?.[w.name]?.status || '-';
    const effective = ps === 'VERIFIED' ? 'VERIFIED' : ps === 'BLOCKED' ? 'BLOCKED' : ms;
    counts[effective] = (counts[effective] || 0) + 1;
    return `| ${i + 1} | W${w.wave} | \`${w.name}\` | ${ms} | ${ps} | ${w.oldPaths.length} |`;
  });

  const md = [
    '# 双源驱动前端迁移总览报告（SUMMARY）',
    '',
    `- 生成时间：\`${new Date().toISOString()}\``,
    `- 迁移路线：\`${blueprint.route}\` | 策略：\`${blueprint.strategy}\` | 模式：\`${blueprint.mode}\``,
    `- 底座状态：**${state.bootstrapStatus}** | 循环依赖：${(blueprint.cycles || []).length} 处 | 风险老包：${(blueprint.riskyLegacyPackages || []).length} 项`,
    `- 模块进度：**VERIFIED ${counts.VERIFIED || 0}** / MIGRATED ${counts.MIGRATED || 0} / MIGRATING ${counts.MIGRATING || 0} / PENDING ${counts.PENDING || 0} / BLOCKED ${counts.BLOCKED || 0}（共 ${(blueprint.waves || []).length} 模块）`,
    '',
    '| # | Wave | 模块名 | 迁移状态 | 对账状态 (parity) | 老文件数 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...(rows.length ? rows : ['| - | - | 暂无模块 | - | - | - |']),
    '',
    '## 最近迁移事件（最近 20 条，全量见 `.migrate/history.jsonl`）',
    ...(history.slice(-20).map((e) => {
      const { ts, action, ...rest } = e;
      return `- \`${ts}\` **${action}** ${JSON.stringify(rest)}`;
    }))
  ];
  ensureDir(MIGRATE_DIR);
  fs.writeFileSync(SUMMARY_PATH, md.join('\n') + '\n', 'utf8');
  return SUMMARY_PATH;
}

function requireBlueprintModule(modName) {
  const blueprint = readJson(BLUEPRINT_PATH, { waves: [] });
  const mod = (blueprint.waves || []).find((w) => w.name === modName);
  if (!mod) {
    console.error(`❌ 在 .migrate/migration-blueprint.json 中未找到模块: ${modName}`);
    process.exit(1);
  }
  return { blueprint, mod };
}

function computeWaveNext() {
  if (!fs.existsSync(EXEMPLAR_PATH)) {
    return { action: 'RUN_PROBE_EXEMPLAR', message: '尚未探测标杆新项目，请先运行 /migrate-probe-exemplar 或 migrate.mjs probe-exemplar --dir <标杆目录>。' };
  }
  if (!fs.existsSync(LEGACY_PATH)) {
    return { action: 'RUN_PROBE_LEGACY', message: '尚未探测老项目，请先运行 /migrate-probe-legacy 或 migrate.mjs probe-legacy --dir ../legacy-ref。' };
  }
  if (!fs.existsSync(BLUEPRINT_PATH)) {
    return { action: 'RUN_PLAN', message: '尚未生成双源迁移蓝图，请先运行 /migrate-plan 或 migrate.mjs plan。' };
  }

  const dirty = getDirtyWorkspaceFiles();
  const state = readJson(STATE_PATH, { bootstrapStatus: 'PENDING', modules: {} });
  const blueprint = readJson(BLUEPRINT_PATH, { waves: [] });
  const exemplar = readJson(EXEMPLAR_PATH, {});
  const parityState = readJson(path.join(PARITY_DIR, 'state.json'), { modules: {} });

  if (dirty.length > 0) {
    const migratingName = Object.keys(state.modules || {}).find((k) => state.modules[k]?.status === 'MIGRATING');
    return {
      action: 'DIRTY_WORKSPACE_ALERT',
      activeMigratingModule: migratingName || null,
      dirtyFiles: dirty.map((d) => `${d.status} ${d.path}`),
      message: `工作区存在未提交改动 (${dirty.length} 个文件)，请先审阅提交或清理后再继续迁移波次。`
    };
  }

  if (state.bootstrapStatus !== 'DONE') {
    return {
      action: 'RUN_BOOTSTRAP',
      route: blueprint.route,
      strategy: blueprint.strategy,
      exemplarDir: blueprint.exemplarDir,
      inheritedAiAssets: blueprint.inheritedAiAssets || [],
      referenceDoc: '.github/skills/migrate-execute/references/worker-bootstrap.md',
      message: `请按标杆画像搭好最小可编译新底座（typecheck + test + build 全绿）并调用 migrate.mjs bootstrap-done。`
    };
  }

  const commitConvention = detectCommitConvention();
  for (const w of blueprint.waves || []) {
    const ms = state.modules?.[w.name]?.status || 'PENDING';
    const ps = parityState.modules?.[w.name]?.status || null;
    if (ps === 'VERIFIED' || ps === 'BLOCKED') continue;
    if (ms === 'MIGRATED' || ps === 'AUDITING' || ps === 'AUDITED' || ps === 'FIXING' || ps === 'FIXED' || ps === 'REOPENED') {
      return {
        action: 'RUN_PARITY_VERIFY',
        wave: w.wave,
        layer: w.layer,
        module: w,
        parityStatus: ps || 'PENDING',
        message: `[Wave ${w.wave}] 模块 [${w.name}] 已完成迁移，请调用 parity.mjs 执行 AST 对账 + 修复 + 独立裁判交叉复审封板。`
      };
    }
    if (ms === 'PENDING' || ms === 'MIGRATING') {
      return {
        action: 'RUN_MIGRATE_MODULE',
        wave: w.wave,
        layer: w.layer,
        module: w,
        exemplarGoldenSnippets: exemplar.goldenSnippets || {},
        adapterReferences: blueprint.adapterReferences || [],
        hasCommitMsgHook: commitConvention.hasCommitMsgHook,
        recentCommitSubjects: commitConvention.recentCommitSubjects,
        referenceDoc: '.github/skills/migrate-execute/references/worker-migrate.md',
        message: `[Wave ${w.wave}] 按标杆样板与蓝图迁移模块 [${w.name}]（可 Codemod: ${w.codemodEligible ? '是' : '否'}），完成后立即接 parity 验收。`
      };
    }
  }

  generateMigrationSummary();
  return {
    action: 'ALL_MIGRATED',
    totalModules: (blueprint.waves || []).length,
    summaryReport: '.migrate/SUMMARY.md',
    message: '🎉 全部波次迁移与对账均已推进完毕！下一步可运行 /parity-unblock（如有阻塞）与 /parity-preflight 提测前终检。'
  };
}

const { cmd, arg1, flags } = parseArgs(process.argv.slice(2));

switch (cmd) {
  case 'probe-exemplar': {
    if (!flags.dir) {
      console.error('用法: migrate.mjs probe-exemplar --dir <标杆新项目路径> [--extra <补充范本路径>] [--json]');
      process.exit(1);
    }
    const extraDirs = typeof flags.extra === 'string' ? flags.extra.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const profile = probeExemplar({ primaryDir: flags.dir, extraDirs });
    if (flags.json) console.log(JSON.stringify(profile, null, 2));
    else {
      console.log(`✅ 标杆新项目探测完成 -> .migrate/exemplar-profile.json & .migrate/exemplar-playbook.md`);
      console.log(`   技术栈: ${profile.stack.framework} | 构建: ${profile.stack.bundler} | 单测: ${profile.stack.unitTest.framework} | 标签前缀: ${profile.stack.customElementTagPrefix || '无'}`);
    }
    break;
  }
  case 'probe-legacy': {
    const { profile } = probeLegacy({ legacyDir: flags.dir || '../legacy-ref' });
    if (flags.json) console.log(JSON.stringify(profile, null, 2));
    else {
      console.log(`✅ 老项目探测与依赖 DAG 生成完成 -> .migrate/legacy-profile.json & .migrate/legacy-summary.md`);
      console.log(`   技术栈: ${profile.stack.framework} | 文件: ${profile.summary.totalFiles} | 模块: ${profile.summary.totalModules} | 循环依赖: ${profile.summary.cyclesCount}`);
    }
    break;
  }
  case 'plan': {
    const blueprint = generateBlueprint({ mode: flags.mode || 'strict-parity', strategy: flags.strategy || 'auto' });
    if (flags.json) console.log(JSON.stringify(blueprint, null, 2));
    else {
      console.log(`✅ 双源迁移蓝图已生成 -> .migrate/migration-blueprint.md`);
      console.log(`   路线: ${blueprint.route} | 策略: ${blueprint.strategy} | 波次模块: ${blueprint.waves.length} | 风险老包: ${blueprint.riskyLegacyPackages.length}`);
    }
    break;
  }
  case 'bootstrap-done': {
    const blueprint = readJson(BLUEPRINT_PATH, null);
    const exemplar = readJson(EXEMPLAR_PATH, null);
    if (!blueprint) {
      console.error('❌ 未找到 .migrate/migration-blueprint.json。');
      process.exit(1);
    }
    const dirty = getDirtyWorkspaceFiles();
    if (dirty.length > 0) {
      console.error(`❌ 底座仍有未提交文件，请先提交全绿底座后再调用 bootstrap-done:`);
      for (const d of dirty) console.error(`   - ${d.status} ${d.path}`);
      process.exit(2);
    }
    const state = readJson(STATE_PATH, { modules: {} });
    state.bootstrapStatus = 'DONE';
    state.bootstrapCompletedAt = new Date().toISOString();
    writeJson(STATE_PATH, state);
    syncParityBridge(blueprint, exemplar);
    appendJsonl(HISTORY_PATH, 'BOOTSTRAP_DONE', { route: blueprint.route, strategy: blueprint.strategy });
    console.log('✅ 新底座已登记 DONE，并已自动桥接生成 .parity/config.json 与 .parity/modules.json！');
    break;
  }
  case 'codemod': {
    if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
    const { blueprint, mod } = requireBlueprintModule(arg1);
    const legacySrc = `${blueprint.legacyDir.replace(/\/$/, '')}/${blueprint.legacySourceRoot}`;
    const res = runModuleCodemod(mod, { legacyRoot: legacySrc, force: Boolean(flags.force) });
    appendJsonl(HISTORY_PATH, 'CODEMOD_RUN', { module: arg1, migrated: res.migratedFiles.length, skipped: res.skippedFiles.length, requiresAi: res.requiresAiFiles.length });
    console.log(`✅ [${arg1}] Codemod 预处理完成: 自动搬运 ${res.migratedFiles.length} 个纯逻辑文件 | 跳过已存在 ${res.skippedFiles.length} 个 | 需 AI 语义迁移 ${res.requiresAiFiles.length} 个`);
    if (res.migratedFiles.length) console.log(JSON.stringify(res.migratedFiles, null, 2));
    break;
  }
  case 'wave-next': {
    const next = computeWaveNext();
    if (flags.json) console.log(JSON.stringify(next, null, 2));
    else {
      console.log(`▶️ 下一步迁移指令: ${next.action}`);
      console.log(`   说明: ${next.message}`);
      if (next.module) console.log(`   模块: ${next.module.name} (Wave ${next.module.wave})`);
    }
    break;
  }
  case 'start-migrate': {
    if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
    const { mod } = requireBlueprintModule(arg1);
    const state = readJson(STATE_PATH, { modules: {} });
    state.modules[arg1] = { ...(state.modules[arg1] || {}), status: 'MIGRATING', wave: mod.wave, layer: mod.layer, startedAt: new Date().toISOString() };
    writeJson(STATE_PATH, state);
    console.log(`🚧 [${arg1}] 已标记为 MIGRATING (Wave ${mod.wave})`);
    break;
  }
  case 'mark-migrated': {
    if (!arg1) { console.error('缺少 <module>'); process.exit(1); }
    const { blueprint, mod } = requireBlueprintModule(arg1);
    const dirty = getDirtyWorkspaceFiles();
    if (dirty.length > 0) {
      console.error('❌ 工作区仍有未提交改动，请先过门禁并原子 commit 后再调用 mark-migrated:');
      for (const d of dirty) console.error(`   - ${d.status} ${d.path}`);
      process.exit(2);
    }
    if (typeof flags['new-paths'] === 'string' && flags['new-paths'].trim()) {
      mod.newPaths = flags['new-paths'].split(',').map((s) => s.trim()).filter(Boolean);
      writeJson(BLUEPRINT_PATH, blueprint);
    }
    const state = readJson(STATE_PATH, { modules: {} });
    state.modules[arg1] = { ...(state.modules[arg1] || {}), status: 'MIGRATED', migratedAt: new Date().toISOString() };
    writeJson(STATE_PATH, state);
    const exemplar = readJson(EXEMPLAR_PATH, {});
    syncParityBridge(blueprint, exemplar);
    appendJsonl(HISTORY_PATH, 'MODULE_MIGRATED', { module: arg1, wave: mod.wave, newPaths: mod.newPaths });
    console.log(`✅ [${arg1}] 已标记为 MIGRATED，并已同步至 .parity/modules.json，下一步进入 parity 校验！`);
    break;
  }
  case 'status': {
    const bp = readJson(BLUEPRINT_PATH, { waves: [] });
    const st = readJson(STATE_PATH, { bootstrapStatus: 'PENDING', modules: {} });
    console.log(`📊 迁移波次看板 | 路线: ${bp.route || '-'} | 底座: ${st.bootstrapStatus}`);
    for (const w of [0, 1, 2, 3, 4]) {
      const mods = (bp.waves || []).filter((m) => m.wave === w);
      const counts = {};
      for (const m of mods) {
        const s = st.modules?.[m.name]?.status || 'PENDING';
        counts[s] = (counts[s] || 0) + 1;
      }
      console.log(`- Wave ${w}（${mods.length} 模块）: ${Object.entries(counts).map(([k, v]) => `${k}:${v}`).join(' | ') || '无'}`);
    }
    break;
  }
  case 'report': {
    const out = generateMigrationSummary();
    console.log(`✅ 迁移总览报告已生成: ${out}`);
    break;
  }
  default:
    console.log('用法: node .github/skills/migrate-core/scripts/migrate.mjs <probe-exemplar|probe-legacy|plan|bootstrap-done|codemod|wave-next|start-migrate|mark-migrated|status|report>');
    process.exit(cmd ? 1 : 0);
}
