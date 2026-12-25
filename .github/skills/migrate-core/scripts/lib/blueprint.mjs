import fs from 'node:fs';
import path from 'node:path';
import {
  MIGRATE_DIR,
  ensureDir,
  readJson,
  writeJson,
  appendJsonl
} from './fs-git.mjs';

const TARGET_PACKAGE_MAP = {
  rtk: ['@reduxjs/toolkit'],
  redux: ['redux', 'react-redux'],
  zustand: ['zustand'],
  pinia: ['pinia'],
  vuex: ['vuex'],
  mobx: ['mobx'],
  'lit-context': ['@lit/context', '@lit-labs/context'],
  nanostores: ['@nanostores/lit', 'nanostores'],
  'react-router': ['react-router-dom', 'react-router'],
  'vue-router': ['vue-router'],
  'vaadin-router': ['@vaadin/router'],
  'lit-router': ['@lit-labs/router', '@lit/router'],
  'web-test-runner': ['@web/test-runner'],
  vitest: ['vitest'],
  jest: ['jest'],
  vite: ['vite'],
  webpack: ['webpack'],
  rollup: ['rollup'],
  esbuild: ['esbuild'],
  dayjs: ['dayjs'],
  'date-fns': ['date-fns']
};

function resolveTargetPackage(abstractKey, exemplarStack) {
  if (!abstractKey || abstractKey === 'none' || abstractKey === 'unknown') return 'NEEDS_DECISION';
  const deps = exemplarStack?.dependencies || {};
  const candidates = TARGET_PACKAGE_MAP[abstractKey];
  if (candidates) {
    const installed = candidates.find((pkg) => Boolean(deps[pkg]));
    return installed || candidates[0];
  }
  return abstractKey;
}

const KNOWN_DEP_REPLACEMENTS = [
  { legacyRe: /^webpack$/, match: (e) => resolveTargetPackage(e.bundler, e), reason: '构建工具升级/替换' },
  { legacyRe: /^redux$|^react-redux$|^vuex$/, match: (e) => resolveTargetPackage(e.stateLib, e), reason: '状态管理对齐标杆项目' },
  { legacyRe: /^vue-router$|^react-router(-dom)?$/, match: (e) => resolveTargetPackage(e.routerLib, e), reason: '路由库对齐标杆项目' },
  { legacyRe: /^moment$/, match: (e) => (e.dependencies?.dayjs ? 'dayjs' : e.dependencies?.['date-fns'] ? 'date-fns' : 'dayjs'), reason: '轻量时间库替代' },
  { legacyRe: /^enzyme$|^@vue\/test-utils$/, match: (e) => resolveTargetPackage(e.unitTest?.framework, e), reason: '单测框架对齐标杆项目' },
  { legacyRe: /^element-ui$|^antd$|^ant-design-vue$/, match: (e) => (e.customElementTagPrefix ? `${e.customElementTagPrefix}* (标杆组件库)` : 'NEEDS_DECISION'), reason: 'UI 组件库迁移/替换' }
];

function majorVersion(verStr) {
  if (!verStr) return null;
  const m = String(verStr).match(/(\d+)/);
  return m ? Number(m[1]) : null;
}

