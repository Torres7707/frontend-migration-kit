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
  tryGit
} from './fs-git.mjs';
import { detectStack } from './stack-detect.mjs';
import { buildDependencyGraph } from './dep-graph.mjs';
import { parseVueSfc } from './vue-sfc.mjs';

const DEFAULT_AUTH_ROUTE_PATTERNS = new Set([
  '/login',
  '/signin',
  '/oauth',
  '/callback',
  '/auth/callback',
  '/sso'
]);

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function loadConfiguredAuthRoutePatterns(explicitPatterns = []) {
  const fromRules = [];
  try {
    const rulesPath = path.join(CWD, '.parity', 'project-rules.json');
    if (fs.existsSync(rulesPath)) {
      const parsed = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
      if (Array.isArray(parsed?.authRoutePatterns)) {
        fromRules.push(...parsed.authRoutePatterns);
      }
    }
  } catch {
    // Ignore unreadable or malformed optional rules file
  }
  const combined = [
    ...fromRules,
    ...(Array.isArray(explicitPatterns) ? explicitPatterns : [])
  ];
  const normalized = [];
  const seen = new Set();
  for (const raw of combined) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    const clean = withSlash.replace(/\/+$/, '');
    if (clean.length <= 1) continue;
    const key = clean.toLowerCase();
    if (seen.has(key) || DEFAULT_AUTH_ROUTE_PATTERNS.has(key)) continue;
    seen.add(key);
    normalized.push(clean);
  }
  return normalized.sort((a, b) => b.length - a.length);
}

