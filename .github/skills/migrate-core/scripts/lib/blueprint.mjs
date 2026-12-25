import fs from 'node:fs';
import path from 'node:path';
import {
  MIGRATE_DIR,
  ensureDir,
  readJson,
  writeJson,
  appendJsonl
} from './fs-git.mjs';

const KNOWN_DEP_REPLACEMENTS = [
  { legacyRe: /^webpack$/, match: (e) => e.bundler, reason: '构建工具升级/替换' },
  { legacyRe: /^redux$|^react-redux$|^vuex$/, match: (e) => e.stateLib, reason: '状态管理对齐标杆项目' },
  { legacyRe: /^vue-router$|^react-router(-dom)?$/, match: (e) => e.routerLib, reason: '路由库对齐标杆项目' },
  { legacyRe: /^moment$/, match: (e) => (e.dependencies?.dayjs ? 'dayjs' : e.dependencies?.['date-fns'] ? 'date-fns' : 'dayjs'), reason: '轻量时间库替代' },
  { legacyRe: /^enzyme$|^@vue\/test-utils$/, match: (e) => e.unitTest.framework, reason: '单测框架对齐标杆项目' },
  { legacyRe: /^element-ui$|^antd$|^ant-design-vue$/, match: (e) => (e.customElementTagPrefix ? `${e.customElementTagPrefix}* (标杆组件库)` : 'NEEDS_DECISION'), reason: 'UI 组件库迁移/替换' }
];

function majorVersion(verStr) {
  if (!verStr) return null;
  const m = String(verStr).match(/(\d+)/);
  return m ? Number(m[1]) : null;
}

function resolveAdapterDocs(legacyFramework, targetFramework) {
  const docs = new Set();
  for (const fw of [legacyFramework, targetFramework]) {
    if (fw === 'react') docs.add('.github/skills/migrate-core/references/adapters-react.md');
    if (fw === 'vue') docs.add('.github/skills/migrate-core/references/adapters-vue.md');
    if (fw === 'openwc') docs.add('.github/skills/migrate-core/references/adapters-openwc.md');
  }
  return [...docs];
}

function proposeTargetPath(oldFileRel, targetFramework, legacySrcRoot) {
  const norm = oldFileRel.split(path.sep).join('/');
  const idx = norm.indexOf(`${legacySrcRoot}/`);
  let sub = idx !== -1 ? norm.slice(idx + legacySrcRoot.length + 1) : path.basename(norm);
  const ext = path.extname(sub).toLowerCase();
  const baseNoExt = sub.slice(0, sub.length - ext.length);
  if (targetFramework === 'openwc' && ['.vue', '.jsx', '.tsx'].includes(ext)) {
    sub = `${baseNoExt}.ts`;
  } else if (targetFramework === 'react' && ['.vue', '.js', '.jsx'].includes(ext)) {
    sub = `${baseNoExt}.tsx`;
  } else if (targetFramework === 'vue' && ['.jsx', '.tsx'].includes(ext)) {
    sub = `${baseNoExt}.vue`;
  }
  return `src/${sub}`;
}

