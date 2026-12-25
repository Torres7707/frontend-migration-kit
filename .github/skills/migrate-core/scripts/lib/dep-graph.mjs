import fs from 'node:fs';
import path from 'node:path';
import { collectAllSourceFiles, loadTypeScript, toPosixRel } from './fs-git.mjs';
import { parseVueSfc } from './vue-sfc.mjs';

const RESOLVE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.vue'];

function stripJsoncComments(input) {
  let out = '';
  let inString = false;
  let escape = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      } else if (ch === '\n' || ch === '\r') {
        out += ch;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }

    out += ch;
  }

  return out;
}

function stripTrailingCommas(input) {
  let out = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j++;
      if (input[j] === '}' || input[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

function loadPathAliases(projectDir) {
  const aliases = [
    { prefix: '@/', target: path.join(projectDir, 'src') },
    { prefix: '~/', target: path.join(projectDir, 'src') }
  ];
  const tsconfigPath = path.join(projectDir, 'tsconfig.json');
  if (fs.existsSync(tsconfigPath)) {
    const raw = stripTrailingCommas(stripJsoncComments(fs.readFileSync(tsconfigPath, 'utf8')));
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

function stripJsComments(code) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escape = false;

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const next = code[i + 1];

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        out += ch;
      } else {
        out += ' ';
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        out += '  ';
        i++;
      } else {
        out += ch === '\n' || ch === '\r' ? ch : ' ';
      }
      continue;
    }

    if (inSingle || inDouble || inTemplate) {
      out += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (inSingle && ch === "'") inSingle = false;
      else if (inDouble && ch === '"') inDouble = false;
      else if (inTemplate && ch === '`') inTemplate = false;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      out += '  ';
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      out += '  ';
      i++;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '`') inTemplate = true;
    out += ch;
  }
  return out;
}

function readStringLiteralAt(code, startIdx) {
  const quote = code[startIdx];
  if (quote !== "'" && quote !== '"') return null;
  let value = '';
  for (let i = startIdx + 1; i < code.length; i++) {
    const ch = code[i];
    if (ch === '\\') {
      if (i + 1 < code.length) value += code[++i];
      continue;
    }
    if (ch === quote) return { value, end: i + 1 };
    if (ch === '\n' || ch === '\r') return null;
    value += ch;
  }
  return null;
}

function extractImportsFallback(code) {
  const cleaned = stripJsComments(code);
  const specs = new Set();
  const len = cleaned.length;
  let i = 0;

  const skipWs = () => {
    while (i < len && /\s/.test(cleaned[i])) i++;
  };

  while (i < len) {
    const ch = cleaned[i];
    if (ch === "'" || ch === '"') {
      const str = readStringLiteralAt(cleaned, i);
      i = str ? str.end : i + 1;
      continue;
    }
    if (ch === '`') {
      i++;
      while (i < len) {
        if (cleaned[i] === '\\') {
          i += 2;
          continue;
        }
        if (cleaned[i] === '`') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(cleaned[i])) i++;
      const word = cleaned.slice(start, i);
      const prevChar = start > 0 ? cleaned[start - 1] : '';
      if (prevChar === '.') continue;

      if (word === 'from') {
        skipWs();
        const lit = readStringLiteralAt(cleaned, i);
        if (lit) {
          if (lit.value) specs.add(lit.value);
          i = lit.end;
        }
      } else if (word === 'import') {
        skipWs();
        if (cleaned[i] === "'" || cleaned[i] === '"') {
          const lit = readStringLiteralAt(cleaned, i);
          if (lit) {
            if (lit.value) specs.add(lit.value);
            i = lit.end;
          }
        } else if (cleaned[i] === '(') {
          i++;
          skipWs();
          const lit = readStringLiteralAt(cleaned, i);
          if (lit) {
            const afterLit = lit.end;
            let k = afterLit;
            while (k < len && /\s/.test(cleaned[k])) k++;
            if (cleaned[k] === ')' || cleaned[k] === ',') {
              if (lit.value) specs.add(lit.value);
            }
            i = afterLit;
          }
        }
      } else if (word === 'require') {
        skipWs();
        if (cleaned[i] === '(') {
          i++;
          skipWs();
          const lit = readStringLiteralAt(cleaned, i);
          if (lit) {
            let k = lit.end;
            while (k < len && /\s/.test(cleaned[k])) k++;
            if (cleaned[k] === ')') {
              if (lit.value) specs.add(lit.value);
            }
            i = lit.end;
          }
        }
      }
      continue;
    }
    i++;
  }
  return [...specs];
}

function getScriptKind(ts, fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.ts')) return ts.ScriptKind.TS;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function extractImportsWithTs(code, fileName, ts) {
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, getScriptKind(ts, fileName));
  const specs = new Set();
  const addStringArg = (node) => {
    if (!node) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (node.text) specs.add(node.text);
    }
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      addStringArg(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      addStringArg(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      addStringArg(node.moduleReference.expression);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        addStringArg(node.arguments[0]);
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require' &&
        node.arguments.length === 1
      ) {
        addStringArg(node.arguments[0]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...specs];
}

function extractImportSpecifiers(code, ext, fileName, ts) {
  const blocks =
    ext === '.vue'
      ? parseVueSfc(code).scripts.map((s, idx) => ({
          content: s.content,
          virtualName: `${fileName}.__block${idx}.${s.isTs ? 'ts' : 'js'}`
        }))
      : [{ content: code, virtualName: fileName }];

  const specs = new Set();
  for (const blk of blocks) {
    const found = ts
      ? extractImportsWithTs(blk.content, blk.virtualName, ts)
      : extractImportsFallback(blk.content);
    for (const s of found) specs.add(s);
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

function computeTarjanSccs(adjMap) {
  const index = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];
  let idx = 0;

  const nodes = [...adjMap.keys()].sort();

  const strongConnect = (v) => {
    index.set(v, idx);
    lowlink.set(v, idx);
    idx++;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(adjMap.get(v) || [])].filter((w) => adjMap.has(w)).sort();
    for (const w of neighbors) {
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
      sccs.push(scc.sort());
    }
  };

  for (const node of nodes) {
    if (!index.has(node)) strongConnect(node);
  }
  return sccs;
}

export function buildDependencyGraph(projectDir, sourceRoot = 'src', opts = {}) {
  const absProject = path.resolve(projectDir);
  const absSrc = path.resolve(absProject, sourceRoot);
  const effectiveSrc = fs.existsSync(absSrc) ? absSrc : absProject;
  const ts = opts.ts !== undefined ? opts.ts : loadTypeScript([absProject], { optional: true });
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
    const specs = extractImportSpecifiers(code, ext, relFromProject, ts);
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
    const hasFrameworkImport = specs.some((s) => /^(?:react|react-dom|next|vue|nuxt|vuex|pinia|redux|lit|lit-element|lit-html|@open-wc)(?:\/|$)/.test(s));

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

  // Build module-level dependency edges (fromMod dependsOn toMod)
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

  // Tarjan SCC + condensation DAG + cross-wave elevation + global Kahn sort
  const sccs = computeTarjanSccs(adjMap);
  const compOf = new Map();
  const sccMembers = sccs.map((members, cid) => {
    for (const name of members) compOf.set(name, cid);
    return members;
  });
  const cycles = sccMembers.filter((m) => m.length > 1).sort((a, b) => a[0].localeCompare(b[0]));

  const sccDependsOn = sccMembers.map(() => new Set());
  const sccDependents = sccMembers.map(() => new Set());
  for (const [fromMod, deps] of adjMap.entries()) {
    const cFrom = compOf.get(fromMod);
    for (const toMod of deps) {
      const cTo = compOf.get(toMod);
      if (cFrom !== cTo) {
        sccDependsOn[cFrom].add(cTo);
        sccDependents[cTo].add(cFrom);
      }
    }
  }

  const baseWave = sccMembers.map((members) =>
    Math.max(...members.map((name) => modMeta.get(name).wave))
  );
  const effectiveWave = new Array(sccMembers.length).fill(null);
  const resolveEffectiveWave = (cid) => {
    if (effectiveWave[cid] !== null) return effectiveWave[cid];
    let w = baseWave[cid];
    for (const depCid of sccDependsOn[cid]) {
      w = Math.max(w, resolveEffectiveWave(depCid));
    }
    effectiveWave[cid] = w;
    return w;
  };
  for (let cid = 0; cid < sccMembers.length; cid++) {
    resolveEffectiveWave(cid);
  }

  const moduleGraph = {};
  for (const [name, mm] of modMeta) {
    const cid = compOf.get(name);
    const members = sccMembers[cid];
    const inCycle = members.length > 1;
    const effWave = effectiveWave[cid];
    const codemodEligible = effWave === 0 && !mm.hasUiSyntax && !mm.hasFrameworkImport;
    moduleGraph[name] = {
      name,
      wave: effWave,
      effectiveWave: effWave,
      layer: mm.layer,
      files: mm.files.sort(),
      loc: mm.loc,
      codemodEligible,
      inCycle,
      cycleGroup: inCycle ? [...members] : [],
      dependsOn: [...mm.dependsOn].sort(),
      dependedBy: [...mm.dependedBy].sort()
    };
  }

  // Global Kahn's topological sort ordered deterministically by (effectiveWave, firstMemberName)
  const inDegree = sccDependsOn.map((set) => set.size);
  const ready = [];
  for (let cid = 0; cid < sccMembers.length; cid++) {
    if (inDegree[cid] === 0) ready.push(cid);
  }
  const cmpCid = (a, b) => {
    const dw = effectiveWave[a] - effectiveWave[b];
    if (dw !== 0) return dw;
    return sccMembers[a][0].localeCompare(sccMembers[b][0]);
  };
  const waveOrder = [];
  while (ready.length > 0) {
    ready.sort(cmpCid);
    const cid = ready.shift();
    for (const name of sccMembers[cid]) {
      waveOrder.push(moduleGraph[name]);
    }
    for (const nextCid of sccDependents[cid]) {
      inDegree[nextCid]--;
      if (inDegree[nextCid] === 0) ready.push(nextCid);
    }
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
