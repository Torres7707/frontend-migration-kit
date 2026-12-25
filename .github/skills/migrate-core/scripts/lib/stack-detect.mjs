import fs from 'node:fs';
import path from 'node:path';
import { readJson, collectAllSourceFiles, toPosixRel } from './fs-git.mjs';
import { extractOpenWcMetadata } from './openwc-ast.mjs';

function detectExistingAiAssets(projectDir) {
  const assets = [];
  const checkFiles = [
    '.github/copilot-instructions.md',
    'AGENTS.md',
    'CLAUDE.md',
    '.cursorrules'
  ];
  for (const rel of checkFiles) {
    if (fs.existsSync(path.join(projectDir, rel))) assets.push(rel);
  }
  const skillsDir = path.join(projectDir, '.github/skills');
  if (fs.existsSync(skillsDir)) {
    for (const item of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (item.isDirectory() && fs.existsSync(path.join(skillsDir, item.name, 'SKILL.md'))) {
        assets.push(`.github/skills/${item.name}/SKILL.md`);
      }
    }
  }
  const promptsDir = path.join(projectDir, '.github/prompts');
  if (fs.existsSync(promptsDir)) {
    for (const item of fs.readdirSync(promptsDir, { withFileTypes: true })) {
      if (item.isFile() && item.name.endsWith('.prompt.md')) {
        assets.push(`.github/prompts/${item.name}`);
      }
    }
  }
  return assets.sort();
}

function mostCommonTagPrefix(tags) {
  const counts = new Map();
  for (const tag of tags) {
    const idx = tag.indexOf('-');
    if (idx <= 0) continue;
    const prefix = `${tag.slice(0, idx)}-`;
    counts.set(prefix, (counts.get(prefix) || 0) + 1);
  }
  let best = null;
  let bestCount = 0;
  for (const [prefix, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      best = prefix;
      bestCount = cnt;
    }
  }
  return best;
}

