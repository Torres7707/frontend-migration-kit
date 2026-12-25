import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function resolveTypeScriptPath() {
  const pkgJsonPath = path.join(REPO_ROOT, 'package.json');
  const rootReq = fs.existsSync(pkgJsonPath) ? createRequire(pkgJsonPath) : null;
  const selfReq = createRequire(import.meta.url);

  if (process.env.PARITY_TS_PATH) {
    const candidate = process.env.PARITY_TS_PATH;
    if (rootReq) {
      try {
        return rootReq.resolve(candidate);
      } catch {
        // Fall through to filesystem check and selfReq
      }
    }
    try {
      return selfReq.resolve(candidate);
    } catch {
      if (fs.existsSync(candidate)) {
        return path.resolve(candidate);
      }
    }
  }

  if (rootReq) {
    try {
      return rootReq.resolve('typescript');
    } catch {
      // Fall through to selfReq
    }
  }

  try {
    return selfReq.resolve('typescript');
  } catch {
    return null;
  }
}

export function resolveTypeScript() {
  const tsPath = resolveTypeScriptPath();
  if (!tsPath) {
    throw new Error('Unable to resolve typescript; run npm install or set PARITY_TS_PATH');
  }
  const req = createRequire(import.meta.url);
  return req(tsPath);
}

export function initTempGitRepo(files = {}, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), opts.prefix || 'fmk-test-'));
  const git = (args) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });

  try {
    git(['init', '-q']);
    git(['config', 'user.name', 'Test User']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'commit.gpgsign', 'false']);

    for (const [relPath, content] of Object.entries(files)) {
      const absPath = path.join(dir, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      if (typeof content === 'string' || Buffer.isBuffer(content)) {
        fs.writeFileSync(absPath, content);
      } else {
        fs.writeFileSync(absPath, JSON.stringify(content, null, 2) + '\n', 'utf8');
      }
    }

    git(['add', '-A']);
    git(['commit', '-q', '--no-verify', '--allow-empty', '-m', 'chore: init test repo']);
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

// 测试子进程一律使用临时「内部名称清单」目录：既不读取也不写入使用者本机清单。
let hermeticNeutralityHome = null;
function getHermeticNeutralityHome() {
  if (hermeticNeutralityHome) return hermeticNeutralityHome;
  hermeticNeutralityHome = fs.mkdtempSync(path.join(os.tmpdir(), 'fmk-neutrality-home-'));
  process.on('exit', () => {
    try {
      fs.rmSync(hermeticNeutralityHome, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  });
  return hermeticNeutralityHome;
}

export function runCli(scriptRel, args = [], opts = {}) {
  const scriptAbs = path.isAbsolute(scriptRel) ? scriptRel : path.join(REPO_ROOT, scriptRel);
  const tsPath = resolveTypeScriptPath();
  const env = {
    ...process.env,
    ...(tsPath ? { PARITY_TS_PATH: tsPath } : {}),
    FMK_NEUTRALITY_HOME: getHermeticNeutralityHome(),
    ...(opts.env || {})
  };
  const res = spawnSync(process.execPath, [scriptAbs, ...args], {
    cwd: opts.cwd || REPO_ROOT,
    env,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    input: opts.input
  });

  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || ''
  };
}