export function scanLegacySignals(absLegacy, srcRoot, opts = {}) {
  const absSrc = path.resolve(absLegacy, srcRoot);
  const files = collectAllSourceFiles(absSrc, { cwd: absLegacy, includeVue: true });
  const apiHints = new Set();
  const routeHints = new Set();
  const stateActions = new Set();
  const authMechanisms = new Set();
  const localStorageKeys = new Set();
  const sessionStorageKeys = new Set();

  const AUTH_KEY_RE = /token|auth|user|session|csrf|xsrf|jwt|sso|oauth|tenant|role|perm/i;
  const extraAuthPatterns = loadConfiguredAuthRoutePatterns(opts.authRoutePatterns);
  const extraAuthBodies = extraAuthPatterns.map((p) => escapeRegExp(p.slice(1)));
  const oauthSsoRe =
    extraAuthBodies.length > 0
      ? new RegExp(
          `\\/oauth|\\/sso\\b|msal|oidc|keycloak|saml|\\/(?:${extraAuthBodies.join('|')})(?=[/'"\`?\\s]|$)`,
          'i'
        )
      : /\/oauth|\/sso\b|msal|oidc|keycloak|saml/i;

  for (const f of files) {
    let code = '';
    try {
      code = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    let m;
    const apiRe = /['"](\/(?:api|v\d+|[a-z0-9_-]*api)[a-zA-Z0-9_/${}-]*)['"]/gi;
    while ((m = apiRe.exec(code)) !== null) {
      if (m[1].length <= 80) apiHints.add(m[1]);
    }
    const routeRe = /\bpath\s*:\s*['"](\/[^'"]{0,60})['"]/g;
    while ((m = routeRe.exec(code)) !== null) routeHints.add(m[1]);

    const dispatchRe = /(?:\$store\.)?(?:dispatch|commit)\s*\(\s*([^,\n)]{1,60})/g;
    while ((m = dispatchRe.exec(code)) !== null) stateActions.add(m[1].trim());
    const connectRe = /\bconnect\s*\([^,]+,\s*(\{[^}]{1,200}\}|[A-Za-z_$][A-Za-z0-9_$]*)/g;
    while ((m = connectRe.exec(code)) !== null) stateActions.add(`connect(${m[1].replace(/\s+/g, ' ').slice(0, 60)})`);

    if (oauthSsoRe.test(code)) authMechanisms.add('oauth-sso');
    if (/withCredentials\s*:\s*true|credentials\s*:\s*['"]include['"]|document\.cookie|Cookies\.get/i.test(code)) {
      authMechanisms.add('cookie-session');
    }
    if (/Authorization|Bearer\s+|x-auth-token/i.test(code)) authMechanisms.add('token-storage');

    const lsRe = /\blocalStorage\.(?:getItem|setItem)\(\s*['"]([^'"]+)['"]/g;
    while ((m = lsRe.exec(code)) !== null) {
      if (AUTH_KEY_RE.test(m[1])) localStorageKeys.add(m[1]);
    }
    const ssRe = /\bsessionStorage\.(?:getItem|setItem)\(\s*['"]([^'"]+)['"]/g;
    while ((m = ssRe.exec(code)) !== null) {
      if (AUTH_KEY_RE.test(m[1])) sessionStorageKeys.add(m[1]);
    }
  }

  return {
    apiHints: [...apiHints].sort().slice(0, 100),
    routeHints: [...routeHints].sort().slice(0, 80),
    stateActions: [...stateActions].sort().slice(0, 100),
    authSignals: {
      mechanisms: authMechanisms.size > 0 ? [...authMechanisms].sort() : ['none'],
      needsAuth: authMechanisms.size > 0,
      localStorageKeys: [...localStorageKeys].sort(),
      sessionStorageKeys: [...sessionStorageKeys].sort()
    }
  };
}

function extractModuleSignals(absLegacy, dag) {
  const moduleSignals = {};
  const modules = dag.moduleGraph || {};

  for (const [modName, mod] of Object.entries(modules)) {
    const apiHints = new Set();
    const routeHints = new Set();
    const stateActions = new Set();
    const routeGuards = new Set();
    const props = new Set();
    const emits = new Set();
    const vModels = new Set();
    const slots = new Set();
    const provideInject = new Set();
    const contexts = new Set();

    for (const relFile of mod.files || []) {
      const absFile = path.resolve(absLegacy, relFile);
      let code = '';
      try {
        code = fs.readFileSync(absFile, 'utf8');
      } catch {
        continue;
      }
      const isVue = relFile.endsWith('.vue');
      const sfc = isVue ? parseVueSfc(code) : null;
      const scriptText = isVue ? sfc.scripts.map((s) => s.content).join('\n') : code;
      let m;

      const apiRe = /['"](\/(?:api|v\d+|[a-z0-9_-]*api)[a-zA-Z0-9_/${}-]*)['"]/gi;
      while ((m = apiRe.exec(scriptText)) !== null) {
        if (m[1].length <= 80) apiHints.add(m[1]);
      }

      const routeRe = /\bpath\s*:\s*['"](\/[^'"]{0,60})['"]/g;
      while ((m = routeRe.exec(scriptText)) !== null) routeHints.add(m[1]);

      const dispatchRe = /(?:\$store\.)?(?:dispatch|commit)\s*\(\s*([^,\n)]{1,60})/g;
      while ((m = dispatchRe.exec(scriptText)) !== null) stateActions.add(m[1].trim());
      const connectRe = /\bconnect\s*\([^,]+,\s*(\{[^}]{1,200}\}|[A-Za-z_$][A-Za-z0-9_$]*)/g;
      while ((m = connectRe.exec(scriptText)) !== null) {
        stateActions.add(`connect(${m[1].replace(/\s+/g, ' ').slice(0, 60)})`);
      }

      const guardRe = /\b(beforeEnter|beforeEach|beforeRouteEnter|beforeRouteUpdate|beforeRouteLeave|onEnter|canActivate|authGuard)\b/g;
      while ((m = guardRe.exec(scriptText)) !== null) routeGuards.add(m[1]);

      // Vue / React component contracts
      const defPropsRe = /\bdefineProps\s*\(\s*\[([^\]]+)\]/g;
      while ((m = defPropsRe.exec(scriptText)) !== null) {
        const strRe = /['"]([A-Za-z_$][A-Za-z0-9_$-]*)['"]/g;
        let sm;
        while ((sm = strRe.exec(m[1])) !== null) props.add(sm[1]);
      }
      const vuePropsObjRe = /\bprops\s*:\s*(?:\[([^\]]+)\]|\{([^}]*)\})/g;
      while ((m = vuePropsObjRe.exec(scriptText)) !== null) {
        if (m[1]) {
          const strRe = /['"]([A-Za-z_$][A-Za-z0-9_$-]*)['"]/g;
          let sm;
          while ((sm = strRe.exec(m[1])) !== null) props.add(sm[1]);
        } else if (m[2]) {
          const keyRe = /['"]?([A-Za-z_$][A-Za-z0-9_$]*)['"]?\s*:/g;
          let km;
          while ((km = keyRe.exec(m[2])) !== null) props.add(km[1]);
        }
      }
      const reactFnPropsRe = /\bfunction\s+[A-Z][A-Za-z0-9_]*\s*\(\s*\{([^}]+)\}/g;
      while ((m = reactFnPropsRe.exec(scriptText)) !== null) {
        for (const part of m[1].split(',')) {
          const clean = part.trim().split(/[:=]/)[0].trim();
          if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(clean)) props.add(clean);
        }
      }

      const emitRe = /\b(?:defineEmits\s*\(\s*\[([^\]]+)\]|emits\s*:\s*\[([^\]]+)\]|\$?emit\s*\(\s*['"]([^'"]+)['"])/g;
      while ((m = emitRe.exec(scriptText)) !== null) {
        if (m[1] || m[2]) {
          const strRe = /['"]([A-Za-z0-9_:-]+)['"]/g;
          let sm;
          while ((sm = strRe.exec(m[1] || m[2])) !== null) emits.add(sm[1]);
        } else if (m[3]) {
          emits.add(m[3]);
        }
      }

      const piRe = /\b(?:provide|inject)\s*\(\s*['"]?([A-Za-z_$][A-Za-z0-9_$-]*)['"]?/g;
      while ((m = piRe.exec(scriptText)) !== null) provideInject.add(m[1]);

      const ctxRe = /\b(?:createContext|useContext)\s*(?:<[^>]+>)?\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)?/g;
      while ((m = ctxRe.exec(scriptText)) !== null) {
        if (m[1]) contexts.add(m[1]);
      }

      const tplText = isVue ? sfc.template || '' : code;
      const vModelRe = /\bv-model(?::([A-Za-z0-9_-]+))?/g;
      while ((m = vModelRe.exec(tplText)) !== null) vModels.add(m[1] || 'modelValue');

      const slotRe = /<slot\b([^>]*)>/gi;
      while ((m = slotRe.exec(tplText)) !== null) {
        const nameMatch = (m[1] || '').match(/\bname\s*=\s*['"]([^'"]+)['"]/i);
        slots.add(nameMatch ? nameMatch[1] : 'default');
      }
    }

    moduleSignals[modName] = {
      apiHints: [...apiHints].sort(),
      routeHints: [...routeHints].sort(),
      stateActions: [...stateActions].sort(),
      routeGuards: [...routeGuards].sort(),
      componentContracts: {
        props: [...props].sort(),
        emits: [...emits].sort(),
        vModels: [...vModels].sort(),
        slots: [...slots].sort(),
        provideInject: [...provideInject].sort(),
        contexts: [...contexts].sort()
      }
    };
  }

  return moduleSignals;
}

export function probeLegacy({ legacyDir = '../legacy-ref', authRoutePatterns } = {}) {
  const absLegacy = path.resolve(CWD, legacyDir);
  if (!fs.existsSync(absLegacy)) {
    const err = new Error(`未找到老项目目录: ${legacyDir}`);
    err.exitCode = 1;
    throw err;
  }

  const stack = detectStack(absLegacy);
  const dag = buildDependencyGraph(absLegacy, stack.sourceRoot);
  const signals = scanLegacySignals(absLegacy, stack.sourceRoot, { authRoutePatterns });
  const moduleSignals = extractModuleSignals(absLegacy, dag);
  const legacyHead = tryGit(['rev-parse', 'HEAD'], absLegacy);

  const profile = {
    probedAt: new Date().toISOString(),
    legacyDir: toPosixRel(CWD, absLegacy) || legacyDir,
    legacyHead,
    sourceRoot: dag.sourceRoot,
    stack,
    summary: {
      totalFiles: dag.totalFiles,
      totalModules: dag.totalModules,
      cyclesCount: dag.cycles.length,
      sharedComponentsCount: dag.sharedComponentCandidates.length,
      waveCounts: [0, 1, 2, 3, 4].reduce((acc, w) => {
        acc[`wave${w}`] = dag.waveOrder.filter((m) => m.wave === w).length;
        return acc;
      }, {})
    },
    ...signals,
    moduleSignals
  };

  ensureDir(MIGRATE_DIR);
  writeJson(path.join(MIGRATE_DIR, 'legacy-profile.json'), profile);
  writeJson(path.join(MIGRATE_DIR, 'dependency-dag.json'), dag);

  const waveLines = [0, 1, 2, 3, 4].map((w) => {
    const mods = dag.waveOrder.filter((m) => m.wave === w);
    return `- **Wave ${w}**（${mods.length} 个模块）：${mods.map((m) => `\`${m.name}\``).join(', ') || '无'}`;
  });
  const md = [
    '# 老项目业务与依赖拓扑探测报告（自动生成）',
    '',
    `- 老项目目录：\`${profile.legacyDir}\`（源码根：\`${profile.sourceRoot}\`）`,
    `- 当前技术栈：**${stack.framework}**${stack.frameworkVersion ? ` (${stack.frameworkVersion})` : ''} | 构建：\`${stack.bundler}\` | 状态库：\`${stack.stateLib}\` | 路由：\`${stack.routerLib}\``,
    `- 规模统计：**${dag.totalFiles}** 个源码文件，聚合为 **${dag.totalModules}** 个模块，检出 **${dag.cycles.length}** 处循环依赖，**${dag.sharedComponentCandidates.length}** 个高频复用组件`,
    `- 鉴权信号：\`${signals.authSignals.mechanisms.join(', ')}\`（需登录：\`${signals.authSignals.needsAuth ? '是' : '否'}\`）`,
    '',
    '## 拓扑波次分布（Wave 0 → 4）',
    ...waveLines,
    '',
    '## 循环依赖预警',
    ...(dag.cycles.length ? dag.cycles.map((c) => `- 🔄 ${c.join(' ↔ ')}`) : ['- 无']),
    '',
    '## 高频复用公共组件候选（建议在 Wave 3 优先映射/迁移）',
    ...(dag.sharedComponentCandidates.length
      ? dag.sharedComponentCandidates.slice(0, 20).map((c) => `- \`${c.file}\`（被 ${c.importedByCount} 处引用）`)
      : ['- 无'])
  ];
  fs.writeFileSync(path.join(MIGRATE_DIR, 'legacy-summary.md'), md.join('\n') + '\n', 'utf8');

  appendJsonl(path.join(MIGRATE_DIR, 'history.jsonl'), 'LEGACY_PROBED', {
    legacyDir: profile.legacyDir,
    framework: stack.framework,
    totalFiles: dag.totalFiles,
    totalModules: dag.totalModules,
    cyclesCount: dag.cycles.length
  });

  return { profile, dag };
}
