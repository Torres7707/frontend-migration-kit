import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, loadTypeScript, toPosixRel } from './fs-git.mjs';

const RESERVED_IDENTIFIERS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if',
  'import', 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw',
  'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static',
  'implements', 'interface', 'package', 'private', 'protected', 'public', 'await',
  'arguments', 'eval'
]);

const JS_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function createCodemodError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.exitCode = 1;
  return err;
}

function isValidExportIdentifier(name) {
  return JS_IDENT_RE.test(name) && !RESERVED_IDENTIFIERS.has(name);
}

function resolveRealPathWithFallback(targetPath) {
  const abs = path.resolve(targetPath);
  const tail = [];
  let cur = abs;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const realBase = fs.realpathSync(cur);
  return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
}

function isStrictlyInside(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath);
  return Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function getScriptKind(ts, fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.ts')) return ts.ScriptKind.TS;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function collectTopLevelDeclaredNames(sf, ts) {
  const names = new Set();
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) names.add(decl.name.text);
      }
    } else if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt)) &&
      stmt.name
    ) {
      names.add(stmt.name.text);
    } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      if (stmt.importClause.name) names.add(stmt.importClause.name.text);
      const nb = stmt.importClause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) names.add(nb.name.text);
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) names.add(el.name.text);
      }
    }
  }
  return names;
}

function isModuleExportsExpr(node, ts) {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'module' &&
    node.name.text === 'exports'
  );
}

function isStaticRequireCall(node, ts) {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'require' &&
    node.arguments.length === 1 &&
    (ts.isStringLiteral(node.arguments[0]) || ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))
  );
}

function isPropertyKeyOrNamePosition(node, ts) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (ts.isGetAccessorDeclaration(parent) && parent.name === node) return true;
  if (ts.isSetAccessorDeclaration(parent) && parent.name === node) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  if (ts.isImportSpecifier(parent) && parent.propertyName === node) return true;
  if (ts.isExportSpecifier(parent) && parent.propertyName === node) return true;
  if (ts.isLabeledStatement(parent) && parent.label === node) return true;
  if (ts.isPropertySignature(parent) && parent.name === node) return true;
  if (ts.isMethodSignature(parent) && parent.name === node) return true;
  return false;
}

