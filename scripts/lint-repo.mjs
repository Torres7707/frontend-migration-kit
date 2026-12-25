import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { REPO_ROOT } from '../tests/helpers/test-env.mjs';

const TARGET_ROOT = process.env.LINT_REPO_ROOT
  ? path.resolve(process.env.LINT_REPO_ROOT)
  : REPO_ROOT;
const MJS_ROOTS = ['.github', 'scripts', 'tests'];
const NEUTRALITY_SCOPES = ['.github', 'README.md', 'CHANGELOG.md', '.parity', '.vscode'];
const NEUTRALITY_SKIP = new Set(['tests/p1-17-neutrality.test.mjs', 'scripts/lint-repo.mjs']);
const PERSONAL_PATH_SKIP = new Set(['scripts/lint-repo.mjs', 'tests/p1-17-neutrality.test.mjs']);
const NEUTRALITY_DENYLIST = [
  { label: 'SC CLI', re: /SC CLI/i },
  { label: 'VS403463', re: /VS403463/i },
  { label: 'Microsoft Entra', re: /Microsoft Entra/i },
  { label: 'Entra', re: /\bEntra\b/i },
  { label: 'ssoLogin', re: /ssoLogin/i },
  { label: 'company commit-msg', re: /公司\s*`?commit-msg/ },
  { label: 'company internal', re: /公司内部/ },
  { label: 'your company', re: /你公司/ }
];
const PERSONAL_PATH_RULES = [
  { label: 'macOS /Users/ path', re: /\/Users\// },
  { label: 'Windows C:\\Users\\ path', re: /C:\\+Users\\/i },
  { label: 'Linux /home/ path', re: /\/home\// }
];

function collectMjsFiles(relDir) {
  const absDir = path.join(TARGET_ROOT, relDir);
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

function gitLsFiles(args = []) {
  const out = execFileSync('git', ['ls-files', ...args], {
    cwd: TARGET_ROOT,
    encoding: 'utf8'
  });
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

const errors = [];

// 1. node --check on every .mjs file under .github/, scripts/, tests/
const mjsFiles = MJS_ROOTS.flatMap(collectMjsFiles).sort();
for (const relPath of mjsFiles) {
  const res = spawnSync(process.execPath, ['--check', path.join(TARGET_ROOT, relPath)], {
    cwd: TARGET_ROOT,
    encoding: 'utf8'
  });
  if (res.status !== 0) {
    errors.push(`[syntax] ${relPath}: ${(res.stderr || res.stdout).trim()}`);
  }
}

// 2. Validate tracked .json files (plus root package.json if not yet staged)
const jsonFileSet = new Set(gitLsFiles(['*.json']));
if (fs.existsSync(path.join(TARGET_ROOT, 'package.json'))) {
  jsonFileSet.add('package.json');
}
const jsonFiles = [...jsonFileSet].sort();
for (const relPath of jsonFiles) {
  const absPath = path.join(TARGET_ROOT, relPath);
  if (!fs.existsSync(absPath)) continue;
  const raw = fs.readFileSync(absPath, 'utf8');
  const text = relPath === '.vscode/settings.migration.example.json' ? stripJsoncComments(raw) : raw;
  try {
    JSON.parse(text);
  } catch (err) {
    errors.push(`[json] ${relPath}: ${err.message}`);
  }
}

// 3. Open-source neutrality denylist
const scopedFiles = gitLsFiles(['--', ...NEUTRALITY_SCOPES]).filter((f) => !NEUTRALITY_SKIP.has(f));
for (const relPath of scopedFiles) {
  const absPath = path.join(TARGET_ROOT, relPath);
  if (!fs.existsSync(absPath)) continue;
  const lines = fs.readFileSync(absPath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of NEUTRALITY_DENYLIST) {
      if (rule.re.test(line)) {
        errors.push(`[neutrality] ${relPath}:${i + 1} (${rule.label}): ${line.trim()}`);
      }
    }
  }
}

// 4. Reject tracked .env / .env.* files (except .env.example)
const trackedFiles = gitLsFiles();
for (const relPath of trackedFiles) {
  const base = path.posix.basename(relPath);
  if ((base === '.env' || base.startsWith('.env.')) && base !== '.env.example') {
    errors.push(`[env-leak] ${relPath} must not be tracked in git`);
  }
}

// 5. Reject hardcoded personal filesystem paths in tracked files
const personalPathFiles = trackedFiles.filter((f) => !PERSONAL_PATH_SKIP.has(f));
for (const relPath of personalPathFiles) {
  const absPath = path.join(TARGET_ROOT, relPath);
  if (!fs.existsSync(absPath)) continue;
  const lines = fs.readFileSync(absPath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of PERSONAL_PATH_RULES) {
      if (rule.re.test(line)) {
        errors.push(`[personal-path] ${relPath}:${i + 1} (${rule.label}): ${line.trim()}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`lint-repo FAILED with ${errors.length} error(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(
  `lint-repo OK: ${mjsFiles.length} .mjs syntax-checked, ${jsonFiles.length} .json validated, ${scopedFiles.length} neutrality-scanned, ${trackedFiles.length} tracked files checked for .env leaks, ${personalPathFiles.length} checked for personal paths`
);
