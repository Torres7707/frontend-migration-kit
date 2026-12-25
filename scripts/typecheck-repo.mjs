import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, resolveTypeScript } from '../tests/helpers/test-env.mjs';

const MJS_ROOTS = ['.github', 'scripts', 'tests'];

function collectMjsFiles(relDir) {
  const absDir = path.join(REPO_ROOT, relDir);
  if (!fs.existsSync(absDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const relPath = path.posix.join(relDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMjsFiles(relPath));
    } else if (entry.name.endsWith('.mjs')) {
      results.push(relPath);
    }
  }
  return results;
}

function formatDiagnostic(ts, diag) {
  const message = ts.flattenDiagnosticMessageText(diag.messageText, '\n');
  if (diag.file && typeof diag.start === 'number') {
    const { line, character } = diag.file.getLineAndCharacterOfPosition(diag.start);
    const rel = path.relative(REPO_ROOT, diag.file.fileName).split(path.sep).join('/');
    return `${rel}:${line + 1}:${character + 1} - TS${diag.code}: ${message}`;
  }
  return `TS${diag.code}: ${message}`;
}

const ts = resolveTypeScript();

const specPath = path.join(REPO_ROOT, '.github/skills/migrate-core/scripts/parity-e2e.spec.ts');
const stubPath = path.join(REPO_ROOT, 'tests/types/playwright-stub.d.ts');

const program = ts.createProgram([specPath, stubPath], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: false,
  skipLibCheck: true,
  allowJs: false,
  noEmit: true,
  types: []
});

const errors = [];
for (const diag of ts.getPreEmitDiagnostics(program)) {
  errors.push(`[ts] ${formatDiagnostic(ts, diag)}`);
}

const mjsFiles = MJS_ROOTS.flatMap(collectMjsFiles).sort();
for (const relPath of mjsFiles) {
  const absPath = path.join(REPO_ROOT, relPath);
  const code = fs.readFileSync(absPath, 'utf8');
  const sf = ts.createSourceFile(absPath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const parseDiagnostics = sf.parseDiagnostics || [];
  for (const diag of parseDiagnostics) {
    errors.push(`[mjs-parse] ${formatDiagnostic(ts, diag)}`);
  }
}

if (errors.length > 0) {
  console.error(`typecheck-repo FAILED with ${errors.length} diagnostic(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(
  `typecheck-repo OK (ts ${ts.version}): parity-e2e.spec.ts + playwright-stub.d.ts clean, ${mjsFiles.length} .mjs files parsed with 0 diagnostics`
);