function transformCjsToEsmAst(code, fileName, ts) {
  const scriptKind = getScriptKind(ts, fileName);
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, scriptKind);
  if ((sf.parseDiagnostics || []).length > 0) {
    return { ok: false, reason: 'unsafe_cjs_pattern' };
  }

  const topLevelDeclared = collectTopLevelDeclaredNames(sf, ts);
  const edits = [];
  const handledNodes = new Set();
  const seenExportNames = new Set();
  let hasDefaultExport = false;
  let hasNamedExport = false;

  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      const hasExportMod = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (hasExportMod || stmt.declarationList.declarations.length !== 1) continue;
      const decl = stmt.declarationList.declarations[0];
      if (!decl.initializer || !isStaticRequireCall(decl.initializer, ts)) continue;
      const specText = decl.initializer.arguments[0].getText(sf);

      if (ts.isIdentifier(decl.name)) {
        edits.push({
          start: stmt.getStart(sf),
          end: stmt.getEnd(),
          text: `import ${decl.name.text} from ${specText};`
        });
        handledNodes.add(decl.initializer.expression);
        continue;
      }

      if (ts.isObjectBindingPattern(decl.name) && decl.name.elements.length > 0) {
        const parts = [];
        let safe = true;
        for (const el of decl.name.elements) {
          if (el.dotDotDotToken || el.initializer || !ts.isIdentifier(el.name)) {
            safe = false;
            break;
          }
          if (el.propertyName) {
            if (!ts.isIdentifier(el.propertyName)) {
              safe = false;
              break;
            }
            parts.push(`${el.propertyName.text} as ${el.name.text}`);
          } else {
            parts.push(el.name.text);
          }
        }
        if (safe) {
          edits.push({
            start: stmt.getStart(sf),
            end: stmt.getEnd(),
            text: `import { ${parts.join(', ')} } from ${specText};`
          });
          handledNodes.add(decl.initializer.expression);
        }
      }
      continue;
    }

    if (
      ts.isExpressionStatement(stmt) &&
      ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const lhs = stmt.expression.left;
      const rhs = stmt.expression.right;
      const rhsText = rhs.getText(sf);

      if (isModuleExportsExpr(lhs, ts)) {
        if (hasDefaultExport) return { ok: false, reason: 'unsafe_cjs_pattern' };
        hasDefaultExport = true;
        edits.push({
          start: stmt.getStart(sf),
          end: stmt.getEnd(),
          text: `export default ${rhsText};`
        });
        handledNodes.add(lhs);
        handledNodes.add(lhs.expression);
        handledNodes.add(lhs.name);
        continue;
      }

      if (ts.isPropertyAccessExpression(lhs)) {
        const isDirectExports =
          ts.isIdentifier(lhs.expression) && lhs.expression.text === 'exports';
        const isModuleNamedExports = isModuleExportsExpr(lhs.expression, ts);

        if (isDirectExports || isModuleNamedExports) {
          const exportName = lhs.name.text;
          if (!isValidExportIdentifier(exportName) || seenExportNames.has(exportName)) {
            return { ok: false, reason: 'unsafe_cjs_pattern' };
          }
          seenExportNames.add(exportName);
          hasNamedExport = true;

          if (topLevelDeclared.has(exportName)) {
            if (ts.isIdentifier(rhs) && rhs.text === exportName) {
              edits.push({
                start: stmt.getStart(sf),
                end: stmt.getEnd(),
                text: `export { ${exportName} };`
              });
            } else {
              return { ok: false, reason: 'unsafe_cjs_pattern' };
            }
          } else {
            edits.push({
              start: stmt.getStart(sf),
              end: stmt.getEnd(),
              text: `export const ${exportName} = ${rhsText};`
            });
          }

          handledNodes.add(lhs);
          handledNodes.add(lhs.name);
          if (isDirectExports) {
            handledNodes.add(lhs.expression);
          } else {
            handledNodes.add(lhs.expression);
            handledNodes.add(lhs.expression.expression);
            handledNodes.add(lhs.expression.name);
          }
        }
      }
    }
  }

  if (hasDefaultExport && hasNamedExport) {
    return { ok: false, reason: 'unsafe_cjs_pattern' };
  }

  // Reject any unhandled require / module.exports / module[...] / exports / __dirname / __filename references anywhere in the AST
  let unsafe = false;
  const checkNode = (node) => {
    if (unsafe) return;
    if (ts.isIdentifier(node) && !handledNodes.has(node) && !isPropertyKeyOrNamePosition(node, ts)) {
      if (
        node.text === 'require' ||
        node.text === 'exports' ||
        node.text === '__dirname' ||
        node.text === '__filename'
      ) {
        unsafe = true;
        return;
      }
      if (node.text === 'module') {
        const parent = node.parent;
        if (
          parent &&
          ((ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === 'exports') ||
            (ts.isElementAccessExpression(parent) && parent.expression === node))
        ) {
          unsafe = true;
          return;
        }
      }
    }
    ts.forEachChild(node, checkNode);
  };
  checkNode(sf);
  if (unsafe) {
    return { ok: false, reason: 'unsafe_cjs_pattern' };
  }

  if (edits.length === 0) {
    return { ok: true, code };
  }

  let transformed = code;
  edits.sort((a, b) => b.start - a.start);
  for (const edit of edits) {
    transformed = transformed.slice(0, edit.start) + edit.text + transformed.slice(edit.end);
  }

  const checkSf = ts.createSourceFile(fileName, transformed, ts.ScriptTarget.Latest, true, scriptKind);
  if ((checkSf.parseDiagnostics || []).length > 0) {
    return { ok: false, reason: 'parse_error_after_transform' };
  }

  return { ok: true, code: transformed };
}

