import fs from 'node:fs';
import path from 'node:path';
import { collectAllSourceFiles, readJson, toPosixRel } from './fs-git.mjs';
import { parseVueSfc } from './vue-sfc.mjs';

const RESOLVE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.vue'];

function loadPathAliases(projectDir) {
  const aliases = [
    { prefix: '@/', target: path.join(projectDir, 'src') },
    { prefix: '~/', target: path.join(projectDir, 'src') }
  ];
  const tsconfigPath = path.join(projectDir, 'tsconfig.json');
  if (fs.existsSync(tsconfigPath)) {
    const raw = fs.readFileSync(tsconfigPath, 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    try {
      const cfg = JSON.parse(raw);
      const baseUrl = path.resolve(projectDir, cfg.compilerOptions?.baseUrl || '.');
      const paths = cfg.compilerOptions?.paths || {};
      for (const [k, vals] of Object.entries(paths)) {
        if (!Array.isArray(vals) || !vals.length) continue;
        const prefix = k.replace(/\*$/, '');
        const target = path.resolve(baseUrl, String(vals[0]).replace(/\*$/, ''));
        aliases.push({ prefix, target });
      }
    } catch {}
  }
  return aliases;
}

function extractImportSpecifiers(code, ext) {
  let scanText = code;
  if (ext === '.vue') {
    const sfc = parseVueSfc(code);
    scanText = sfc.scripts.map((s) => s.content).join('\n');
  }
  const specs = new Set();
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bexport\s+(?:type\s+)?(?:\*|\{[\s\S]*?\})\s+from\s+['"]([^'"]+)['"]/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(scanText)) !== null) {
      if (m[1]) specs.add(m[1]);
    }
  }
  return [...specs];
}

function resolveFileCandidate(baseCandidate, knownFilesSet) {
  if (knownFilesSet.has(baseCandidate)) return baseCandidate;
  for (const ext of RESOLVE_EXTS) {
    if (knownFilesSet.has(baseCandidate + ext)) return baseCandidate + ext;
  }
  for (const ext of RESOLVE_EXTS) {
    const idx = path.join(baseCandidate, `index${ext}`);
    if (knownFilesSet.has(idx)) return idx;
  }
  return null;
}

function resolveImport(spec, fromAbs, knownFilesSet, aliases) {
  if (spec.startsWith('.')) {
    return resolveFileCandidate(path.resolve(path.dirname(fromAbs), spec), knownFilesSet);
  }
  for (const alias of aliases) {
    if (spec.startsWith(alias.prefix)) {
      const rest = spec.slice(alias.prefix.length);
      const hit = resolveFileCandidate(path.resolve(alias.target, rest), knownFilesSet);
      if (hit) return hit;
    }
  }
  return null;
}

function classifyModuleNameAndWave(relFromSrc) {
  const parts = relFromSrc.split('/');
  const first = (parts[0] || '').toLowerCase();
  const baseNoExt = path.basename(relFromSrc, path.extname(relFromSrc));

  const sanitize = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'root';

  if (/^(constants?|enums?|types?|interfaces?|utils?|helpers?|lib)$/.test(first) || /^(constants?|types?|utils?|helpers?)$/i.test(baseNoExt)) {
    const mod = parts.length > 2 ? `${sanitize(first)}-${sanitize(parts[1])}` : `${sanitize(first)}-${sanitize(baseNoExt)}`;
    return { name: mod, wave: 0, layer: 3 };
  }
  if (/^(api|http|request|services?\/http|auth|sso|config|interceptors?|i18n|locales?)$/.test(first) || /^(http|request|api|auth|sso|config|axios)$/i.test(baseNoExt)) {
    return { name: `${sanitize(first)}-${sanitize(baseNoExt)}`.replace(/^(.*)-\1$/, '$1'), wave: 1, layer: 3 };
  }
  if (/^(stores?|store|redux|vuex|pinia|models?|services?|domain|state)$/.test(first) || /(store|slice|reducer|action|service)$/i.test(baseNoExt)) {
    const mod = parts.length > 2 ? `${sanitize(first)}-${sanitize(parts[1])}` : `${sanitize(first)}-${sanitize(baseNoExt)}`;
    return { name: mod.replace(/^(.*)-\1$/, '$1'), wave: 2, layer: 2 };
  }
  if (/^(components?|shared|widgets?|ui|common)$/.test(first)) {
    const mod = parts.length > 2 ? `comp-${sanitize(parts[1])}` : `comp-${sanitize(baseNoExt)}`;
    return { name: mod, wave: 3, layer: 1 };
  }
  if (/^(pages?|views?|routes?|router|features?|screens?|modules?)$/.test(first)) {
    const mod = parts.length > 2 ? `${sanitize(first)}-${sanitize(parts[1])}` : `${sanitize(first)}-${sanitize(baseNoExt)}`;
    return { name: mod, wave: 4, layer: 1 };
  }
  if (/^(main|index|app)$/i.test(baseNoExt) && parts.length === 1) {
    return { name: 'app-entry', wave: 4, layer: 1 };
  }
  return { name: sanitize(parts.length > 1 ? first : baseNoExt), wave: 3, layer: 1 };
}

function detectCycles(adjMap) {
  const index = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];
  let idx = 0;

  const strongConnect = (v) => {
    index.set(v, idx);
    lowlink.set(v, idx);
    idx++;
    stack.push(v);
    onStack.add(v);

    for (const w of adjMap.get(v) || []) {
      if (!adjMap.has(w)) continue;
      if (!index.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), index.get(w)));
      }
    }

    if (lowlink.get(v) === index.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1) cycles.push(scc.sort());
    }
  };

  for (const node of adjMap.keys()) {
    if (!index.has(node)) strongConnect(node);
  }
  return cycles;
}