function toSegments(name) {
  return String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function tagMatchesComponent(tag, componentName, exemplarPrefix) {
  const compSegs = toSegments(componentName);
  if (compSegs.length === 0) return false;
  const compKey = compSegs.join('-');

  let strippedTag = tag.toLowerCase();
  if (exemplarPrefix && strippedTag.startsWith(exemplarPrefix.toLowerCase())) {
    strippedTag = strippedTag.slice(exemplarPrefix.length);
  }
  const tagSegs = toSegments(strippedTag);
  if (tagSegs.join('-') === compKey) return true;

  const fullTagSegs = toSegments(tag);
  if (fullTagSegs.join('-') === compKey) return true;
  if (fullTagSegs.length > 1 && fullTagSegs.slice(1).join('-') === compKey) return true;
  return false;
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
  let sub;
  if (!legacySrcRoot || legacySrcRoot === '.') {
    sub = norm.replace(/^\.\//, '');
  } else {
    const cleanRoot = legacySrcRoot.replace(/\/+$/, '');
    const idx = norm.indexOf(`${cleanRoot}/`);
    sub = idx !== -1 ? norm.slice(idx + cleanRoot.length + 1) : path.basename(norm);
  }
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
    const err = new Error('请先运行 probe-exemplar 与 probe-legacy 生成双源画像后再执行 plan。');
    err.exitCode = 1;
    throw err;
  }

  const blueprintPath = path.join(MIGRATE_DIR, 'migration-blueprint.json');
  const existingBlueprint = readJson(blueprintPath, null);
  const prevReuseByKey = new Map();
  for (const prev of existingBlueprint?.componentReuseMap || []) {
    if (prev?.legacyFile && prev?.suggestedTargetTag && prev?.contractVerified === true) {
      prevReuseByKey.set(`${prev.legacyFile}|${prev.suggestedTargetTag}`, true);
    }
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

  // Build file -> module lookup for legacy component contracts
  const fileToModName = new Map();
  for (const m of dag.waveOrder || []) {
    for (const f of m.files || []) fileToModName.set(f, m.name);
  }

  // Build component reuse map strictly from definedElementTags with segment-boundary matching
  const definedTags = exemplar.definedElementTags || exemplar.stack?.definedElementTags || [];
  const exemplarContracts = exemplar.componentContracts || {};
  const exemplarPrefix = exemplar.stack?.customElementTagPrefix || null;

  const componentReuseMap = (dag.sharedComponentCandidates || []).map((c) => {
    const matchedTag = definedTags.find((t) => tagMatchesComponent(t, c.basename, exemplarPrefix)) || null;
    const legacyModName = fileToModName.get(c.file);
    const legacyContract = legacyModName ? legacy.moduleSignals?.[legacyModName]?.componentContracts || null : null;
    const exemplarContract = matchedTag ? exemplarContracts[matchedTag] || { props: [], events: [], slots: [] } : null;
    const previouslyVerified = Boolean(matchedTag && prevReuseByKey.get(`${c.file}|${matchedTag}`));

    if (matchedTag) {
      return {
        legacyFile: c.file,
        legacyComponent: c.basename,
        importedByCount: c.importedByCount,
        suggestedTargetTag: matchedTag,
        decision: previouslyVerified ? 'REUSE_EXEMPLAR_COMPONENT' : 'REUSE_CANDIDATE',
        contractVerified: previouslyVerified,
        source: 'defined',
        contractComparison: {
          legacy: legacyContract,
          exemplar: exemplarContract,
          status: previouslyVerified ? 'verified' : 'needs_verification'
        }
      };
    }

    return {
      legacyFile: c.file,
      legacyComponent: c.basename,
      importedByCount: c.importedByCount,
      suggestedTargetTag: null,
      decision: 'MIGRATE_IN_WAVE_3',
      contractVerified: false,
      source: 'none',
      contractComparison: {
        legacy: legacyContract,
        exemplar: null,
        status: 'needs_verification'
      }
    };
  });

  const adapterReferences = resolveAdapterDocs(lFw, eFw);
  const legacyDirPrefix = legacy.legacyDir.replace(/\/$/, '');
  const targetOwners = new Map();
  const waves = dag.waveOrder.map((m) => {
    const oldPaths = m.files.map((f) => `${legacyDirPrefix}/${f}`);
    const newPaths = m.files.map((f) => proposeTargetPath(f, eFw, legacy.sourceRoot));
    for (let i = 0; i < newPaths.length; i++) {
      const targetPath = newPaths[i];
      if (!targetOwners.has(targetPath)) targetOwners.set(targetPath, []);
      targetOwners.get(targetPath).push({ module: m.name, wave: m.wave, oldPath: oldPaths[i] });
    }
    return {
      name: m.name,
      wave: m.wave,
      layer: m.layer,
      summary: `Wave ${m.wave} · ${m.files.length} 个文件 (${m.loc} LOC)`,
      oldPaths,
      newPaths,
      dependsOn: m.dependsOn,
      inCycle: Boolean(m.inCycle),
      cycleGroup: Array.isArray(m.cycleGroup) ? m.cycleGroup : [],
      codemodEligible: m.codemodEligible,
      signals: legacy.moduleSignals?.[m.name] || null,
      status: 'PENDING'
    };
  });

  const pathConflicts = [];
  for (const [targetPath, sources] of targetOwners.entries()) {
    if (sources.length > 1) {
      pathConflicts.push({ code: 'PATH_CONFLICT', targetPath, sources });
    }
  }
  pathConflicts.sort((a, b) => a.targetPath.localeCompare(b.targetPath));

  const extraSnippetsSummary = (exemplar.extraSnippets || []).map((ex) => ({
    dir: ex.dir,
    framework: ex.framework,
    roles: Object.keys(ex.goldenSnippets || {}).sort()
  }));

  const executionGuidance = {
    mode,
    modeRule:
      mode === 'spec-guided'
        ? '允许按已确认产品规格演进交互与字段，变更须登记至 .parity/allowed-diffs.md。'
        : '严格 1:1 业务等价（strict-parity）：保留全部老分支、默认值、接口入参与副作用。',
    strategy: resolvedStrategy,
    strategyRule:
      resolvedStrategy === 'parallel-branch'
        ? '独立新分支/目录并行构建，完成后按波次切换并保持老项目只读。'
        : '就地渐进式重构（in-place），每波次完成后保持可编译与单测全绿。'
  };

  const blueprint = {
    createdAt: new Date().toISOString(),
    route,
    mode,
    strategy: resolvedStrategy,
    executionGuidance,
    exemplarDir: exemplar.primaryDir,
    legacyDir: legacy.legacyDir,
    legacySourceRoot: legacy.sourceRoot,
    adapterReferences,
    inheritedAiAssets: exemplar.stack.existingAiAssets || [],
    extraSnippetsSummary,
    dependencyMap,
    riskyLegacyPackages,
    pathConflicts,
    cycles: dag.cycles || [],
    componentReuseMap,
    waves
  };

  ensureDir(MIGRATE_DIR);
  writeJson(blueprintPath, blueprint);

  const statePath = path.join(MIGRATE_DIR, 'state.json');
  const existingState = readJson(statePath, {});
  const nextModules = {};
  const waveNameSet = new Set(waves.map((w) => w.name));
  const orphanedModules = { ...(existingState.orphanedModules || {}) };

  for (const [prevName, prevEntry] of Object.entries(existingState.modules || {})) {
    if (!waveNameSet.has(prevName)) {
      orphanedModules[prevName] = prevEntry;
    }
  }
  for (const w of waves) {
    if (existingState.modules?.[w.name]) {
      nextModules[w.name] = existingState.modules[w.name];
    } else if (orphanedModules[w.name]) {
      nextModules[w.name] = orphanedModules[w.name];
      delete orphanedModules[w.name];
    } else {
      nextModules[w.name] = { status: 'PENDING', wave: w.wave, layer: w.layer };
    }
  }

  writeJson(statePath, {
    ...existingState,
    bootstrapStatus: existingState.bootstrapStatus || 'PENDING',
    route,
    strategy: resolvedStrategy,
    mode,
    modules: nextModules,
    orphanedModules
  });

  const md = [
    '# 双源迁移蓝图合同（Migration Blueprint）',
    '',
    `- 迁移路线：**\`${route}\`** | 策略：**\`${resolvedStrategy}\`** | 模式：**\`${mode}\`**`,
    `- 模式指导：${executionGuidance.modeRule}`,
    `- 策略指导：${executionGuidance.strategyRule}`,
    `- 标杆范本：\`${exemplar.primaryDir}\`（\`${eFw}\`, \`${exemplar.stack.bundler}\`, \`${exemplar.stack.unitTest.framework}\`）`,
    ...(extraSnippetsSummary.length
      ? [`- 补充范本：${extraSnippetsSummary.map((ex) => `\`${ex.dir}\` (${ex.framework}: ${ex.roles.join('/') || '无'})`).join(', ')}`]
      : []),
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
      ? componentReuseMap.slice(0, 20).map((c) => `- \`${c.legacyComponent}\` (${c.importedByCount} 处引用) → ${c.suggestedTargetTag ? `**\`${c.decision}\` \`<${c.suggestedTargetTag}>\`** (verified: ${c.contractVerified})` : 'Wave 3 集中迁移'}`)
      : ['- 无']),
    '',
    `## 三、循环依赖预警（${blueprint.cycles.length} 处）`,
    ...(blueprint.cycles.length ? blueprint.cycles.map((c) => `- 🔄 ${c.join(' ↔ ')}`) : ['- 无']),
    '',
    `## 四、目标路径冲突预警（${pathConflicts.length} 处）`,
    ...(pathConflicts.length
      ? pathConflicts.map((c) => `- ⚠️ [${c.code}] \`${c.targetPath}\` ← ${c.sources.map((s) => `${s.oldPath} (${s.module})`).join(', ')}`)
      : ['- 无']),
    '',
    `## 五、Wave 0 → 4 迁移波次顺序（共 ${waves.length} 个模块）`,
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