const OPENWC_IMPORT_RE =
  /(?:from\s+|import\s+|require\s*\(\s*)['"](?:lit(?:\/[^'"]*)?|lit-element(?:\/[^'"]*)?|lit-html(?:\/[^'"]*)?|@open-wc\/[^'"]+)['"]/;
const LIT_EXTENDS_RE = /\bextends\s+(?:[A-Za-z_$][A-Za-z0-9_$]*\.)?LitElement\b/;
const CUSTOM_ELEMENT_DEC_RE = /@customElement\s*\(/;
const LIT_CSS_IMPORT_RE =
  /(?:import\s+(?!type\b)(?:[A-Za-z_$][A-Za-z0-9_$]*\s*,\s*)?\{[^}]*\bcss\b(?:\s+as\s+[A-Za-z_$][A-Za-z0-9_$]*)?[^}]*\}\s+from\s+['"](?:lit|lit-element)['"]|(?:const|let|var)\s+\{[^}]*\bcss\b[^}]*\}\s*=\s*require\s*\(\s*['"](?:lit|lit-element)['"]\s*\))/;

export function detectStack(projectDir) {
  const absDir = path.resolve(projectDir);
  const pkgPath = path.join(absDir, 'package.json');
  const pkg = fs.existsSync(pkgPath) ? readJson(pkgPath, {}) : {};
  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const scripts = pkg.scripts || {};
  const depKeys = Object.keys(allDeps);

  const hasOpenWcDep =
    Boolean(allDeps.lit || allDeps['lit-element'] || allDeps['lit-html']) ||
    depKeys.some((d) => /^@open-wc\//.test(d));
  const hasVueDep = Boolean(allDeps.vue || allDeps.nuxt);
  const hasReactDep = Boolean(allDeps.react || allDeps['react-dom'] || allDeps.next);

  const srcRoot = fs.existsSync(path.join(absDir, 'src')) ? path.join(absDir, 'src') : absDir;
  const sampleFiles = collectAllSourceFiles(srcRoot, { cwd: absDir, includeVue: true }).slice(0, 200);
  let vueFileCount = 0;
  let openWcImportHits = 0;
  const baseClassCounter = new Map();
  const definedTags = new Set();
  const usedCustomTags = new Set();
  let cssModules = false;
  let shadowCss = false;

  for (const f of sampleFiles) {
    if (f.endsWith('.vue')) vueFileCount++;
    if (/\.module\.(css|less|scss)$/i.test(f)) cssModules = true;
    let code = '';
    try {
      code = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    const meta = extractOpenWcMetadata(code);
    if (OPENWC_IMPORT_RE.test(code) || LIT_EXTENDS_RE.test(code) || CUSTOM_ELEMENT_DEC_RE.test(code)) {
      openWcImportHits++;
    }
    if (LIT_CSS_IMPORT_RE.test(code)) shadowCss = true;
    for (const t of meta.definedTags) definedTags.add(t);
    for (const t of meta.usedCustomTags) usedCustomTags.add(t);
    for (const b of meta.baseClasses) {
      const key = `${b.name}|${b.source || ''}`;
      baseClassCounter.set(key, {
        name: b.name,
        source: b.source,
        count: (baseClassCounter.get(key)?.count || 0) + 1
      });
    }
  }

  let framework = 'vanilla';
  let frameworkVersion = null;
  if (hasOpenWcDep) {
    framework = 'openwc';
    frameworkVersion = allDeps.lit || allDeps['lit-element'] || allDeps['lit-html'] || null;
  } else if (hasVueDep) {
    framework = 'vue';
    frameworkVersion = allDeps.vue || allDeps.nuxt || null;
  } else if (hasReactDep) {
    framework = 'react';
    frameworkVersion = allDeps.react || allDeps['react-dom'] || allDeps.next || null;
  } else if (vueFileCount >= 1) {
    framework = 'vue';
    frameworkVersion = allDeps.vue || allDeps.nuxt || null;
  } else if (openWcImportHits >= 1) {
    framework = 'openwc';
    frameworkVersion = allDeps.lit || allDeps['lit-element'] || allDeps['lit-html'] || null;
  }

  const detectedFrameworks = [];
  if (framework !== 'vanilla') detectedFrameworks.push(framework);
  if ((hasOpenWcDep || openWcImportHits >= 1) && !detectedFrameworks.includes('openwc')) {
    detectedFrameworks.push('openwc');
  }
  if ((hasVueDep || vueFileCount >= 1) && !detectedFrameworks.includes('vue')) {
    detectedFrameworks.push('vue');
  }
  if (hasReactDep && !detectedFrameworks.includes('react')) {
    detectedFrameworks.push('react');
  }
  const frameworks = detectedFrameworks.length > 0 ? detectedFrameworks : ['vanilla'];

  let bundler = 'unknown';
  if (allDeps.vite || fs.existsSync(path.join(absDir, 'vite.config.ts')) || fs.existsSync(path.join(absDir, 'vite.config.js'))) {
    bundler = 'vite';
  } else if (allDeps.webpack || fs.existsSync(path.join(absDir, 'webpack.config.js'))) {
    bundler = 'webpack';
  } else if (allDeps.rollup || fs.existsSync(path.join(absDir, 'rollup.config.js'))) {
    bundler = 'rollup';
  } else if (allDeps.esbuild) {
    bundler = 'esbuild';
  }

  let stateLib = 'none';
  if (allDeps.zustand) stateLib = 'zustand';
  else if (allDeps['@reduxjs/toolkit']) stateLib = 'rtk';
  else if (allDeps.redux || allDeps['react-redux']) stateLib = 'redux';
  else if (allDeps.pinia) stateLib = 'pinia';
  else if (allDeps.vuex) stateLib = 'vuex';
  else if (allDeps.mobx) stateLib = 'mobx';
  else if (allDeps['@lit/context'] || allDeps['@lit-labs/context']) stateLib = 'lit-context';
  else if (allDeps['@nanostores/lit'] || allDeps.nanostores) stateLib = 'nanostores';

  let routerLib = 'none';
  if (allDeps['react-router-dom'] || allDeps['react-router']) routerLib = 'react-router';
  else if (allDeps['vue-router']) routerLib = 'vue-router';
  else if (allDeps['@vaadin/router']) routerLib = 'vaadin-router';
  else if (allDeps['@lit-labs/router'] || allDeps['@lit/router']) routerLib = 'lit-router';

  let styleSystem = 'css';
  if (shadowCss) styleSystem = 'shadow-dom-lit-css';
  else if (allDeps.tailwindcss) styleSystem = 'tailwind';
  else if (cssModules) styleSystem = 'css-modules';
  else if (allDeps.sass || allDeps['node-sass']) styleSystem = 'scss';
  else if (allDeps.less) styleSystem = 'less';

  let unitTest = { framework: 'none', runCmd: null, targetedCmdTemplate: null };
  if (
    allDeps['@web/test-runner'] ||
    fs.existsSync(path.join(absDir, 'web-test-runner.config.mjs')) ||
    fs.existsSync(path.join(absDir, 'web-test-runner.config.js')) ||
    (scripts.test && /web-test-runner|\bwtr\b/.test(scripts.test))
  ) {
    unitTest = {
      framework: 'web-test-runner',
      runCmd: 'npx web-test-runner',
      targetedCmdTemplate: 'npx web-test-runner <testFiles...>'
    };
  } else if (allDeps.vitest || (scripts.test && scripts.test.includes('vitest'))) {
    unitTest = {
      framework: 'vitest',
      runCmd: 'npx vitest run',
      targetedCmdTemplate: 'npx vitest related --run <files...>'
    };
  } else if (allDeps.jest || allDeps['react-scripts'] || (scripts.test && scripts.test.includes('jest'))) {
    unitTest = {
      framework: 'jest',
      runCmd: 'npx jest',
      targetedCmdTemplate: 'npx jest --findRelatedTests <files...>'
    };
  } else if (scripts.test) {
    unitTest = {
      framework: 'npm-test',
      runCmd: 'npm test --',
      targetedCmdTemplate: 'npm test -- <testFiles...>'
    };
  }

  const typescript = Boolean(allDeps.typescript || fs.existsSync(path.join(absDir, 'tsconfig.json')));
  const customBaseClasses = [...baseClassCounter.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
  const definedArr = [...definedTags].sort();
  const usedArr = [...usedCustomTags].sort();
  const prefixSource = definedArr.length > 0 ? definedArr : usedArr;

  return {
    framework,
    frameworks,
    frameworkVersion,
    bundler,
    typescript,
    stateLib,
    routerLib,
    styleSystem,
    unitTest,
    buildCmd: scripts.build ? 'npm run build' : null,
    typecheckCmd: typescript ? 'npx tsc --noEmit' : null,
    customBaseClasses,
    definedElementTags: definedArr.slice(0, 60),
    customElementTagPrefix: mostCommonTagPrefix(prefixSource),
    usedCustomTags: usedArr.slice(0, 80),
    existingAiAssets: detectExistingAiAssets(absDir),
    sourceRoot: toPosixRel(absDir, srcRoot) || '.',
    dependencies: allDeps
  };
}
