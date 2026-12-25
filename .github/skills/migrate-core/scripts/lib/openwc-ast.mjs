/**
 * Open Web Components / Lit / Custom Elements AST & preflight analyzer.
 */
import { loadTypeScript } from './fs-git.mjs';

const BUILTIN_BASE_CLASSES = /^(Error|Map|Set|Array|Object|React\.Component|Component|PureComponent)$/;
const WC_BASE_NAME_RE = /^(LitElement|HTMLElement|ReactiveElement|FastElement|[A-Z]\w*Element)$/;
const CUSTOM_TAG_RE = /<([a-z][a-z0-9]*-[a-z0-9-]+)[\s>/]/g;
const OPENWC_PKG_RE = /^(lit|lit-element|lit-html|@lit\/|@lit-labs\/|@open-wc\/)/;
const MUTATING_METHODS = new Set(['push', 'splice', 'sort', 'reverse', 'pop', 'shift', 'unshift']);

function unwrapExpr(ts, node) {
  let cur = node;
  while (
    cur &&
    (ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      (typeof ts.isSatisfiesExpression === 'function' && ts.isSatisfiesExpression(cur)) ||
      ts.isNonNullExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
}

function getDecorators(ts, node) {
  if (typeof ts.canHaveDecorators === 'function' && ts.canHaveDecorators(node)) {
    return ts.getDecorators(node) || [];
  }
  return [];
}

function getDecoratorName(ts, decorator) {
  const expr = unwrapExpr(ts, decorator.expression);
  const target = ts.isCallExpression(expr) ? unwrapExpr(ts, expr.expression) : expr;
  if (ts.isIdentifier(target)) return target.text;
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  return null;
}

function getDecoratorFirstStringArg(ts, decorator) {
  const expr = unwrapExpr(ts, decorator.expression);
  if (!ts.isCallExpression(expr) || !expr.arguments.length) return null;
  const arg0 = unwrapExpr(ts, expr.arguments[0]);
  if (ts.isStringLiteral(arg0) || ts.isNoSubstitutionTemplateLiteral(arg0)) {
    return arg0.text;
  }
  return null;
}

function isTaggedTemplateNamed(ts, sf, tagExpr, name) {
  const text = unwrapExpr(ts, tagExpr).getText(sf).replace(/\s+/g, '');
  return text === name || text.endsWith(`.${name}`);
}

function extractCustomTagsFromTemplateText(text, outSet) {
  let m;
  CUSTOM_TAG_RE.lastIndex = 0;
  while ((m = CUSTOM_TAG_RE.exec(text)) !== null) {
    outSet.add(m[1]);
  }
}

function getBaseClassInfo(ts, sf, clsNode) {
  const extClause = clsNode.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword);
  if (!extClause || !extClause.types.length) return null;
  const expr = unwrapExpr(ts, extClause.types[0].expression);
  const rawName = expr.getText(sf).replace(/\s+/g, '');
  const candidates = [];
  if (ts.isIdentifier(expr)) {
    candidates.push(expr.text);
  } else if (ts.isPropertyAccessExpression(expr)) {
    candidates.push(rawName, expr.name.text);
  } else if (ts.isCallExpression(expr)) {
    for (const arg of expr.arguments) {
      const u = unwrapExpr(ts, arg);
      if (ts.isIdentifier(u)) candidates.push(u.text);
      else if (ts.isPropertyAccessExpression(u)) candidates.push(u.name.text);
    }
  }
  return { rawName, expr, candidates };
}

function collectDefinedCustomElements(ts, sf) {
  const definedTags = new Set();
  const definedClassNames = new Set();
  const definedClassExprs = new Set();

  const collectClassArg = (argNode) => {
    const u = unwrapExpr(ts, argNode);
    if (ts.isClassExpression(u)) {
      definedClassExprs.add(u);
    } else if (ts.isIdentifier(u)) {
      definedClassNames.add(u.text);
    } else if (ts.isCallExpression(u)) {
      for (const innerArg of u.arguments) collectClassArg(innerArg);
    }
  };

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpr(ts, node.expression).getText(sf).replace(/\s+/g, '');
      if (/(^|\.)customElements\.define$/.test(callee) && node.arguments.length >= 1) {
        const tagArg = unwrapExpr(ts, node.arguments[0]);
        if (ts.isStringLiteral(tagArg) || ts.isNoSubstitutionTemplateLiteral(tagArg)) {
          if (/^[a-z][a-z0-9-]*-[a-z0-9-]+$/.test(tagArg.text)) {
            definedTags.add(tagArg.text);
          }
        }
        if (node.arguments.length >= 2) collectClassArg(node.arguments[1]);
      }
    }
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      for (const dec of getDecorators(ts, node)) {
        if (getDecoratorName(ts, dec) === 'customElement') {
          const tag = getDecoratorFirstStringArg(ts, dec);
          if (tag && /^[a-z][a-z0-9-]*-[a-z0-9-]+$/.test(tag)) definedTags.add(tag);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return { definedTags, definedClassNames, definedClassExprs };
}

function getClassLocalName(ts, clsNode) {
  if (clsNode.name && ts.isIdentifier(clsNode.name)) return clsNode.name.text;
  if (clsNode.parent && ts.isVariableDeclaration(clsNode.parent) && ts.isIdentifier(clsNode.parent.name)) {
    return clsNode.parent.name.text;
  }
  return null;
}

function methodContainsHtmlTemplate(ts, sf, methodNode) {
  if (!methodNode.body) return false;
  let found = false;
  const walk = (n) => {
    if (found) return;
    if (ts.isTaggedTemplateExpression(n) && isTaggedTemplateNamed(ts, sf, n.tag, 'html')) {
      found = true;
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(methodNode.body);
  return found;
}

function isWebComponentClass(ts, sf, clsNode, definedInfo) {
  for (const dec of getDecorators(ts, clsNode)) {
    if (getDecoratorName(ts, dec) === 'customElement') return true;
  }

  if (definedInfo.definedClassExprs.has(clsNode)) return true;
  const localName = getClassLocalName(ts, clsNode);
  if (localName && definedInfo.definedClassNames.has(localName)) return true;

  const baseInfo = getBaseClassInfo(ts, sf, clsNode);
  if (baseInfo && baseInfo.candidates.some((c) => WC_BASE_NAME_RE.test(c))) {
    return true;
  }

  for (const member of clsNode.members || []) {
    if (ts.isMethodDeclaration(member) && member.name) {
      const mName = member.name.getText(sf);
      if (mName === 'connectedCallback' || mName === 'createRenderRoot') return true;
      if (mName === 'render' && methodContainsHtmlTemplate(ts, sf, member)) return true;
    }
  }

  return false;
}

function addObjectLiteralKeys(ts, sf, objNode, outSet) {
  for (const prop of objNode.properties) {
    if (
      (ts.isPropertyAssignment(prop) ||
        ts.isShorthandPropertyAssignment(prop) ||
        ts.isMethodDeclaration(prop)) &&
      prop.name
    ) {
      outSet.add(prop.name.getText(sf).replace(/^['"]|['"]$/g, ''));
    }
  }
}

function collectReactiveProps(ts, sf, clsNode) {
  const reactiveProps = new Set();
  for (const member of clsNode.members || []) {
    if (ts.isPropertyDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
      const hasReactiveDec = getDecorators(ts, member).some((d) => {
        const name = getDecoratorName(ts, d);
        return name === 'property' || name === 'state';
      });
      if (hasReactiveDec && member.name) {
        reactiveProps.add(member.name.getText(sf).replace(/^['"]|['"]$/g, ''));
      }
    }

    if (
      ts.isPropertyDeclaration(member) &&
      member.name?.getText(sf) === 'properties' &&
      member.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword) &&
      member.initializer
    ) {
      const init = unwrapExpr(ts, member.initializer);
      if (ts.isObjectLiteralExpression(init)) {
        addObjectLiteralKeys(ts, sf, init, reactiveProps);
      }
    } else if (
      ts.isGetAccessorDeclaration(member) &&
      member.name?.getText(sf) === 'properties' &&
      member.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword) &&
      member.body
    ) {
      const walkGetter = (n) => {
        if (ts.isReturnStatement(n) && n.expression) {
          const retExpr = unwrapExpr(ts, n.expression);
          if (ts.isObjectLiteralExpression(retExpr)) {
            addObjectLiteralKeys(ts, sf, retExpr, reactiveProps);
          }
          return;
        }
        if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isClassLike(n)) {
          return;
        }
        ts.forEachChild(n, walkGetter);
      };
      walkGetter(member.body);
    }
  }
  return reactiveProps;
}

export function extractOpenWcMetadata(code, ts = null) {
  const resolvedTs = ts || loadTypeScript([], { optional: true });
  const definedTags = new Set();
  const baseClasses = new Map();
  const usedCustomTags = new Set();
  const reactiveProps = new Set();
  let hasOpenWcSyntax = false;

  if (resolvedTs) {
    const sf = resolvedTs.createSourceFile(
      'openwc.ts',
      code,
      resolvedTs.ScriptTarget.Latest,
      true,
      resolvedTs.ScriptKind.TS
    );
    const importFrom = new Map();
    const definedInfo = collectDefinedCustomElements(resolvedTs, sf);
    for (const tag of definedInfo.definedTags) definedTags.add(tag);
    if (definedInfo.definedTags.size > 0) hasOpenWcSyntax = true;

    const visit = (node) => {
      if (resolvedTs.isImportDeclaration(node) && resolvedTs.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        if (OPENWC_PKG_RE.test(spec)) hasOpenWcSyntax = true;
        const clause = node.importClause;
        if (clause) {
          if (clause.name) importFrom.set(clause.name.text, spec);
          if (clause.namedBindings) {
            if (resolvedTs.isNamedImports(clause.namedBindings)) {
              for (const el of clause.namedBindings.elements) {
                importFrom.set(el.name.text, spec);
              }
            } else if (resolvedTs.isNamespaceImport(clause.namedBindings)) {
              importFrom.set(clause.namedBindings.name.text, spec);
            }
          }
        }
      }

      if (resolvedTs.isTaggedTemplateExpression(node)) {
        if (isTaggedTemplateNamed(resolvedTs, sf, node.tag, 'html')) {
          hasOpenWcSyntax = true;
          const tpl = node.template;
          if (resolvedTs.isNoSubstitutionTemplateLiteral(tpl)) {
            extractCustomTagsFromTemplateText(tpl.text, usedCustomTags);
          } else if (resolvedTs.isTemplateExpression(tpl)) {
            extractCustomTagsFromTemplateText(tpl.head.text, usedCustomTags);
            for (const span of tpl.templateSpans) {
              extractCustomTagsFromTemplateText(span.literal.text, usedCustomTags);
            }
          }
        } else if (isTaggedTemplateNamed(resolvedTs, sf, node.tag, 'css')) {
          hasOpenWcSyntax = true;
        }
      }

      if (
        (resolvedTs.isClassDeclaration(node) || resolvedTs.isClassExpression(node)) &&
        isWebComponentClass(resolvedTs, sf, node, definedInfo)
      ) {
        hasOpenWcSyntax = true;
        const baseInfo = getBaseClassInfo(resolvedTs, sf, node);
        if (baseInfo && !BUILTIN_BASE_CLASSES.test(baseInfo.rawName)) {
          baseClasses.set(baseInfo.rawName, importFrom.get(baseInfo.rawName) || null);
        }
        for (const p of collectReactiveProps(resolvedTs, sf, node)) {
          reactiveProps.add(p);
        }
      }

      resolvedTs.forEachChild(node, visit);
    };
    visit(sf);

    return {
      definedTags: [...definedTags],
      baseClasses: [...baseClasses.entries()].map(([name, source]) => ({ name, source })),
      usedCustomTags: [...usedCustomTags],
      reactiveProps: [...reactiveProps],
      hasOpenWcSyntax
    };
  }

  // Regex fallback when TypeScript is unavailable
  let m;
  const ceDefineRe = /customElements\.define\s*\(\s*['"]([a-z][a-z0-9-]*-[a-z0-9-]+)['"]/g;
  while ((m = ceDefineRe.exec(code)) !== null) {
    definedTags.add(m[1]);
    hasOpenWcSyntax = true;
  }

  const ceDecRe = /@customElement\s*\(\s*['"]([a-z][a-z0-9-]*-[a-z0-9-]+)['"]\s*\)/g;
  while ((m = ceDecRe.exec(code)) !== null) {
    definedTags.add(m[1]);
    hasOpenWcSyntax = true;
  }

  const importFrom = new Map();
  const impRe = /import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = impRe.exec(code)) !== null) {
    const spec = m[2];
    if (OPENWC_PKG_RE.test(spec)) hasOpenWcSyntax = true;
    for (const part of m[1].split(',')) {
      const cleaned = part.trim().split(/\s+as\s+/);
      const localName = (cleaned[1] || cleaned[0] || '').trim();
      if (localName) importFrom.set(localName, spec);
    }
  }
  const defImpRe = /import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = defImpRe.exec(code)) !== null) {
    if (OPENWC_PKG_RE.test(m[2])) hasOpenWcSyntax = true;
    if (!importFrom.has(m[1])) importFrom.set(m[1], m[2]);
  }

  const extRe = /class\s*(?:[A-Za-z_$][A-Za-z0-9_$]*)?\s+extends\s+([A-Za-z_$][A-Za-z0-9_$.]*)/g;
  while ((m = extRe.exec(code)) !== null) {
    const base = m[1];
    if (WC_BASE_NAME_RE.test(base) && !BUILTIN_BASE_CLASSES.test(base)) {
      baseClasses.set(base, importFrom.get(base) || null);
      hasOpenWcSyntax = true;
    }
  }

  if (/\b(?:html|css)`/.test(code)) hasOpenWcSyntax = true;
  const htmlTagRe = /html`([\s\S]*?)`/g;
  while ((m = htmlTagRe.exec(code)) !== null) {
    extractCustomTagsFromTemplateText(m[1], usedCustomTags);
  }

  const propDecRe = /@(?:property|state)(?:\s*\([^)]*\))?\s*(?:public|private|protected|declare|readonly)?\s*([A-Za-z_$][A-Za-z0-9_$]*)/g;
  while ((m = propDecRe.exec(code)) !== null) reactiveProps.add(m[1]);

  return {
    definedTags: [...definedTags],
    baseClasses: [...baseClasses.entries()].map(([name, source]) => ({ name, source })),
    usedCustomTags: [...usedCustomTags],
    reactiveProps: [...reactiveProps],
    hasOpenWcSyntax
  };
}

export function extractOpenWcTemplateDecisions(ts, sf, relFile, locOf, nextFingerprint, extractFeatures) {
  const decisions = [];

  const pushDec = (node, kindName, exprNode, rawOverride = null) => {
    const raw = (rawOverride || exprNode.getText(sf)).replace(/\s+/g, ' ').slice(0, 140);
    const { tokens, literals } = extractFeatures(exprNode);
    const info = locOf(node);
    const normSig = `${[...tokens].sort().join(',')}|${[...literals].sort().join(',')}|${raw.replace(/\s+/g, '')}`;
    decisions.push({
      kind: kindName,
      raw,
      tokens,
      literals,
      fp: nextFingerprint('DEC', info.relFile, info.scope, kindName, normSig),
      ...info
    });
  };

  const visit = (node) => {
    if (ts.isTaggedTemplateExpression(node)) {
      const tagText = node.tag.getText(sf).replace(/\s+/g, '');
      if (tagText === 'html' || tagText.endsWith('.html')) {
        const tpl = node.template;
        if (ts.isTemplateExpression(tpl)) {
          let prevLiteral = tpl.head.text;
          for (const span of tpl.templateSpans) {
            const expr = span.expression;
            const boolAttrMatch = prevLiteral.match(/\?([a-zA-Z0-9_-]+)\s*=\s*$/);
            if (boolAttrMatch) {
              pushDec(expr, 'openwc-bool-attr', expr, `?${boolAttrMatch[1]}=${expr.getText(sf)}`);
            } else if (
              ts.isBinaryExpression(expr) &&
              (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
            ) {
              pushDec(expr, 'openwc-tpl-guard', expr.left);
            } else if (ts.isCallExpression(expr)) {
              const callee = expr.expression.getText(sf).replace(/\s+/g, '');
              if ((callee === 'when' || callee.endsWith('.when')) && expr.arguments.length >= 2) {
                pushDec(expr, 'openwc-when', expr.arguments[0]);
              }
            }
            prevLiteral = span.literal.text;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return decisions;
}

function getPropertyKeyName(ts, sf, prop) {
  if (ts.isSpreadAssignment(prop)) return '...';
  if (!prop.name) return null;
  if (ts.isIdentifier(prop.name) || ts.isPrivateIdentifier(prop.name)) return prop.name.text;
  if (ts.isStringLiteral(prop.name) || ts.isNumericLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name)) {
    return prop.name.text;
  }
  return prop.name.getText(sf).replace(/\s+/g, '');
}

function extractCustomEventOpts(ts, sf, optsArg) {
  let detailShape = 'none';
  let bubbles = '0';
  let composed = '0';

  const opts = optsArg ? unwrapExpr(ts, optsArg) : null;
  if (opts && ts.isObjectLiteralExpression(opts)) {
    for (const prop of opts.properties) {
      if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
      const key = getPropertyKeyName(ts, sf, prop);
      if (key === 'detail') {
        const val = ts.isPropertyAssignment(prop) ? unwrapExpr(ts, prop.initializer) : prop.name;
        if (ts.isObjectLiteralExpression(val)) {
          const dKeys = new Set();
          for (const dp of val.properties) {
            const dk = getPropertyKeyName(ts, sf, dp);
            if (dk) dKeys.add(dk);
          }
          detailShape = `{${[...dKeys].sort().join(',')}}`;
        } else {
          detailShape = val.getText(sf).replace(/\s+/g, '').slice(0, 60);
        }
      } else if (key === 'bubbles') {
        const val = ts.isPropertyAssignment(prop) ? unwrapExpr(ts, prop.initializer) : null;
        bubbles = val && val.kind === ts.SyntaxKind.TrueKeyword ? '1' : '0';
      } else if (key === 'composed') {
        const val = ts.isPropertyAssignment(prop) ? unwrapExpr(ts, prop.initializer) : null;
        composed = val && val.kind === ts.SyntaxKind.TrueKeyword ? '1' : '0';
      }
    }
  }

  return { detailShape, bubbles, composed };
}

export function extractOpenWcEffects(ts, sf, relFile, locOf, nextFingerprint) {
  const effects = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(sf).replace(/\s+/g, '');
      if (/(^|\.)dispatchEvent$/.test(callee) && node.arguments.length >= 1) {
        const arg0 = unwrapExpr(ts, node.arguments[0]);
        if (ts.isNewExpression(arg0) && arg0.expression.getText(sf).trim() === 'CustomEvent') {
          const evtArg = arg0.arguments?.[0] ? unwrapExpr(ts, arg0.arguments[0]) : null;
          const evtName = evtArg
            ? ts.isStringLiteral(evtArg) || ts.isNoSubstitutionTemplateLiteral(evtArg)
              ? evtArg.text
              : evtArg.getText(sf).replace(/^['"]|['"]$/g, '')
            : '(dynamic)';
          const { detailShape, bubbles, composed } = extractCustomEventOpts(ts, sf, arg0.arguments?.[1]);
          const info = locOf(node);
          const key = `customEvent(${evtName}|detail:${detailShape}|b:${bubbles}|c:${composed})`;
          effects.push({
            category: 'CustomEvent',
            key,
            fp: nextFingerprint('EFF', info.relFile, info.scope, 'CustomEvent', key),
            ...info
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return effects;
}

function methodReturnsThisOnly(ts, methodNode) {
  if (!methodNode || !methodNode.body) return false;
  let found = false;
  const walk = (n) => {
    if (found) return;
    if (ts.isReturnStatement(n) && n.expression) {
      const expr = unwrapExpr(ts, n.expression);
      if (expr.kind === ts.SyntaxKind.ThisKeyword) {
        found = true;
      }
      return;
    }
    if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isClassLike(n)) {
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(methodNode.body);
  return found;
}

function hasSignalOption(ts, sf, callNode) {
  const arg2 = callNode.arguments?.[2] ? unwrapExpr(ts, callNode.arguments[2]) : null;
  if (!arg2 || !ts.isObjectLiteralExpression(arg2)) return false;
  return arg2.properties.some((p) => {
    if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) return false;
    return getPropertyKeyName(ts, sf, p) === 'signal';
  });
}

function collectResourceOps(ts, sf, bodyNode) {
  const listeners = new Map();
  const removals = new Map();
  const setIntervals = [];
  let clearIntervalCount = 0;
  const subscribes = [];
  let unsubscribeCount = 0;
  let hasAbortCall = false;

  const walk = (n) => {
    if (ts.isCallExpression(n)) {
      const callee = unwrapExpr(ts, n.expression);
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const rawRecvText = callee.expression.getText(sf).replace(/\s+/g, '');
        const recvText = rawRecvText === 'this.shadowRoot' ? 'this.renderRoot' : rawRecvText;
        if (method === 'addEventListener' && n.arguments.length >= 1) {
          const evtArg = unwrapExpr(ts, n.arguments[0]);
          const evtKey =
            ts.isStringLiteral(evtArg) || ts.isNoSubstitutionTemplateLiteral(evtArg)
              ? evtArg.text
              : evtArg.getText(sf).replace(/\s+/g, '');
          const key = `${recvText}::${evtKey}`;
          if (!listeners.has(key)) listeners.set(key, []);
          listeners.get(key).push({ node: n, hasSignal: hasSignalOption(ts, sf, n), evtKey, recvText: rawRecvText });
        } else if (method === 'removeEventListener' && n.arguments.length >= 1) {
          const evtArg = unwrapExpr(ts, n.arguments[0]);
          const evtKey =
            ts.isStringLiteral(evtArg) || ts.isNoSubstitutionTemplateLiteral(evtArg)
              ? evtArg.text
              : evtArg.getText(sf).replace(/\s+/g, '');
          const key = `${recvText}::${evtKey}`;
          removals.set(key, (removals.get(key) || 0) + 1);
        } else if (method === 'subscribe') {
          subscribes.push(n);
        } else if (method === 'unsubscribe') {
          unsubscribeCount++;
        } else if (method === 'abort') {
          hasAbortCall = true;
        } else if (method === 'setInterval') {
          setIntervals.push(n);
        } else if (method === 'clearInterval') {
          clearIntervalCount++;
        }
      } else if (ts.isIdentifier(callee)) {
        if (callee.text === 'setInterval') setIntervals.push(n);
        else if (callee.text === 'clearInterval') clearIntervalCount++;
      }
    }
    ts.forEachChild(n, walk);
  };

  if (bodyNode) walk(bodyNode);
  return { listeners, removals, setIntervals, clearIntervalCount, subscribes, unsubscribeCount, hasAbortCall };
}

export function scanOpenWcPreflight(ts, sf, code, relFile, modInfo = { name: '(unmapped)', layer: null }) {
  const findings = [];
  const push = (node, rule, severity, advice) => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    findings.push({
      rule,
      severity,
      file: relFile,
      line,
      loc: `${relFile}:${line}`,
      module: modInfo.name,
      layer: modInfo.layer,
      snippet: node.getText(sf).replace(/\s+/g, ' ').slice(0, 120),
      advice
    });
  };

  const definedInfo = collectDefinedCustomElements(ts, sf);

  const inspectClass = (clsNode) => {
    const createRenderRootMethod = clsNode.members.find(
      (m) => ts.isMethodDeclaration(m) && m.name?.getText(sf) === 'createRenderRoot'
    );
    const isLightDom = methodReturnsThisOnly(ts, createRenderRootMethod);
    const reactiveProps = collectReactiveProps(ts, sf, clsNode);

    let updatedMethod = null;
    let connectedMethod = null;
    let disconnectedMethod = null;

    for (const member of clsNode.members) {
      if (ts.isMethodDeclaration(member) && member.name) {
        const mName = member.name.getText(sf);
        if (mName === 'updated') updatedMethod = member;
        if (mName === 'connectedCallback') connectedMethod = member;
        if (mName === 'disconnectedCallback') disconnectedMethod = member;
      }
    }

    // Rule 1: OPENWC_UPDATED_UNCONDITIONAL_STATE_WRITE (HIGH)
    if (updatedMethod && updatedMethod.body && reactiveProps.size > 0) {
      const walkUpdated = (n, inGuard) => {
        if (ts.isIfStatement(n)) {
          walkUpdated(n.expression, inGuard);
          walkUpdated(n.thenStatement, true);
          if (n.elseStatement) walkUpdated(n.elseStatement, inGuard);
          return;
        }
        if (ts.isConditionalExpression(n) || ts.isSwitchStatement(n)) {
          ts.forEachChild(n, (c) => walkUpdated(c, true));
          return;
        }
        if (
          !inGuard &&
          ts.isBinaryExpression(n) &&
          n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(n.left) &&
          n.left.expression.kind === ts.SyntaxKind.ThisKeyword
        ) {
          const propName = n.left.name.text;
          if (reactiveProps.has(propName)) {
            push(
              n,
              'OPENWC_UPDATED_UNCONDITIONAL_STATE_WRITE',
              'HIGH',
              `updated() 中无条件写入响应式属性 [this.${propName}]，易引发 Lit 无限更新循环，请包裹 if (changedProperties.has(...))`
            );
          }
        }
        ts.forEachChild(n, (c) => walkUpdated(c, inGuard));
      };
      walkUpdated(updatedMethod.body, false);
    }

    // Rule 2: OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP (HIGH)
    if (connectedMethod && connectedMethod.body) {
      const connOps = collectResourceOps(ts, sf, connectedMethod.body);
      const discOps = collectResourceOps(ts, sf, disconnectedMethod?.body || null);

      for (const [key, addedList] of connOps.listeners.entries()) {
        const nonAborted = discOps.hasAbortCall ? addedList.filter((a) => !a.hasSignal) : addedList;
        const removedCount = discOps.removals.get(key) || 0;
        if (nonAborted.length > removedCount) {
          const sample = nonAborted[0];
          push(
            sample.node,
            'OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP',
            'HIGH',
            `connectedCallback() 对 ${sample.recvText}.addEventListener('${sample.evtKey}') 注册 ${nonAborted.length} 次，但 disconnectedCallback() 仅清理 ${removedCount} 次`
          );
        }
      }

      if (connOps.setIntervals.length > discOps.clearIntervalCount) {
        push(
          connOps.setIntervals[0],
          'OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP',
          'HIGH',
          `connectedCallback() 调用 setInterval ${connOps.setIntervals.length} 次，但 disconnectedCallback() 仅调用 clearInterval ${discOps.clearIntervalCount} 次`
        );
      }

      if (connOps.subscribes.length > discOps.unsubscribeCount) {
        push(
          connOps.subscribes[0],
          'OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP',
          'HIGH',
          `connectedCallback() 调用 subscribe ${connOps.subscribes.length} 次，但 disconnectedCallback() 仅调用 unsubscribe ${discOps.unsubscribeCount} 次`
        );
      }
    }

    // Walk class methods for Rules 3, 4, 5
    for (const member of clsNode.members) {
      if (!ts.isMethodDeclaration(member) || !member.body) continue;
      const bodyText = member.body.getText(sf);
      const hasRequestUpdate = /\bthis\.requestUpdate\s*\(/.test(bodyText);

      const walkMethod = (n) => {
        // Rule 3: OPENWC_MUTATE_REACTIVE_PROP_WITHOUT_UPDATE (MEDIUM)
        if (
          !hasRequestUpdate &&
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          MUTATING_METHODS.has(n.expression.name.text) &&
          ts.isPropertyAccessExpression(n.expression.expression) &&
          n.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword
        ) {
          const propName = n.expression.expression.name.text;
          if (reactiveProps.has(propName)) {
            push(
              n,
              'OPENWC_MUTATE_REACTIVE_PROP_WITHOUT_UPDATE',
              'MEDIUM',
              `原地修改响应式属性 [this.${propName}.${n.expression.name.text}] 且未调用 this.requestUpdate()，请改为返回新数组引用`
            );
          }
        }

        // Rule 4: OPENWC_CUSTOMEVENT_NOT_COMPOSED (MEDIUM)
        if (!isLightDom && ts.isNewExpression(n) && n.expression.getText(sf).trim() === 'CustomEvent') {
          const { bubbles, composed } = extractCustomEventOpts(ts, sf, n.arguments?.[1]);
          if (bubbles !== '1' || composed !== '1') {
            push(
              n,
              'OPENWC_CUSTOMEVENT_NOT_COMPOSED',
              'MEDIUM',
              'Shadow DOM 组件派发 CustomEvent 缺少 { bubbles: true, composed: true }，父级宿主可能收不到事件'
            );
          }
        }

        // Rule 5: OPENWC_UNSCOPED_DOCUMENT_QUERY (MEDIUM)
        if (!isLightDom && ts.isCallExpression(n)) {
          const c = n.expression.getText(sf).replace(/\s+/g, '');
          if (/^document\.(querySelector|querySelectorAll|getElementById)$/.test(c)) {
            push(
              n,
              'OPENWC_UNSCOPED_DOCUMENT_QUERY',
              'MEDIUM',
              `Shadow DOM Web Component 内调用 ${c}，穿透不到 shadowRoot 内部节点，请改用 this.renderRoot / this.shadowRoot`
            );
          }
        }

        ts.forEachChild(n, walkMethod);
      };
      walkMethod(member.body);
    }
  };

  const visit = (node) => {
    if (
      (ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
      isWebComponentClass(ts, sf, node, definedInfo)
    ) {
      inspectClass(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return findings;
}