function topoSortSubset(names, depsMap) {
  const inSet = new Set(names);
  const visited = new Set();
  const visiting = new Set();
  const order = [];

  const dfs = (n) => {
    if (visited.has(n) || visiting.has(n)) return;
    visiting.add(n);
    for (const dep of depsMap.get(n) || []) {
      if (inSet.has(dep)) dfs(dep);
    }
    visiting.delete(n);
    visited.add(n);
    order.push(n);
  };

  for (const n of [...names].sort()) dfs(n);
  return order;
}

export function buildDependencyGraph(projectDir, sourceRoot = 'src') {
  const absProject = path.resolve(projectDir);
  const absSrc = path.resolve(absProject, sourceRoot);
  const effectiveSrc = fs.existsSync(absSrc) ? absSrc : absProject;
  const files = collectAllSourceFiles(effectiveSrc, { cwd: absProject, includeVue: true });
  const knownFilesSet = new Set(files);
  const aliases = loadPathAliases(absProject);

  const fileGraph = {};
  const importedBy = new Map();
  const fileToMod = new Map();
  const modMeta = new Map();

  for (const absFile of files) {
    importedBy.set(absFile, new Set());
  }

  for (const absFile of files) {
    const relFromSrc = toPosixRel(effectiveSrc, absFile);
    const relFromProject = toPosixRel(absProject, absFile);
    const ext = path.extname(absFile).toLowerCase();
    let code = '';
    try {
      code = fs.readFileSync(absFile, 'utf8');
    } catch {
      continue;
    }
    const loc = code.split('\n').filter((l) => l.trim()).length;
    const specs = extractImportSpecifiers(code, ext);
    const resolved = [];
    for (const sp of specs) {
      const target = resolveImport(sp, absFile, knownFilesSet, aliases);
      if (target && target !== absFile) {
        resolved.push(toPosixRel(absProject, target));
        importedBy.get(target)?.add(relFromProject);
      }
    }
    fileGraph[relFromProject] = [...new Set(resolved)].sort();

    const cls = classifyModuleNameAndWave(relFromSrc);
    const hasUiSyntax = ext === '.vue' || ext === '.jsx' || ext === '.tsx' || /\bhtml`|React\.createElement/.test(code);
    const hasFrameworkImport = /\bfrom\s+['"](?:react|vue|vuex|pinia|redux|lit|@open-wc)/.test(code);

    fileToMod.set(relFromProject, cls.name);
    if (!modMeta.has(cls.name)) {
      modMeta.set(cls.name, {
        name: cls.name,
        wave: cls.wave,
        layer: cls.layer,
        files: [],
        loc: 0,
        hasUiSyntax: false,
        hasFrameworkImport: false,
        dependsOn: new Set(),
        dependedBy: new Set()
      });
    }
    const mm = modMeta.get(cls.name);
    mm.files.push(relFromProject);
    mm.loc += loc;
    if (hasUiSyntax) mm.hasUiSyntax = true;
    if (hasFrameworkImport) mm.hasFrameworkImport = true;
  }

  // Promote heavily reused components (imported by >= 2 distinct files) to Wave 3
  const sharedComponentCandidates = [];
  for (const absFile of files) {
    const relFromProject = toPosixRel(absProject, absFile);
    const consumers = [...(importedBy.get(absFile) || [])];
    const isComponentLike = /\.(vue|jsx|tsx)$/.test(absFile) || /\/components?\//i.test(relFromProject);
    if (isComponentLike && consumers.length >= 2) {
      sharedComponentCandidates.push({
        file: relFromProject,
        basename: path.basename(relFromProject, path.extname(relFromProject)),
        importedByCount: consumers.length,
        consumers: consumers.slice(0, 10)
      });
    }
  }
  sharedComponentCandidates.sort((a, b) => b.importedByCount - a.importedByCount);

  // Build module-level dependency edges
  const adjMap = new Map();
  for (const [mName] of modMeta) adjMap.set(mName, new Set());
  for (const [relFile, deps] of Object.entries(fileGraph)) {
    const fromMod = fileToMod.get(relFile);
    if (!fromMod) continue;
    for (const depFile of deps) {
      const toMod = fileToMod.get(depFile);
      if (toMod && toMod !== fromMod) {
        modMeta.get(fromMod).dependsOn.add(toMod);
        modMeta.get(toMod).dependedBy.add(fromMod);
        adjMap.get(fromMod).add(toMod);
      }
    }
  }

  const cycles = detectCycles(adjMap);
  const moduleGraph = {};
  const waveBuckets = { 0: [], 1: [], 2: [], 3: [], 4: [] };

  for (const [name, mm] of modMeta) {
    const codemodEligible = mm.wave === 0 && !mm.hasUiSyntax && !mm.hasFrameworkImport;
    moduleGraph[name] = {
      name,
      wave: mm.wave,
      layer: mm.layer,
      files: mm.files.sort(),
      loc: mm.loc,
      codemodEligible,
      dependsOn: [...mm.dependsOn].sort(),
      dependedBy: [...mm.dependedBy].sort()
    };
    waveBuckets[mm.wave].push(name);
  }

  const waveOrder = [];
  for (const w of [0, 1, 2, 3, 4]) {
    const sorted = topoSortSubset(waveBuckets[w], adjMap);
    for (const n of sorted) waveOrder.push(moduleGraph[n]);
  }

  return {
    sourceRoot: toPosixRel(absProject, effectiveSrc) || '.',
    totalFiles: files.length,
    totalModules: modMeta.size,
    fileGraph,
    moduleGraph,
    waveOrder,
    cycles,
    sharedComponentCandidates
  };
}