export function generateBlueprint({ mode = 'strict-parity', strategy = 'auto' } = {}) {
  const exemplar = readJson(path.join(MIGRATE_DIR, 'exemplar-profile.json'), null);
  const legacy = readJson(path.join(MIGRATE_DIR, 'legacy-profile.json'), null);
  const dag = readJson(path.join(MIGRATE_DIR, 'dependency-dag.json'), null);

  if (!exemplar || !legacy || !dag) {
    console.error('❌ 请先运行 probe-exemplar 与 probe-legacy 生成双源画像后再执行 plan。');
    process.exit(1);
  }

  const lFw = legacy.stack.framework;
  const eFw = exemplar.stack.framework;
  const route = `${lFw} -> ${eFw}`;

  let resolvedStrategy = strategy;
  if (resolvedStrategy === 'auto') {
    const lMaj = majorVersion(legacy.stack.frameworkVersion);
    const eMaj = majorVersion(exemplar.stack.frameworkVersion);
    const bigJump = lFw !== eFw || (lMaj !== null && eMaj !== null && eMaj - lMaj >= 2);
    resolvedStrategy = bigJump ? 'parallel-branch' : 'in-place';
  }

  const exemplarDeps = exemplar.stack.dependencies || {};
  const legacyDeps = legacy.stack.dependencies || {};
  const dependencyMap = [];
  const riskyLegacyPackages = [];

  for (const [depName, depVer] of Object.entries(legacyDeps)) {
    if (exemplarDeps[depName]) {
      dependencyMap.push({ legacy: depName, legacyVersion: depVer, target: depName, targetVersion: exemplarDeps[depName], status: 'KEEP_OR_ALIGN' });
      continue;
    }
    const rule = KNOWN_DEP_REPLACEMENTS.find((r) => r.legacyRe.test(depName));
    if (rule) {
      const target = rule.match(exemplar.stack);
      dependencyMap.push({ legacy: depName, legacyVersion: depVer, target, reason: rule.reason, status: target === 'NEEDS_DECISION' ? 'NEEDS_DECISION' : 'REPLACE' });
      if (target === 'NEEDS_DECISION') {
        riskyLegacyPackages.push({ name: depName, version: depVer, reason: `${rule.reason}（标杆项目未检出对应依赖，需一次性拍板替代方案）` });
      }
      continue;
    }
    if (!/^@types\//.test(depName) && !/^(babel-|eslint|prettier|postcss|autoprefixer)/.test(depName)) {
      riskyLegacyPackages.push({ name: depName, version: depVer, reason: '老项目独有依赖，标杆新项目未安装（需确认继续沿用、替换或移除）' });
    }
  }

  // Build component reuse map against exemplar custom element tags
  const knownTags = exemplar.stack.knownCustomTags || [];
  const componentReuseMap = (dag.sharedComponentCandidates || []).map((c) => {
    const norm = c.basename.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matchedTag = knownTags.find((t) => {
      const tNorm = t.toLowerCase().replace(/[^a-z0-9]/g, '');
      return norm.length >= 3 && (tNorm.endsWith(norm) || tNorm.includes(norm));
    });
    return {
      legacyFile: c.file,
      legacyComponent: c.basename,
      importedByCount: c.importedByCount,
      suggestedTargetTag: matchedTag || null,
      decision: matchedTag ? 'REUSE_EXEMPLAR_COMPONENT' : 'MIGRATE_IN_WAVE_3'
    };
  });

  const adapterReferences = resolveAdapterDocs(lFw, eFw);
  const legacyDirPrefix = legacy.legacyDir.replace(/\/$/, '');
  const waves = dag.waveOrder.map((m) => {
    const oldPaths = m.files.map((f) => `${legacyDirPrefix}/${f}`);
    const newPaths = m.files.map((f) => proposeTargetPath(f, eFw, legacy.sourceRoot));
    return {
      name: m.name,
      wave: m.wave,
      layer: m.layer,
      summary: `Wave ${m.wave} · ${m.files.length} 个文件 (${m.loc} LOC)`,
      oldPaths,
      newPaths,
      dependsOn: m.dependsOn,
      codemodEligible: m.codemodEligible,
      status: 'PENDING'
    };
  });

  const blueprint = {
    createdAt: new Date().toISOString(),
    route,
    mode,
    strategy: resolvedStrategy,
    exemplarDir: exemplar.primaryDir,
    legacyDir: legacy.legacyDir,
    legacySourceRoot: legacy.sourceRoot,
    adapterReferences,
    inheritedAiAssets: exemplar.stack.existingAiAssets || [],
    dependencyMap,
    riskyLegacyPackages,
    cycles: dag.cycles || [],
    componentReuseMap,
    waves
  };

  ensureDir(MIGRATE_DIR);
  writeJson(path.join(MIGRATE_DIR, 'migration-blueprint.json'), blueprint);

  const statePath = path.join(MIGRATE_DIR, 'state.json');
  const existingState = readJson(statePath, {});
  const nextModules = {};
  for (const w of waves) {
    nextModules[w.name] = existingState.modules?.[w.name] || { status: 'PENDING', wave: w.wave, layer: w.layer };
  }
  writeJson(statePath, {
    bootstrapStatus: existingState.bootstrapStatus || 'PENDING',
    route,
    strategy: resolvedStrategy,
    mode,
    modules: nextModules
  });

  const md = [
    '# 双源迁移蓝图合同（Migration Blueprint）',
    '',
    `- 迁移路线：**\`${route}\`** | 策略：**\`${resolvedStrategy}\`** | 模式：**\`${mode}\`**`,
    `- 标杆范本：\`${exemplar.primaryDir}\`（\`${eFw}\`, \`${exemplar.stack.bundler}\`, \`${exemplar.stack.unitTest.framework}\`）`,
    `- 老项目基准：\`${legacy.legacyDir}\`（\`${lFw}\`, ${dag.totalFiles} 文件, ${dag.totalModules} 模块）`,
    `- 适配器手册：${adapterReferences.map((r) => `\`${r}\``).join(', ') || '无'}`,
    `- 可继承标杆 AI 资产：${blueprint.inheritedAiAssets.length ? blueprint.inheritedAiAssets.map((a) => `\`${a}\``).join(', ') : '无'}`,
    '',
    `## 一、依赖替换与风险老包（需一次性拍板 ${riskyLegacyPackages.length} 项）`,
    ...(dependencyMap.length
      ? dependencyMap.slice(0, 30).map((d) => `- \`${d.legacy}\` (${d.legacyVersion}) → **\`${d.target}\`** (${d.status})`)
      : ['- 无直接命中映射']),
    '',
    '### 高风险/独有老包清单',
    ...(riskyLegacyPackages.length
      ? riskyLegacyPackages.map((p) => `- ⚠️ \`${p.name}\` (${p.version})：${p.reason}`)
      : ['- 无']),
    '',
    `## 二、高频公共组件复用映射（${componentReuseMap.length} 项）`,
    ...(componentReuseMap.length
      ? componentReuseMap.slice(0, 20).map((c) => `- \`${c.legacyComponent}\` (${c.importedByCount} 处引用) → ${c.suggestedTargetTag ? `**复用 \`<${c.suggestedTargetTag}>\`**` : 'Wave 3 集中迁移'}`)
      : ['- 无']),
    '',
    `## 三、循环依赖预警（${blueprint.cycles.length} 处）`,
    ...(blueprint.cycles.length ? blueprint.cycles.map((c) => `- 🔄 ${c.join(' ↔ ')}`) : ['- 无']),
    '',
    `## 四、Wave 0 → 4 迁移波次顺序（共 ${waves.length} 个模块）`,
    '| 序号 | Wave | 对应验收层 | 模块名 | 依赖模块 | 文件数 | 可 Codemod |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...waves.map((w, i) => `| ${i + 1} | W${w.wave} | L${w.layer} | \`${w.name}\` | ${w.dependsOn.join(', ') || '-'} | ${w.oldPaths.length} | ${w.codemodEligible ? '是' : '否'} |`)
  ];
  fs.writeFileSync(path.join(MIGRATE_DIR, 'migration-blueprint.md'), md.join('\n') + '\n', 'utf8');

  appendJsonl(path.join(MIGRATE_DIR, 'history.jsonl'), 'BLUEPRINT_CREATED', {
    route,
    strategy: resolvedStrategy,
    mode,
    modulesCount: waves.length,
    riskyPackagesCount: riskyLegacyPackages.length,
    cyclesCount: blueprint.cycles.length
  });

  return blueprint;
}
