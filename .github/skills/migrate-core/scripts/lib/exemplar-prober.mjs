import fs from 'node:fs';
import path from 'node:path';
import {
  CWD,
  MIGRATE_DIR,
  ensureDir,
  writeJson,
  appendJsonl,
  collectAllSourceFiles,
  toPosixRel,
  detectCommitConvention
} from './fs-git.mjs';
import { detectStack } from './stack-detect.mjs';
import { extractOpenWcMetadata } from './openwc-ast.mjs';

const ROLE_RULES = [
  { role: 'http', re: /(http|request|axios|api-client|fetcher)/i },
  { role: 'auth', re: /(auth|sso|login|oauth|permission|token)/i },
  { role: 'store', re: /(store|state|slice|pinia|context|model)/i },
  { role: 'router', re: /(router|routes|navigation)/i },
  { role: 'unitTest', re: /\.(test|spec)\.[jt]sx?$/i },
  { role: 'page', re: /(pages?|views?|screens?)\//i },
  { role: 'component', re: /(components?|elements?|widgets?|ui)\//i }
];

function collectTestFiles(absRoot) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', 'build', '.git', '.parity', '.migrate'].includes(item.name)) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else if (/\.(test|spec)\.[jt]sx?$/i.test(item.name)) out.push(full);
    }
  };
  walk(absRoot);
  return out.sort();
}

