/**
 * Zero-dependency Vue SFC parser & Vue 3 runtime preflight scanner.
 */
import { loadTypeScript } from './fs-git.mjs';

function countLinesBefore(text, index) {
  let count = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

function findTagEnd(str, startIdx) {
  let quote = null;
  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function isSelfClosingAttrs(attrs) {
  return /\/\s*$/.test(attrs.trimEnd());
}

function maskHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
}

function stripJsCommentsAndStrings(code) {
  return code.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    (m) => m.replace(/[^\n]/g, ' ')
  );
}

function findRawBlockClose(code, fromIdx, tagName) {
  const re = new RegExp(`<\\/${tagName}\\s*>`, 'gi');
  re.lastIndex = fromIdx;
  const m = re.exec(code);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

function findTemplateBlockClose(code, fromIdx) {
  let depth = 1;
  let pos = fromIdx;
  while (pos < code.length) {
    const lt = code.indexOf('<', pos);
    if (lt === -1) return null;

    if (code.startsWith('<!--', lt)) {
      const commentEnd = code.indexOf('-->', lt + 4);
      pos = commentEnd === -1 ? code.length : commentEnd + 3;
      continue;
    }

    const closeMatch = code.slice(lt).match(/^<\/template\s*>/i);
    if (closeMatch) {
      depth--;
      if (depth === 0) {
        return { start: lt, end: lt + closeMatch[0].length };
      }
      pos = lt + closeMatch[0].length;
      continue;
    }

    const openMatch = code.slice(lt).match(/^<template(?=[\s>/])/i);
    if (openMatch) {
      const tagEnd = findTagEnd(code, lt + openMatch[0].length);
      if (tagEnd === -1) return null;
      const attrs = code.slice(lt + openMatch[0].length, tagEnd);
      if (!isSelfClosingAttrs(attrs)) depth++;
      pos = tagEnd + 1;
      continue;
    }

    const anyTag = code.slice(lt).match(/^<[A-Za-z][A-Za-z0-9:_-]*/);
    if (anyTag) {
      const tagEnd = findTagEnd(code, lt + anyTag[0].length);
      pos = tagEnd === -1 ? lt + anyTag[0].length : tagEnd + 1;
      continue;
    }

    pos = lt + 1;
  }
  return null;
}

function scanTopLevelSfcBlocks(code) {
  const blocks = [];
  let pos = 0;

  while (pos < code.length) {
    const lt = code.indexOf('<', pos);
    if (lt === -1) break;

    if (code.startsWith('<!--', lt)) {
      const commentEnd = code.indexOf('-->', lt + 4);
      pos = commentEnd === -1 ? code.length : commentEnd + 3;
      continue;
    }

    const openMatch = code.slice(lt).match(/^<([A-Za-z][A-Za-z0-9_-]*)(?=[\s>/])/);
    if (!openMatch) {
      pos = lt + 1;
      continue;
    }

    const tagName = openMatch[1].toLowerCase();
    const attrsStart = lt + openMatch[0].length;
    const tagEnd = findTagEnd(code, attrsStart);
    if (tagEnd === -1) break;

    const rawAttrs = code.slice(attrsStart, tagEnd);
    const bodyStart = tagEnd + 1;

    if (isSelfClosingAttrs(rawAttrs)) {
      blocks.push({
        tag: tagName,
        attrs: rawAttrs.replace(/\/\s*$/, ''),
        content: '',
        bodyStart,
        startLine: countLinesBefore(code, bodyStart)
      });
      pos = bodyStart;
      continue;
    }

    let close;
    if (tagName === 'template') {
      close = findTemplateBlockClose(code, bodyStart);
    } else if (tagName === 'script' || tagName === 'style') {
      close = findRawBlockClose(code, bodyStart, tagName);
    } else {
      close = findRawBlockClose(code, bodyStart, tagName);
    }

    if (!close) {
      pos = bodyStart;
      continue;
    }

    blocks.push({
      tag: tagName,
      attrs: rawAttrs,
      content: code.slice(bodyStart, close.start),
      bodyStart,
      startLine: countLinesBefore(code, bodyStart)
    });
    pos = close.end;
  }

  return blocks;
}

function parseSlotAttrs(rawAttrs) {
  let name = 'default';
  const props = [];
  const attrRe = /(:|v-bind:)?([A-Za-z_][A-Za-z0-9_.-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = attrRe.exec(rawAttrs)) !== null) {
    const prefix = m[1] || '';
    const attrName = m[2];
    const value = m[3] ?? m[4] ?? m[5] ?? '';
    if (attrName === 'name') {
      name = prefix ? (value.trim() || '(dynamic)') : (value.trim() || 'default');
      continue;
    }
    if (prefix) {
      props.push(attrName);
    }
  }
  return { name, props };
}

export function parseVueSfc(code) {
  const blocks = scanTopLevelSfcBlocks(code);
  const scripts = [];
  const styles = [];
  let template = null;
  let templateStartLine = 1;
  const templateDecisions = [];
  const events = [];
  const usedTags = new Set();
  const contracts = { vModels: [], vFors: [], slots: [] };

  const htmlBuiltins = new Set([
    'div', 'span', 'p', 'a', 'button', 'input', 'select', 'option', 'textarea', 'form',
    'label', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'svg',
    'path', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'header', 'footer', 'main',
    'nav', 'aside', 'template', 'slot', 'component', 'transition', 'keep-alive', 'br', 'hr'
  ]);

  for (const blk of blocks) {
    if (blk.tag === 'script') {
      scripts.push({
        content: blk.content,
        startLine: blk.startLine,
        isTs: /\blang\s*=\s*['"]ts(x)?['"]/i.test(blk.attrs),
        isSetup: /\bsetup\b/i.test(blk.attrs)
      });
    } else if (blk.tag === 'style') {
      const langMatch = blk.attrs.match(/\blang\s*=\s*['"]([^'"]+)['"]/i);
      styles.push({
        scoped: /\bscoped\b/i.test(blk.attrs),
        lang: langMatch ? langMatch[1] : 'css'
      });
    } else if (blk.tag === 'template' && template === null) {
      template = blk.content;
      templateStartLine = blk.startLine;
      const masked = maskHtmlComments(template);

      const dirRe = /\b(v-if|v-else-if|v-show)\s*=\s*(['"])([\s\S]*?)\2/g;
      let dm;
      while ((dm = dirRe.exec(masked)) !== null) {
        const expr = (dm[3] || '').replace(/\s+/g, ' ').trim();
        if (!expr) continue;
        templateDecisions.push({
          kind: `vue-${dm[1]}`,
          raw: expr.slice(0, 140),
          line: templateStartLine + countLinesBefore(masked, dm.index) - 1,
          scope: '(template)'
        });
      }

      const evtRe = /(?:@|v-on:)([a-zA-Z0-9_.:-]+)\s*=\s*(['"])([\s\S]*?)\2/g;
      let em;
      while ((em = evtRe.exec(masked)) !== null) {
        events.push({
          event: em[1],
          handler: (em[3] || '').replace(/\s+/g, ' ').trim().slice(0, 80),
          line: templateStartLine + countLinesBefore(masked, em.index) - 1
        });
      }

      const vModelRe = /(?:^|[\s/])v-model(?::([a-zA-Z0-9_-]+))?(?:\.([a-zA-Z0-9_.-]+))?\s*=\s*(['"])([\s\S]*?)\3/g;
      let vm;
      while ((vm = vModelRe.exec(masked)) !== null) {
        const expr = (vm[4] || '').replace(/\s+/g, ' ').trim();
        contracts.vModels.push({
          prop: vm[1] || 'modelValue',
          modifiers: vm[2] ? vm[2].split('.').filter(Boolean) : [],
          expr,
          line: templateStartLine + countLinesBefore(masked, vm.index) - 1
        });
      }

      const vForRe = /(?:^|[\s/])v-for\s*=\s*(['"])([\s\S]*?)\1/g;
      let fm;
      while ((fm = vForRe.exec(masked)) !== null) {
        const expr = (fm[2] || '').replace(/\s+/g, ' ').trim();
        if (!expr) continue;
        contracts.vFors.push({
          expr,
          line: templateStartLine + countLinesBefore(masked, fm.index) - 1
        });
      }

      let slotPos = 0;
      while (slotPos < masked.length) {
        const idx = masked.indexOf('<slot', slotPos);
        if (idx === -1) break;
        const after = masked[idx + 5];
        if (!after || !/[\s>/]/.test(after)) {
          slotPos = idx + 5;
          continue;
        }
        const tagEnd = findTagEnd(masked, idx + 5);
        if (tagEnd === -1) break;
        const rawSlotAttrs = masked.slice(idx + 5, tagEnd).replace(/\/\s*$/, '');
        const { name, props } = parseSlotAttrs(rawSlotAttrs);
        contracts.slots.push({
          name,
          props,
          line: templateStartLine + countLinesBefore(masked, idx) - 1
        });
        slotPos = tagEnd + 1;
      }

      const tagRe = /<([A-Za-z][A-Za-z0-9-]*)[\s>/]/g;
      let tm;
      while ((tm = tagRe.exec(masked)) !== null) {
        const tag = tm[1];
        if (!htmlBuiltins.has(tag.toLowerCase())) usedTags.add(tag);
      }
    }
  }

  return {
    scripts,
    template,
    templateStartLine,
    templateDecisions,
    events,
    usedTags: [...usedTags],
    styles,
    contracts
  };
}

export function extractVuexEffects(code, startLine, relFile) {
  const effects = [];
  const patterns = [
    { re: /(?:this\.)?\$store\.dispatch\s*\(\s*([^,\n)]+)/g, label: (s) => `vuex.dispatch(${s.trim().slice(0, 80)})` },
    { re: /(?:this\.)?\$store\.commit\s*\(\s*([^,\n)]+)/g, label: (s) => `vuex.commit(${s.trim().slice(0, 80)})` },
    { re: /\bmapActions\s*\(\s*([^)\n]+)/g, label: (s) => `mapActions(${s.replace(/\s+/g, ' ').trim().slice(0, 80)})` },
    { re: /\bmapMutations\s*\(\s*([^)\n]+)/g, label: (s) => `mapMutations(${s.replace(/\s+/g, ' ').trim().slice(0, 80)})` }
  ];
  for (const { re, label } of patterns) {
    let m;
    while ((m = re.exec(code)) !== null) {
      const line = startLine + countLinesBefore(code, m.index) - 1;
      effects.push({
        category: 'StoreDispatch',
        key: label(m[1] || ''),
        relFile,
        loc: `${relFile}:${line}`,
        line,
        scope: '(vuex)'
      });
    }
  }
  return effects;
}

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

function normalizeObjectPropName(ts, sf, prop) {
  if (ts.isSpreadAssignment(prop)) return '...';
  const name = prop.name;
  if (!name) return '(computed)';
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    return `[${name.expression.getText(sf).replace(/\s+/g, '')}]`;
  }
  return name.getText(sf).replace(/\s+/g, '');
}

function normalizePayloadArg(ts, sf, rawNode) {
  const node = unwrapExpr(ts, rawNode);
  if (ts.isObjectLiteralExpression(node)) {
    const keys = new Set();
    for (const prop of node.properties) {
      keys.add(normalizeObjectPropName(ts, sf, prop));
    }
    return `{${[...keys].sort().join(',')}}`;
  }
  if (ts.isArrayLiteralExpression(node)) return 'array';
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
    return 'string';
  }
  if (ts.isNumericLiteral(node)) return 'number';
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return 'boolean';
  if (node.kind === ts.SyntaxKind.NullKeyword) return 'null';
  if (ts.isIdentifier(node)) return node.text === 'undefined' ? 'undefined' : 'ident';
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return 'prop';
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) return 'call';
  return 'expr';
}

function isEmitCallee(ts, expr) {
  const target = unwrapExpr(ts, expr);
  if (ts.isIdentifier(target)) {
    return target.text === 'emit' || target.text === '$emit';
  }
  if (ts.isPropertyAccessExpression(target)) {
    const prop = target.name.text;
    if (prop === '$emit') return true;
    if (prop === 'emit') {
      const recv = unwrapExpr(ts, target.expression);
      if (recv.kind === ts.SyntaxKind.ThisKeyword) return true;
      if (ts.isIdentifier(recv) && /^(ctx|context|setupContext)$/.test(recv.text)) return true;
    }
  }
  return false;
}

function skipTemplateLiteral(code, startIdx) {
  // startIdx points at opening backtick
  let i = startIdx + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') return i + 1;
    if (ch === '$' && code[i + 1] === '{') {
      i = skipBalancedBlock(code, i + 2, '}');
      if (i === -1) return code.length;
      continue;
    }
    i++;
  }
  return code.length;
}

function skipBalancedBlock(code, startIdx, closeChar) {
  let i = startIdx;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      const nl = code.indexOf('\n', i + 2);
      i = nl === -1 ? code.length : nl + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < code.length) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '`') {
      i = skipTemplateLiteral(code, i);
      continue;
    }
    if (ch === closeChar) return i + 1;
    if (ch === '{') {
      i = skipBalancedBlock(code, i + 1, '}');
      if (i === -1) return -1;
      continue;
    }
    if (ch === '(') {
      i = skipBalancedBlock(code, i + 1, ')');
      if (i === -1) return -1;
      continue;
    }
    if (ch === '[') {
      i = skipBalancedBlock(code, i + 1, ']');
      if (i === -1) return -1;
      continue;
    }
    i++;
  }
  return -1;
}

function findMatchingParen(code, openParenIdx) {
  if (code[openParenIdx] !== '(') return -1;
  const after = skipBalancedBlock(code, openParenIdx + 1, ')');
  return after === -1 ? -1 : after - 1;
}

function splitTopLevelComma(str) {
  const parts = [];
  let start = 0;
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    const next = str[i + 1];
    if (ch === '/' && next === '/') {
      const nl = str.indexOf('\n', i + 2);
      i = nl === -1 ? str.length : nl + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = str.indexOf('*/', i + 2);
      i = end === -1 ? str.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < str.length) {
        if (str[i] === '\\') {
          i += 2;
          continue;
        }
        if (str[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '`') {
      i = skipTemplateLiteral(str, i);
      continue;
    }
    if (ch === '(') {
      const after = skipBalancedBlock(str, i + 1, ')');
      i = after === -1 ? str.length : after;
      continue;
    }
    if (ch === '{') {
      const after = skipBalancedBlock(str, i + 1, '}');
      i = after === -1 ? str.length : after;
      continue;
    }
    if (ch === '[') {
      const after = skipBalancedBlock(str, i + 1, ']');
      i = after === -1 ? str.length : after;
      continue;
    }
    if (ch === ',') {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  const tail = str.slice(start);
  if (tail.trim()) parts.push(tail);
  return parts;
}

function normalizeFallbackPayloadArg(rawArg) {
  let rest = rawArg.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim();
  while (rest.startsWith('(') && findMatchingParen(rest, 0) === rest.length - 1) {
    rest = rest.slice(1, -1).trim();
  }
  if (!rest) return 'expr';
  if (rest.startsWith('{') && rest.endsWith('}')) {
    const body = rest.slice(1, -1);
    const keys = new Set();
    for (const entry of splitTopLevelComma(body)) {
      const item = entry.trim();
      if (!item) continue;
      if (item.startsWith('...')) {
        keys.add('...');
        continue;
      }
      const keyMatch = item.match(/^(?:['"`]([^'"`]+)['"`]|([A-Za-z_$][A-Za-z0-9_$]*)|\[([^\]]+)\])\s*(?::|\(|$)/);
      if (keyMatch) {
        if (keyMatch[1] !== undefined) keys.add(keyMatch[1]);
        else if (keyMatch[2] !== undefined) keys.add(keyMatch[2]);
        else if (keyMatch[3] !== undefined) keys.add(`[${keyMatch[3].replace(/\s+/g, '')}]`);
      } else {
        keys.add('(computed)');
      }
    }
    return `{${[...keys].sort().join(',')}}`;
  }
  if (rest.startsWith('[') && rest.endsWith(']')) return 'array';
  if (/^(['"`])[\s\S]*\1$/.test(rest)) return 'string';
  if (/^\d+(?:\.\d+)?$/.test(rest)) return 'number';
  if (/^(?:true|false)$/.test(rest)) return 'boolean';
  if (rest === 'null') return 'null';
  if (rest === 'undefined') return 'undefined';
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(rest)) return 'ident';
  if (/^(?:new\s+)?[A-Za-z_$][A-Za-z0-9_$.]*\s*\([\s\S]*\)$/.test(rest)) return 'call';
  if (/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*|\[[^\]]+\])+$/.test(rest)) return 'prop';
  return 'expr';
}

export function extractVueEmitEffects(code, startLine = 1, relFile = '', ts = null) {
  const effects = [];
  const resolvedTs = ts || loadTypeScript([], { optional: true });

  if (resolvedTs) {
    const sf = resolvedTs.createSourceFile(
      relFile || 'sfc.ts',
      code,
      resolvedTs.ScriptTarget.Latest,
      true,
      resolvedTs.ScriptKind.TS
    );
    const visit = (node) => {
      if (resolvedTs.isCallExpression(node) && isEmitCallee(resolvedTs, node.expression) && node.arguments.length >= 1) {
        const evtNode = unwrapExpr(resolvedTs, node.arguments[0]);
        const evtName =
          resolvedTs.isStringLiteral(evtNode) || resolvedTs.isNoSubstitutionTemplateLiteral(evtNode)
            ? evtNode.text
            : evtNode.getText(sf).replace(/\s+/g, '').slice(0, 80);
        const payloadArgs = node.arguments.slice(1);
        const payloadShape =
          payloadArgs.length === 0
            ? 'none'
            : payloadArgs.map((arg) => normalizePayloadArg(resolvedTs, sf, arg)).join(',');
        const line = startLine + sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
        const key = `emit(${evtName}|payload:${payloadShape})`;
        effects.push({
          category: 'ComponentEvent',
          key,
          event: evtName,
          payloadShape,
          relFile,
          loc: `${relFile}:${line}`,
          line,
          scope: '(vue-emit)'
        });
      }
      resolvedTs.forEachChild(node, visit);
    };
    visit(sf);
    return effects;
  }

  const stripped = stripJsCommentsAndStrings(code);
  const re = /(?:(?<![A-Za-z0-9_$.])(?:(?:this|ctx|context|setupContext)\.)?emit|\$emit)\s*\(/g;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    const openParenIdx = m.index + m[0].length - 1;
    const closeParenIdx = findMatchingParen(code, openParenIdx);
    if (closeParenIdx === -1) continue;
    const argsText = code.slice(openParenIdx + 1, closeParenIdx);
    const args = splitTopLevelComma(argsText);
    if (args.length === 0) continue;
    const rawEvt = args[0].replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim();
    const quotedEvt = rawEvt.match(/^(['"`])([\s\S]*)\1$/);
    const evtName = quotedEvt ? quotedEvt[2] : rawEvt.replace(/\s+/g, '').slice(0, 80);
    const payloadArgs = args.slice(1);
    const payloadShape =
      payloadArgs.length === 0
        ? 'none'
        : payloadArgs.map((arg) => normalizeFallbackPayloadArg(arg)).join(',');
    const line = startLine + countLinesBefore(code, m.index) - 1;
    const key = `emit(${evtName}|payload:${payloadShape})`;
    effects.push({
      category: 'ComponentEvent',
      key,
      event: evtName,
      payloadShape,
      relFile,
      loc: `${relFile}:${line}`,
      line,
      scope: '(vue-emit)'
    });
  }
  return effects;
}

function isScopeNode(ts, node) {
  return (
    ts.isSourceFile(node) ||
    ts.isBlock(node) ||
    ts.isModuleBlock(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isCaseClause(node) ||
    ts.isDefaultClause(node)
  );
}

function getEnclosingScope(ts, node) {
  let cur = node.parent;
  while (cur) {
    if (isScopeNode(ts, cur)) return cur;
    cur = cur.parent;
  }
  return node.getSourceFile();
}

function isInTypePosition(ts, node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isTypeNode(cur) ||
      ts.isTypeAliasDeclaration(cur) ||
      ts.isInterfaceDeclaration(cur) ||
      ts.isTypeParameterDeclaration(cur)
    ) {
      return true;
    }
    if (ts.isVariableDeclaration(cur) || ts.isCallExpression(cur) || ts.isBlock(cur) || ts.isSourceFile(cur)) {
      return false;
    }
    cur = cur.parent;
  }
  return false;
}

function collectDeclaredNames(ts, nameNode, out) {
  if (ts.isIdentifier(nameNode)) {
    out.add(nameNode.text);
  } else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) collectDeclaredNames(ts, el.name, out);
    }
  }
}

function getScopeShadowedNames(ts, scopeNode, targetNames) {
  const shadowed = new Set();
  if (ts.isFunctionLike(scopeNode)) {
    for (const p of scopeNode.parameters) collectDeclaredNames(ts, p.name, shadowed);
  }
  if ((ts.isFunctionDeclaration(scopeNode) || ts.isFunctionExpression(scopeNode)) && scopeNode.name) {
    shadowed.add(scopeNode.name.text);
  }
  const statements = ts.isBlock(scopeNode) || ts.isSourceFile(scopeNode) ? scopeNode.statements : [];
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) collectDeclaredNames(ts, d.name, shadowed);
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      shadowed.add(stmt.name.text);
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      shadowed.add(stmt.name.text);
    }
  }
  return new Set([...shadowed].filter((n) => targetNames.has(n)));
}

function analyzeStoreBindingUsage(ts, scopeNode, declNode, names, sfc, isSetup) {
  const usage = new Map(names.map((n) => [n, { callCount: 0, nonCallCount: 0 }]));
  const nameSet = new Set(names);

  const walk = (node, activeShadowed) => {
    if (node === declNode.name || node === declNode.initializer) return;

    let nextShadowed = activeShadowed;
    if (node !== scopeNode && isScopeNode(ts, node)) {
      const localShadows = getScopeShadowedNames(ts, node, nameSet);
      if (localShadows.size > 0) {
        nextShadowed = new Set([...activeShadowed, ...localShadows]);
      }
    }

    if (ts.isIdentifier(node) && usage.has(node.text) && !nextShadowed.has(node.text)) {
      const parent = node.parent;
      const isDeclName =
        (ts.isVariableDeclaration(parent) && parent.name === node) ||
        (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) ||
        (ts.isParameter(parent) && parent.name === node) ||
        (ts.isFunctionDeclaration(parent) && parent.name === node) ||
        (ts.isClassDeclaration(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node) ||
        (ts.isPropertyAccessExpression(parent) && parent.name === node);

      if (!isDeclName && !isInTypePosition(ts, node)) {
        const entry = usage.get(node.text);
        if (parent && ts.isCallExpression(parent) && parent.expression === node) {
          entry.callCount++;
        } else {
          entry.nonCallCount++;
        }
      }
    }

    ts.forEachChild(node, (child) => walk(child, nextShadowed));
  };

  walk(scopeNode, new Set());

  if (isSetup && sfc && sfc.template) {
    const maskedTpl = maskHtmlComments(sfc.template);
    const handlerSet = new Set();
    for (const ev of sfc.events || []) {
      const directMatch = ev.handler.match(/^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*\(|$)/);
      if (directMatch) handlerSet.add(directMatch[1]);
    }
    const tplWithoutEvents = maskedTpl.replace(/(?:@|v-on:)[a-zA-Z0-9_.:-]+\s*=\s*(['"])[\s\S]*?\1/g, ' ');
    for (const name of names) {
      const idRe = new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`);
      const entry = usage.get(name);
      if (idRe.test(tplWithoutEvents)) {
        entry.nonCallCount++;
      } else if (handlerSet.has(name)) {
        entry.callCount++;
      }
    }
  }

  return usage;
}

function getCalleeName(ts, callExpr) {
  const expr = unwrapExpr(ts, callExpr.expression);
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return null;
}

function isDefinePropsCall(ts, node) {
  const unwrapped = unwrapExpr(ts, node);
  if (!ts.isCallExpression(unwrapped)) return false;
  const callee = getCalleeName(ts, unwrapped);
  if (callee === 'defineProps') return true;
  if (callee === 'withDefaults' && unwrapped.arguments.length >= 1) {
    const inner = unwrapExpr(ts, unwrapped.arguments[0]);
    return ts.isCallExpression(inner) && getCalleeName(ts, inner) === 'defineProps';
  }
  return false;
}

function isPiniaStoreCall(ts, node) {
  const unwrapped = unwrapExpr(ts, node);
  if (!ts.isCallExpression(unwrapped)) return false;
  const callee = getCalleeName(ts, unwrapped);
  return Boolean(callee && /^use[A-Z]\w*Store$/.test(callee));
}

const CLEANUP_FLAG_RE = /^(?:cancelled|canceled|isCancelled|isCanceled|aborted|isAborted|ignore|stale)$/i;

function analyzeWatchCallback(ts, sf, cbNode, cleanupParamIndex) {
  if (!cbNode || (!ts.isArrowFunction(cbNode) && !ts.isFunctionExpression(cbNode) && !ts.isFunctionDeclaration(cbNode))) {
    return { hasAsync: false, hasCleanup: false };
  }
  let cleanupParamName = null;
  const cp = cbNode.parameters?.[cleanupParamIndex];
  if (cp && ts.isIdentifier(cp.name)) cleanupParamName = cp.name.text;

  let hasAsync = false;
  let hasCleanup = false;

  const walk = (n) => {
    if (ts.isAwaitExpression(n)) hasAsync = true;
    if (ts.isCallExpression(n)) {
      const expr = unwrapExpr(ts, n.expression);
      if (ts.isIdentifier(expr)) {
        if (expr.text === 'fetch' || expr.text === 'axios') hasAsync = true;
        if (
          expr.text === 'onCleanup' ||
          expr.text === 'onWatcherCleanup' ||
          expr.text === 'onInvalidate' ||
          (cleanupParamName && expr.text === cleanupParamName)
        ) {
          hasCleanup = true;
        }
      } else if (ts.isPropertyAccessExpression(expr)) {
        const prop = expr.name.text;
        const recvText = expr.expression.getText(sf).replace(/\s+/g, '');
        if (prop === 'then') hasAsync = true;
        if (prop === 'fetch' && (recvText === 'window' || recvText === 'globalThis')) hasAsync = true;
        if (recvText === 'axios') hasAsync = true;
        if (prop === 'abort') hasCleanup = true;
      }
    }
    if (ts.isIdentifier(n)) {
      if (n.text === 'AbortController' || CLEANUP_FLAG_RE.test(n.text)) {
        hasCleanup = true;
      }
    }
    ts.forEachChild(n, walk);
  };

  if (cbNode.body) walk(cbNode.body);
  return { hasAsync, hasCleanup };
}

function findReactiveReassignments(ts, scopeNode, declNode, varName, onHit) {
  const nameSet = new Set([varName]);
  const walk = (node, shadowed) => {
    if (node === declNode.name || node === declNode.initializer) return;

    let nextShadowed = shadowed;
    if (node !== scopeNode && isScopeNode(ts, node)) {
      const localShadows = getScopeShadowedNames(ts, node, nameSet);
      if (localShadows.has(varName)) nextShadowed = true;
    }

    if (
      !nextShadowed &&
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      node.left.text === varName
    ) {
      onHit(node);
    }

    ts.forEachChild(node, (child) => walk(child, nextShadowed));
  };
  walk(scopeNode, false);
}

export function scanVuePreflight(code, relFile, modInfo = { name: '(unmapped)', layer: null }, ts = null) {
  const findings = [];
  const isVue = relFile.endsWith('.vue');
  const sfc = isVue ? parseVueSfc(code) : null;
  const scriptBlocks = isVue
    ? sfc.scripts
    : [{ content: code, startLine: 1, isTs: /\.tsx?$/i.test(relFile), isSetup: false }];

  const push = (rule, severity, line, snippet, advice) => {
    findings.push({
      rule,
      severity,
      file: relFile,
      line,
      loc: `${relFile}:${line}`,
      module: modInfo.name,
      layer: modInfo.layer,
      snippet: snippet.replace(/\s+/g, ' ').trim().slice(0, 120),
      advice
    });
  };

  const resolvedTs = ts || loadTypeScript([], { optional: true });

  for (const blk of scriptBlocks) {
    const src = blk.content;
    const baseLine = blk.startLine;

    if (resolvedTs) {
      const sf = resolvedTs.createSourceFile(
        relFile,
        src,
        resolvedTs.ScriptTarget.Latest,
        true,
        blk.isTs ? resolvedTs.ScriptKind.TS : resolvedTs.ScriptKind.JS
      );

      const visit = (node) => {
        // 1) VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY (HIGH)
        if (
          resolvedTs.isVariableDeclaration(node) &&
          resolvedTs.isObjectBindingPattern(node.name) &&
          node.initializer
        ) {
          const init = unwrapExpr(resolvedTs, node.initializer);
          if (resolvedTs.isCallExpression(init)) {
            const callee = getCalleeName(resolvedTs, init);
            if (callee !== 'storeToRefs' && callee !== 'toRefs') {
              if (isDefinePropsCall(resolvedTs, init)) {
                const line = baseLine + sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
                push(
                  'VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY',
                  'HIGH',
                  line,
                  node.getText(sf),
                  '直接解构 defineProps / withDefaults(defineProps(...)) 会丢失响应性，请改用 toRefs() 或直接通过 props 对象属性访问'
                );
              } else if (isPiniaStoreCall(resolvedTs, init)) {
                const elements = node.name.elements;
                const hasComplexOrRest = elements.some(
                  (el) => Boolean(el.dotDotDotToken) || !resolvedTs.isIdentifier(el.name)
                );
                const bindingNames = elements
                  .filter((el) => !el.dotDotDotToken && resolvedTs.isIdentifier(el.name))
                  .map((el) => el.name.text);

                let shouldFlag = hasComplexOrRest || bindingNames.length === 0;
                if (!shouldFlag) {
                  const scope = getEnclosingScope(resolvedTs, node);
                  const usage = analyzeStoreBindingUsage(resolvedTs, scope, node, bindingNames, sfc, blk.isSetup);
                  shouldFlag = bindingNames.some((name) => {
                    const u = usage.get(name);
                    return !u || u.nonCallCount > 0 || u.callCount === 0;
                  });
                }

                if (shouldFlag) {
                  const line = baseLine + sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
                  push(
                    'VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY',
                    'HIGH',
                    line,
                    node.getText(sf),
                    '直接解构 Pinia store 的 state/getter 会丢失响应性，请改用 storeToRefs()（仅直接解构 action 方法安全）'
                  );
                }
              }
            }
          }
        }

        // 2) VUE_WATCH_ASYNC_NO_CLEANUP (HIGH)
        if (resolvedTs.isCallExpression(node)) {
          const callee = getCalleeName(resolvedTs, node);
          if (callee === 'watch' && node.arguments.length >= 2) {
            const { hasAsync, hasCleanup } = analyzeWatchCallback(resolvedTs, sf, unwrapExpr(resolvedTs, node.arguments[1]), 2);
            if (hasAsync && !hasCleanup) {
              const line = baseLine + sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
              push(
                'VUE_WATCH_ASYNC_NO_CLEANUP',
                'HIGH',
                line,
                node.getText(sf).split('\n')[0] || 'watch(...)',
                'watch 含异步请求但缺少 onCleanup/onWatcherCleanup、AbortController 或取消标记，易引起竞态串数据'
              );
            }
          } else if (
            (callee === 'watchEffect' || callee === 'watchPostEffect' || callee === 'watchSyncEffect') &&
            node.arguments.length >= 1
          ) {
            const { hasAsync, hasCleanup } = analyzeWatchCallback(resolvedTs, sf, unwrapExpr(resolvedTs, node.arguments[0]), 0);
            if (hasAsync && !hasCleanup) {
              const line = baseLine + sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
              push(
                'VUE_WATCH_ASYNC_NO_CLEANUP',
                'HIGH',
                line,
                node.getText(sf).split('\n')[0] || `${callee}(...)`,
                `${callee} 含异步请求但缺少 onCleanup/onWatcherCleanup、AbortController 或取消标记，易引起竞态串数据`
              );
            }
          }
        }

        // 3) VUE_REACTIVE_REASSIGN (MEDIUM)
        if (
          resolvedTs.isVariableDeclaration(node) &&
          resolvedTs.isIdentifier(node.name) &&
          node.initializer &&
          resolvedTs.isVariableDeclarationList(node.parent) &&
          !(node.parent.flags & resolvedTs.NodeFlags.Const)
        ) {
          const init = unwrapExpr(resolvedTs, node.initializer);
          if (resolvedTs.isCallExpression(init)) {
            const callee = getCalleeName(resolvedTs, init);
            if (callee === 'reactive' || callee === 'shallowReactive') {
              const varName = node.name.text;
              const scope = getEnclosingScope(resolvedTs, node);
              findReactiveReassignments(resolvedTs, scope, node, varName, (assignNode) => {
                const line = baseLine + sf.getLineAndCharacterOfPosition(assignNode.getStart(sf)).line;
                push(
                  'VUE_REACTIVE_REASSIGN',
                  'MEDIUM',
                  line,
                  assignNode.getText(sf),
                  `对 reactive() 变量 [${varName}] 整对象重新赋值会断开响应性，建议改用 ref() 或 Object.assign()`
                );
              });
            }
          }
        }

        // 4) VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL (MEDIUM)
        if (
          (resolvedTs.isMethodDeclaration(node) ||
            resolvedTs.isPropertyAssignment(node) ||
            resolvedTs.isShorthandPropertyAssignment(node) ||
            (resolvedTs.isPropertyAccessExpression(node) &&
              unwrapExpr(resolvedTs, node.expression).kind === resolvedTs.SyntaxKind.ThisKeyword)) &&
          node.name
        ) {
          const mName = resolvedTs.isIdentifier(node.name) ? node.name.text : '';
          if (mName === 'beforeDestroy' || mName === 'destroyed') {
            const line = baseLine + sf.getLineAndCharacterOfPosition(node.name.getStart(sf)).line;
            push(
              'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL',
              'MEDIUM',
              line,
              mName,
              `检出 Vue 2 已废弃生命周期 [${mName}]，在 Vue 3 中需迁移为 beforeUnmount/unmounted`
            );
          }
        }
        if (resolvedTs.isIdentifier(node) && (node.text === '$listeners' || node.text === '$children')) {
          if (!isInTypePosition(resolvedTs, node)) {
            const line = baseLine + sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
            push(
              'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL',
              'MEDIUM',
              line,
              node.text,
              `检出 Vue 2 已废弃 API [${node.text}]，在 Vue 3 中需迁移为 v-bind="$attrs" / 模板 ref`
            );
          }
        }

        resolvedTs.forEachChild(node, visit);
      };
      visit(sf);
    } else {
      const stripped = stripJsCommentsAndStrings(src);

      const destrRe = /\b(?:const|let)\s*\{[^}]+\}\s*=\s*(use[A-Z]\w*Store\s*\([^)]*\)|withDefaults\s*\(\s*defineProps\s*(?:<[^>]+>)?\s*\([^)]*\)[^)]*\)|defineProps\s*(?:<[^>]+>)?\s*\([^)]*\))/g;
      let m;
      while ((m = destrRe.exec(stripped)) !== null) {
        const line = baseLine + countLinesBefore(stripped, m.index) - 1;
        if (!/\b(?:storeToRefs|toRefs)\s*\(/.test(m[0])) {
          push(
            'VUE_DESTRUCTURE_STORE_OR_PROPS_REACTIVITY',
            'HIGH',
            line,
            src.slice(m.index, m.index + m[0].length),
            '直接解构 Pinia store 或 defineProps 会丢失响应性，请改用 storeToRefs() / toRefs() 或直接通过对象属性访问'
          );
        }
      }

      const watchRe = /\b(watchPostEffect|watchSyncEffect|watchEffect|watch)\s*\(/g;
      while ((m = watchRe.exec(stripped)) !== null) {
        const start = m.index;
        const openParenIdx = m.index + m[0].length - 1;
        const closeParenIdx = findMatchingParen(src, openParenIdx);
        const callWindow = closeParenIdx !== -1 ? stripped.slice(start, closeParenIdx + 1) : stripped.slice(start);
        const hasAsync = /\bawait\b|\.then\s*\(|\bfetch\s*\(|\baxios\s*(?:\.|\()/.test(callWindow);
        const hasCleanup = /\b(onCleanup|onWatcherCleanup|onInvalidate|AbortController|cancelled|canceled|isCancelled|isCanceled|aborted|isAborted|ignore|stale)\b|\.abort\s*\(/i.test(callWindow);
        if (hasAsync && !hasCleanup) {
          const line = baseLine + countLinesBefore(stripped, start) - 1;
          push(
            'VUE_WATCH_ASYNC_NO_CLEANUP',
            'HIGH',
            line,
            src.slice(start, start + 80).split('\n')[0] || m[0],
            'watch/watchEffect 含异步请求但缺少 onCleanup/onWatcherCleanup 或 AbortController，易引起竞态串数据'
          );
        }
      }

      const reactiveVars = [];
      const rRe = /\blet\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:shallowR|r)eactive\s*\(/g;
      while ((m = rRe.exec(stripped)) !== null) reactiveVars.push(m[1]);
      for (const v of reactiveVars) {
        const assignRe = new RegExp(`(?<![.=])\\b${v}\\s*=(?!=)\\s*(?!reactive\\b|shallowReactive\\b)`, 'g');
        let am;
        while ((am = assignRe.exec(stripped)) !== null) {
          const before = stripped.slice(Math.max(0, am.index - 8), am.index);
          if (/\blet\s+$/.test(before)) continue;
          const line = baseLine + countLinesBefore(stripped, am.index) - 1;
          push(
            'VUE_REACTIVE_REASSIGN',
            'MEDIUM',
            line,
            src.slice(am.index, am.index + 80).split('\n')[0],
            `对 reactive() 变量 [${v}] 整对象重新赋值会断开响应性，建议改用 ref() 或 Object.assign()`
          );
        }
      }

      const depHookRe = /(?:^|[{,;\s])(beforeDestroy|destroyed)\s*(?:\(|:)/g;
      while ((m = depHookRe.exec(stripped)) !== null) {
        const kwOffset = m.index + m[0].indexOf(m[1]);
        const line = baseLine + countLinesBefore(stripped, kwOffset) - 1;
        push(
          'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL',
          'MEDIUM',
          line,
          m[1],
          `检出 Vue 2 已废弃生命周期 [${m[1]}]，在 Vue 3 中需迁移为 beforeUnmount/unmounted`
        );
      }

      const depThisHookRe = /\bthis\.(beforeDestroy|destroyed)\b/g;
      while ((m = depThisHookRe.exec(stripped)) !== null) {
        const line = baseLine + countLinesBefore(stripped, m.index + 5) - 1;
        push(
          'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL',
          'MEDIUM',
          line,
          m[1],
          `检出 Vue 2 已废弃生命周期 [${m[1]}]，在 Vue 3 中需迁移为 beforeUnmount/unmounted`
        );
      }

      const depDollarRe = /(?<![A-Za-z0-9_$])(\$listeners|\$children)\b/g;
      while ((m = depDollarRe.exec(stripped)) !== null) {
        const line = baseLine + countLinesBefore(stripped, m.index) - 1;
        push(
          'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL',
          'MEDIUM',
          line,
          m[1],
          `检出 Vue 2 已废弃 API [${m[1]}]，在 Vue 3 中需迁移为 v-bind="$attrs" / 模板 ref`
        );
      }
    }
  }

  if (sfc && sfc.template) {
    const maskedTpl = maskHtmlComments(sfc.template);
    const syncRe = /(?:v-bind)?:[a-zA-Z0-9_-]+\.sync\s*=/g;
    let sm;
    while ((sm = syncRe.exec(maskedTpl)) !== null) {
      const line = sfc.templateStartLine + countLinesBefore(maskedTpl, sm.index) - 1;
      push(
        'VUE2_DEPRECATED_LIFECYCLE_OR_VMODEL',
        'MEDIUM',
        line,
        sm[0],
        'Vue 3 已移除 .sync 修饰符，请改为 v-model:<prop>'
      );
    }
  }

  return findings;
}
