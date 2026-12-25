import fs from 'node:fs';
import path from 'node:path';
import { CWD, ensureDir, toPosixRel } from './fs-git.mjs';

function transformCjsToEsm(code) {
  let out = code;
  // const { a, b } = require('x') -> import { a, b } from 'x'
  out = out.replace(
    /\b(?:const|let|var)\s+(\{[^}]+\})\s*=\s*require\s*\(\s*(['"][^'"]+['"])\s*\)\s*;?/g,
    'import $1 from $2;'
  );
  // const X = require('x') -> import X from 'x'
  out = out.replace(
    /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*require\s*\(\s*(['"][^'"]+['"])\s*\)\s*;?/g,
    'import $1 from $2;'
  );
  // module.exports = expr -> export default expr
  out = out.replace(/\bmodule\.exports\s*=\s*/g, 'export default ');
  // exports.foo = expr -> export const foo = expr
  out = out.replace(/\bexports\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*/g, 'export const $1 = ');
  return out;
}

export function runModuleCodemod(mod, { legacyRoot, force = false } = {}) {
  const migratedFiles = [];
  const skippedFiles = [];
  const requiresAiFiles = [];

  const oldPaths = mod.oldPaths || [];
  const newPaths = mod.newPaths || [];

  for (let i = 0; i < oldPaths.length; i++) {
    const oldRel = oldPaths[i];
    const absOld = path.resolve(CWD, oldRel);
    if (!fs.existsSync(absOld) || !fs.statSync(absOld).isFile()) {
      requiresAiFiles.push({ oldPath: oldRel, reason: 'missing_or_directory' });
      continue;
    }

    const ext = path.extname(absOld).toLowerCase();
    const code = fs.readFileSync(absOld, 'utf8');
    const isPureLogic =
      !['.vue', '.jsx', '.tsx'].includes(ext) &&
      !/\bhtml`|React\.createElement|\bfrom\s+['"](?:react|vue|vuex|pinia|redux|lit|@open-wc)/.test(code);

    if (!isPureLogic) {
      requiresAiFiles.push({ oldPath: oldRel, reason: 'ui_or_framework_syntax' });
      continue;
    }

    // Derive destination path preserving filename
    let targetRel = newPaths[i] || newPaths[0] || '';
    if (!targetRel) {
      const legacyBase = legacyRoot ? path.resolve(CWD, legacyRoot) : path.dirname(absOld);
      const sub = path.relative(legacyBase, absOld);
      targetRel = toPosixRel(CWD, path.join(CWD, 'src', sub));
    }
    const absTargetCandidate = path.resolve(CWD, targetRel);
    const absTarget =
      fs.existsSync(absTargetCandidate) && fs.statSync(absTargetCandidate).isDirectory()
        ? path.join(absTargetCandidate, path.basename(absOld))
        : absTargetCandidate;

    if (fs.existsSync(absTarget) && !force) {
      skippedFiles.push(toPosixRel(CWD, absTarget));
      continue;
    }

    const transformed = transformCjsToEsm(code);
    ensureDir(path.dirname(absTarget));
    fs.writeFileSync(absTarget, transformed, 'utf8');
    migratedFiles.push({ from: oldRel, to: toPosixRel(CWD, absTarget) });
  }

  return { migratedFiles, skippedFiles, requiresAiFiles };
}
