/**
 * Open Web Components / Lit / Custom Elements AST & preflight analyzer.
 */

export function extractOpenWcMetadata(code) {
  const definedTags = new Set();
  const baseClasses = new Map();
  const usedCustomTags = new Set();
  const reactiveProps = new Set();

  let m;
  const ceDefineRe = /customElements\.define\s*\(\s*['"]([a-z][a-z0-9-]*-[a-z0-9-]+)['"]/g;
  while ((m = ceDefineRe.exec(code)) !== null) definedTags.add(m[1]);

  const ceDecRe = /@customElement\s*\(\s*['"]([a-z][a-z0-9-]*-[a-z0-9-]+)['"]\s*\)/g;
  while ((m = ceDecRe.exec(code)) !== null) definedTags.add(m[1]);

  // Pair imported base classes with `class X extends BaseClass`
  const importFrom = new Map();
  const impRe = /import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = impRe.exec(code)) !== null) {
    const spec = m[2];
    for (const part of m[1].split(',')) {
      const cleaned = part.trim().split(/\s+as\s+/);
      const localName = (cleaned[1] || cleaned[0] || '').trim();
      if (localName) importFrom.set(localName, spec);
    }
  }
  const defImpRe = /import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = defImpRe.exec(code)) !== null) {
    if (!importFrom.has(m[1])) importFrom.set(m[1], m[2]);
  }

  const extRe = /class\s+[A-Za-z_$][A-Za-z0-9_$]*\s+extends\s+([A-Za-z_$][A-Za-z0-9_$.]*)/g;
  while ((m = extRe.exec(code)) !== null) {
    const base = m[1];
    if (!/^(Error|Map|Set|Array|Object|React\.Component|Component|PureComponent)$/.test(base)) {
      baseClasses.set(base, importFrom.get(base) || null);
    }
  }

  const htmlTagRe = /html`([\s\S]*?)`/g;
  while ((m = htmlTagRe.exec(code)) !== null) {
    const tpl = m[1];
    const tagRe = /<([a-z][a-z0-9]*-[a-z0-9-]+)[\s>/]/g;
    let tm;
    while ((tm = tagRe.exec(tpl)) !== null) usedCustomTags.add(tm[1]);
  }

  const propDecRe = /@(?:property|state)\s*\([^)]*\)\s*(?:public|private|protected|declare|readonly)?\s*([A-Za-z_$][A-Za-z0-9_$]*)/g;
  while ((m = propDecRe.exec(code)) !== null) reactiveProps.add(m[1]);

  return {
    definedTags: [...definedTags],
    baseClasses: [...baseClasses.entries()].map(([name, source]) => ({ name, source })),
    usedCustomTags: [...usedCustomTags],
    reactiveProps: [...reactiveProps]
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
            // ?disabled=${cond}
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

export function extractOpenWcEffects(ts, sf, relFile, locOf, nextFingerprint) {
  const effects = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(sf).replace(/\s+/g, '');
      if (/(^|\.)dispatchEvent$/.test(callee) && node.arguments.length >= 1) {
        const arg0 = node.arguments[0];
        if (ts.isNewExpression(arg0) && arg0.expression.getText(sf).trim() === 'CustomEvent') {
          const evtArg = arg0.arguments?.[0];
          const evtName = evtArg ? evtArg.getText(sf).replace(/^['"]|['"]$/g, '') : '(dynamic)';
          const info = locOf(node);
          const key = `customEvent(${evtName})`;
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

const MUTATING_METHODS = new Set(['push', 'splice', 'sort', 'reverse', 'pop', 'shift', 'unshift']);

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

  const inspectClass = (clsNode) => {
    const isLightDom = clsNode.members.some(
      (m) =>
        ts.isMethodDeclaration(m) &&
        m.name.getText(sf) === 'createRenderRoot' &&
        /return\s+this\s*;?/.test(m.body ? m.body.getText(sf) : '')
    );

    const reactiveProps = new Set();
    let updatedMethod = null;
    let connectedMethod = null;
    let disconnectedMethod = null;

    for (const member of clsNode.members) {
      if (ts.isPropertyDeclaration(member) && member.name) {
        const decorators = ts.canHaveDecorators(member) ? ts.getDecorators(member) || [] : [];
        const hasReactiveDec = decorators.some((d) =>
          /^@(?:property|state)\b/.test(d.getText(sf).trim())
        );
        if (hasReactiveDec) reactiveProps.add(member.name.getText(sf));
        if (
          member.name.getText(sf) === 'properties' &&
          member.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword) &&
          member.initializer &&
          ts.isObjectLiteralExpression(member.initializer)
        ) {
          for (const p of member.initializer.properties) {
            if (ts.isPropertyAssignment(p) && p.name) {
              reactiveProps.add(p.name.getText(sf).replace(/^['"]|['"]$/g, ''));
            }
          }
        }
      } else if (ts.isGetAccessorDeclaration(member) && member.name?.getText(sf) === 'properties') {
        const bodyText = member.body?.getText(sf) || '';
        const keyRe = /['"]?([A-Za-z_$][A-Za-z0-9_$]*)['"]?\s*:\s*\{/g;
        let km;
        while ((km = keyRe.exec(bodyText)) !== null) reactiveProps.add(km[1]);
      } else if (ts.isMethodDeclaration(member) && member.name) {
        const mName = member.name.getText(sf);
        if (mName === 'updated') updatedMethod = member;
        if (mName === 'connectedCallback') connectedMethod = member;
        if (mName === 'disconnectedCallback') disconnectedMethod = member;
      }
    }

    // Rule 1: OPENWC_UPDATED_UNCONDITIONAL_STATE_WRITE (HIGH)
    if (updatedMethod && updatedMethod.body) {
      const walkUpdated = (n, inGuard) => {
        if (ts.isIfStatement(n) || ts.isConditionalExpression(n) || ts.isSwitchStatement(n)) {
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
          if (reactiveProps.size === 0 || reactiveProps.has(propName)) {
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
      const connText = connectedMethod.body.getText(sf);
      const discText = disconnectedMethod?.body?.getText(sf) || '';
      const checks = [
        { add: /\baddEventListener\s*\(/, rem: /\bremoveEventListener\s*\(/, label: 'addEventListener' },
        { add: /\bsetInterval\s*\(/, rem: /\bclearInterval\s*\(/, label: 'setInterval' },
        { add: /\.subscribe\s*\(/, rem: /\.unsubscribe\s*\(/, label: 'subscribe' }
      ];
      for (const chk of checks) {
        if (chk.add.test(connText) && !chk.rem.test(discText)) {
          push(
            connectedMethod,
            'OPENWC_LISTENER_NO_DISCONNECTED_CLEANUP',
            'HIGH',
            `connectedCallback() 注册了 ${chk.label}，但 disconnectedCallback() 缺失对应清理，易造成内存泄漏与重复触发`
          );
        }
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
          const opts = n.arguments?.[1];
          const optsText = opts ? opts.getText(sf) : '';
          const hasBubbles = /\bbubbles\s*:\s*true\b/.test(optsText);
          const hasComposed = /\bcomposed\s*:\s*true\b/.test(optsText);
          if (!hasBubbles || !hasComposed) {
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

  const isWebComponentClass = (clsNode) => {
    const ext = clsNode.heritageClauses?.some((h) => h.token === ts.SyntaxKind.ExtendsKeyword);
    if (!ext) return false;
    const text = clsNode.getText(sf);
    return (
      /@customElement\b|customElements\.define\b|\bconnectedCallback\b|\brenderRoot\b|\bLitElement\b|\bHTMLElement\b/.test(text) ||
      /\bextends\s+[A-Z]\w*Element\b/.test(text)
    );
  };

  const visit = (node) => {
    if (ts.isClassDeclaration(node) && isWebComponentClass(node)) {
      inspectClass(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return findings;
}