function summarizeSnippet(absFile, absRoot, role) {
  const code = fs.readFileSync(absFile, 'utf8');
  const lines = code.split('\n').length;
  const exportMatches = [...code.matchAll(/\bexport\s+(?:default\s+)?(?:class|function|const|interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)];
  const exports = [...new Set(exportMatches.map((m) => m[1]))].slice(0, 8);
  const meta = extractOpenWcMetadata(code);
  return {
    role,
    relPath: toPosixRel(absRoot, absFile),
    lines,
    exports,
    baseClass: meta.baseClasses[0]?.name || null,
    definedTags: meta.definedTags.slice(0, 5),
    usedCustomTags: meta.usedCustomTags.slice(0, 10)
  };
}

function pickGoldenSnippets(absDir, srcRoot) {
  const absSrc = path.resolve(absDir, srcRoot);
  const sourceFiles = collectAllSourceFiles(absSrc, { cwd: absDir, includeVue: true });
  const testFiles = collectTestFiles(absDir);
  const all = [...sourceFiles, ...testFiles];

  const byRole = {};
  for (const { role, re } of ROLE_RULES) {
    const candidates = all
      .filter((f) => re.test(toPosixRel(absDir, f)))
      .map((f) => ({ f, lines: fs.readFileSync(f, 'utf8').split('\n').length }))
      .filter((x) => x.lines >= 8 && x.lines <= 320)
      .sort((a, b) => Math.abs(a.lines - 80) - Math.abs(b.lines - 80))
      .slice(0, 2);
    if (candidates.length > 0) {
      byRole[role] = candidates.map((c) => summarizeSnippet(c.f, absDir, role));
    }
  }
  return byRole;
}

function extractComponentContracts(absDir, srcRoot) {
  const absSrc = path.resolve(absDir, srcRoot);
  const sourceFiles = collectAllSourceFiles(absSrc, { cwd: absDir, includeVue: true });
  const contracts = {};

  for (const f of sourceFiles) {
    let code = '';
    try {
      code = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    const meta = extractOpenWcMetadata(code);
    if (!meta.definedTags.length) continue;

    const props = new Set(meta.reactiveProps || []);
    let m;

    const staticPropsBlockRe = /\bstatic\s+(?:get\s+)?properties\s*(?:\(\s*\)\s*\{\s*return\s*|=\s*)\{([\s\S]*?)\}/g;
    while ((m = staticPropsBlockRe.exec(code)) !== null) {
      const keyRe = /['"]?([A-Za-z_$][A-Za-z0-9_$]*)['"]?\s*:\s*\{/g;
      let km;
      while ((km = keyRe.exec(m[1])) !== null) props.add(km[1]);
    }

    const observedRe = /\bobservedAttributes\s*(?:\(\s*\)\s*\{\s*return\s*|=\s*)\[([\s\S]*?)\]/g;
    while ((m = observedRe.exec(code)) !== null) {
      const strRe = /['"]([a-zA-Z0-9_-]+)['"]/g;
      let sm;
      while ((sm = strRe.exec(m[1])) !== null) props.add(sm[1]);
    }

    const events = new Set();
    const evtRe = /\bdispatchEvent\s*\(\s*new\s+(?:CustomEvent|Event)\s*\(\s*['"]([^'"]+)['"]/g;
    while ((m = evtRe.exec(code)) !== null) events.add(m[1]);

    const slots = new Set();
    const slotRe = /<slot\b([^>]*)>/gi;
    while ((m = slotRe.exec(code)) !== null) {
      const nameMatch = (m[1] || '').match(/\bname\s*=\s*['"]([^'"]+)['"]/i);
      slots.add(nameMatch ? nameMatch[1] : 'default');
    }

    for (const tag of meta.definedTags) {
      const prev = contracts[tag] || { props: [], events: [], slots: [] };
      contracts[tag] = {
        props: [...new Set([...prev.props, ...props])].sort(),
        events: [...new Set([...prev.events, ...events])].sort(),
        slots: [...new Set([...prev.slots, ...slots])].sort()
      };
    }
  }
  return contracts;
}

export function probeExemplar({ primaryDir, extraDirs = [] }) {
  const absPrimary = path.resolve(CWD, primaryDir);
  if (!fs.existsSync(absPrimary)) {
    const err = new Error(`未找到标杆新项目目录: ${primaryDir}`);
    err.exitCode = 1;
    throw err;
  }

  const stack = detectStack(absPrimary);
  const goldenSnippets = pickGoldenSnippets(absPrimary, stack.sourceRoot);
  const extras = [];
  const mergedDefinedTags = new Set(stack.definedElementTags || []);
  const mergedUsedTags = new Set(stack.usedCustomTags || []);
  const mergedContracts = { ...extractComponentContracts(absPrimary, stack.sourceRoot) };
  const mergedBaseClasses = new Map(stack.customBaseClasses.map((b) => [`${b.name}|${b.source || ''}`, b]));
  const mergedAiAssets = new Set(stack.existingAiAssets);

  for (const ex of extraDirs) {
    const absEx = path.resolve(CWD, ex);
    if (!fs.existsSync(absEx)) {
      console.warn(`⚠️ 跳过不存在的补充范本目录: ${ex}`);
      continue;
    }
    const exStack = detectStack(absEx);
    const exSnippets = pickGoldenSnippets(absEx, exStack.sourceRoot);
    const exContracts = extractComponentContracts(absEx, exStack.sourceRoot);
    extras.push({
      dir: toPosixRel(CWD, absEx) || ex,
      framework: exStack.framework,
      goldenSnippets: exSnippets
    });
    for (const t of exStack.definedElementTags || []) mergedDefinedTags.add(t);
    for (const t of exStack.usedCustomTags || []) mergedUsedTags.add(t);
    for (const [tag, c] of Object.entries(exContracts)) {
      const prev = mergedContracts[tag] || { props: [], events: [], slots: [] };
      mergedContracts[tag] = {
        props: [...new Set([...prev.props, ...c.props])].sort(),
        events: [...new Set([...prev.events, ...c.events])].sort(),
        slots: [...new Set([...prev.slots, ...c.slots])].sort()
      };
    }
    for (const b of exStack.customBaseClasses) {
      const k = `${b.name}|${b.source || ''}`;
      if (!mergedBaseClasses.has(k)) mergedBaseClasses.set(k, b);
    }
    for (const a of exStack.existingAiAssets) mergedAiAssets.add(a);
  }

  const definedElementTags = [...mergedDefinedTags].sort();
  const usedCustomTags = [...mergedUsedTags].sort();
  const knownCustomTags = [...new Set([...definedElementTags, ...usedCustomTags])].sort();

  const commitConvention = detectCommitConvention(fs.existsSync(path.join(CWD, '.git')) ? CWD : absPrimary);

  const profile = {
    probedAt: new Date().toISOString(),
    primaryDir: toPosixRel(CWD, absPrimary) || '.',
    extraDirs: extras.map((e) => e.dir),
    definedElementTags,
    usedCustomTags,
    componentContracts: mergedContracts,
    stack: {
      ...stack,
      definedElementTags,
      usedCustomTags,
      customBaseClasses: [...mergedBaseClasses.values()],
      knownCustomTags,
      existingAiAssets: [...mergedAiAssets].sort()
    },
    goldenSnippets,
    extraSnippets: extras,
    commitConvention
  };

  ensureDir(MIGRATE_DIR);
  writeJson(path.join(MIGRATE_DIR, 'exemplar-profile.json'), profile);

  const snippetLines = [];
  for (const [role, arr] of Object.entries(goldenSnippets)) {
    snippetLines.push(`- **${role}**：${arr.map((s) => `\`${s.relPath}\` (${s.lines}行${s.baseClass ? `, extends ${s.baseClass}` : ''})`).join(' | ')}`);
  }
  const playbook = [
    '# 标杆新项目写法手册（自动探测生成）',
    '',
    `- 主标杆目录：\`${profile.primaryDir}\`${profile.extraDirs.length ? ` | 补充范本：\`${profile.extraDirs.join('`, `')}\`` : ''}`,
    `- 目标技术栈：**${stack.framework}**${stack.frameworkVersion ? ` (${stack.frameworkVersion})` : ''} | 构建：\`${stack.bundler}\` | TypeScript：\`${stack.typescript ? '是' : '否'}\``,
    `- 状态管理：\`${stack.stateLib}\` | 路由：\`${stack.routerLib}\` | 样式体系：\`${stack.styleSystem}\``,
    `- 单测框架：\`${stack.unitTest.framework}\`（定向命令模板：\`${stack.unitTest.targetedCmdTemplate || '无'}\`）`,
    `- 构建/校验：\`${stack.typecheckCmd || '无'}\` / \`${stack.buildCmd || '无'}\``,
    `- 自定义组件标签前缀：\`${stack.customElementTagPrefix || '无'}\` | 已定义标签：${definedElementTags.length} 个 | 引用外部标签：${usedCustomTags.length} 个`,
    `- 继承的自定义基类：${profile.stack.customBaseClasses.length ? profile.stack.customBaseClasses.map((b) => `\`${b.name}\`${b.source ? ` (${b.source})` : ''}`).join(', ') : '无'}`,
    `- 可直接继承的 AI 资产（Skills / Instructions）：${profile.stack.existingAiAssets.length ? profile.stack.existingAiAssets.map((a) => `\`${a}\``).join(', ') : '无'}`,
    '',
    '## Golden Few-Shot 写法样板索引（迁移时先精读对应角色样板）',
    ...(snippetLines.length ? snippetLines : ['- 未自动匹配到样板文件，请人工指定'])
  ];
  fs.writeFileSync(path.join(MIGRATE_DIR, 'exemplar-playbook.md'), playbook.join('\n') + '\n', 'utf8');

  appendJsonl(path.join(MIGRATE_DIR, 'history.jsonl'), 'EXEMPLAR_PROBED', {
    primaryDir: profile.primaryDir,
    framework: stack.framework,
    bundler: stack.bundler,
    unitFramework: stack.unitTest.framework,
    customBaseClassCount: profile.stack.customBaseClasses.length,
    customTagPrefix: stack.customElementTagPrefix,
    inheritedAiAssetsCount: profile.stack.existingAiAssets.length
  });

  return profile;
}