export function runModuleCodemod(
  mod,
  { legacyRoot, force = false, cwd = process.cwd(), targetSrcRoot = 'src', dryRun = false, ts: tsOverride } = {}
) {
  if (!mod || mod.codemodEligible !== true || mod.wave !== 0) {
    throw createCodemodError(
      'CODEMOD_INELIGIBLE',
      `Module "${mod?.name || '(unknown)'}" is not eligible for codemod (requires codemodEligible === true && wave === 0).`
    );
  }

  const oldPaths = Array.isArray(mod.oldPaths) ? mod.oldPaths : [];
  const newPaths = Array.isArray(mod.newPaths) ? mod.newPaths : [];

  if (oldPaths.length === 0) {
    throw createCodemodError('EMPTY_OLD_PATHS', `Module "${mod?.name || '(unknown)'}" has no oldPaths.`);
  }
  if (newPaths.length > 0 && newPaths.length !== oldPaths.length) {
    throw createCodemodError(
      'PATH_COUNT_MISMATCH',
      `Module "${mod?.name || '(unknown)'}" has ${oldPaths.length} oldPaths but ${newPaths.length} newPaths.`
    );
  }

  const absSrcRoot = path.resolve(cwd, targetSrcRoot);
  const realSrcRoot = resolveRealPathWithFallback(absSrcRoot);
  const seenRealTargets = new Set();
  const plan = [];

  for (let i = 0; i < oldPaths.length; i++) {
    const oldRel = oldPaths[i];
    const absOld = path.resolve(cwd, oldRel);

    let absTargetCandidate;
    if (newPaths.length > 0) {
      absTargetCandidate = path.resolve(cwd, newPaths[i]);
    } else {
      const legacyBase = legacyRoot ? path.resolve(cwd, legacyRoot) : path.dirname(absOld);
      const sub = path.relative(legacyBase, absOld);
      absTargetCandidate = path.join(absSrcRoot, sub);
    }

    const absTarget =
      fs.existsSync(absTargetCandidate) && fs.statSync(absTargetCandidate).isDirectory()
        ? path.join(absTargetCandidate, path.basename(absOld))
        : absTargetCandidate;

    if (!isStrictlyInside(absSrcRoot, absTarget)) {
      throw createCodemodError(
        'PATH_OUTSIDE_SRC',
        `Codemod target "${toPosixRel(cwd, absTarget)}" escapes targetSrcRoot "${targetSrcRoot}".`
      );
    }

    const realTarget = resolveRealPathWithFallback(absTarget);
    if (!isStrictlyInside(realSrcRoot, realTarget)) {
      throw createCodemodError(
        'PATH_OUTSIDE_SRC',
        `Codemod target "${toPosixRel(cwd, absTarget)}" resolves outside targetSrcRoot "${targetSrcRoot}".`
      );
    }

    if (seenRealTargets.has(realTarget)) {
      throw createCodemodError(
        'DUPLICATE_TARGET_PATH',
        `Duplicate codemod target path detected: "${toPosixRel(cwd, absTarget)}".`
      );
    }
    seenRealTargets.add(realTarget);
    plan.push({ oldRel, absOld, absTarget });
  }

  const ts = tsOverride !== undefined ? tsOverride : loadTypeScript([cwd], { optional: true });
  const migratedFiles = [];
  const skippedFiles = [];
  const requiresAiFiles = [];

  for (const item of plan) {
    const { oldRel, absOld, absTarget } = item;
    if (!fs.existsSync(absOld) || !fs.statSync(absOld).isFile()) {
      requiresAiFiles.push({ oldPath: oldRel, reason: 'missing_or_directory' });
      continue;
    }

    const ext = path.extname(absOld).toLowerCase();
    const code = fs.readFileSync(absOld, 'utf8');
    const isPureLogic =
      !['.vue', '.jsx', '.tsx'].includes(ext) &&
      !/\bhtml`|React\.createElement|\b(?:from\s+|require\s*\(\s*)['"](?:react|react-dom|next|vue|nuxt|vuex|pinia|redux|lit|lit-element|lit-html|@open-wc)(?:\/[^'"]*)?['"]/.test(code);

    if (!isPureLogic) {
      requiresAiFiles.push({ oldPath: oldRel, reason: 'ui_or_framework_syntax' });
      continue;
    }

    if (fs.existsSync(absTarget) && !force) {
      skippedFiles.push(toPosixRel(cwd, absTarget));
      continue;
    }

    let outputCode = code;
    if (!ts) {
      if (/\b(?:require\s*\(|require\s*\.\s*resolve\b|module\.exports\b|exports\s*\.|__dirname\b|__filename\b)/.test(code)) {
        requiresAiFiles.push({ oldPath: oldRel, reason: 'ts_unavailable_for_safe_codemod' });
        continue;
      }
    } else {
      const tx = transformCjsToEsmAst(code, absOld, ts);
      if (!tx.ok) {
        requiresAiFiles.push({ oldPath: oldRel, reason: tx.reason });
        continue;
      }
      outputCode = tx.code;
    }

    if (!dryRun) {
      ensureDir(path.dirname(absTarget));
      fs.writeFileSync(absTarget, outputCode, 'utf8');
    }
    migratedFiles.push({ from: oldRel, to: toPosixRel(cwd, absTarget) });
  }

  return { migratedFiles, skippedFiles, requiresAiFiles };
}
