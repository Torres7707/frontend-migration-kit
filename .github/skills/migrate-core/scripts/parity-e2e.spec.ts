import { test, expect, chromium, type BrowserContextOptions, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const OLD_BASE = process.env.OLD_URL || 'http://localhost:3000'; // 老分支本地服务
const NEW_BASE = process.env.NEW_URL || 'http://localhost:5173'; // 新分支本地服务
const MODE = process.env.PARITY_MODE || 'verify'; // 'record' 录老分支基准 | 'verify' 验新分支
const CHANNEL = process.env.PW_CHANNEL || 'chrome'; // 离线或受限环境可直接复用本机 'chrome' 或 'msedge'
const DATA_DIR = process.env.PARITY_DATA_DIR || '.parity'; // 快照/HAR/登录态目录
const API_MATCHES = (process.env.PARITY_API_MATCH || '/api/')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean); // 支持逗号分隔多前缀，如 '/service-a,/oauth,/api/'
const API_REGEX = process.env.PARITY_API_REGEX ? new RegExp(process.env.PARITY_API_REGEX, 'i') : null; // 可选完整正则（由 e2e-run 自动派生）
const AUTH_STATE = process.env.PARITY_AUTH_STATE || path.join(DATA_DIR, 'auth.json'); // Cookies + localStorage
const AUTH_SESSION_STATE = process.env.PARITY_AUTH_SESSION || path.join(DATA_DIR, 'auth-session.json'); // 跨端口 sessionStorage / localStorage 补丁
const AUTH_PROFILE_PATH = process.env.PARITY_AUTH_PROFILE || path.join(DATA_DIR, 'auth-profile.json'); // 项目鉴权画像
const STATIC_ASSET_RE = /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot)$/i;
const DEFAULT_LOGIN_HOSTS = ['login.microsoftonline.com', 'auth0.com', 'okta.com'];

interface AuthProfile {
  authRoutes?: string[];
  customAuthRoutes?: string[];
  loginHosts?: string[];
  readySelector?: string | null;
}

interface AuthSessionData {
  origin?: string;
  localStorage?: Record<string, string>;
  sessionStorage?: Record<string, string>;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildHarUrlFilter(): string | RegExp {
  if (process.env.PARITY_API_GLOB) return process.env.PARITY_API_GLOB;
  if (process.env.PARITY_API_REGEX) {
    return new RegExp(`^https?:\\/\\/[^/]+(?:${process.env.PARITY_API_REGEX})`, 'i');
  }
  if (process.env.PARITY_API_MATCH) {
    const joined = API_MATCHES.map(escapeRegExp).join('|');
    if (joined) return new RegExp(`(?:${joined})`, 'i');
  }
  return '**/api/**';
}

const API_HAR_FILTER = buildHarUrlFilter();

function isMatchedApiUrl(url: string): boolean {
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {}
  if (STATIC_ASSET_RE.test(pathname)) return false;
  if (API_REGEX) return API_REGEX.test(pathname);
  return API_MATCHES.some((prefix) => url.includes(prefix));
}

function loadAuthProfile(): AuthProfile {
  if (!fs.existsSync(AUTH_PROFILE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(AUTH_PROFILE_PATH, 'utf8')) as AuthProfile;
  } catch {
    return {};
  }
}

function loadAuthSession(): AuthSessionData | null {
  if (!fs.existsSync(AUTH_SESSION_STATE)) return null;
  try {
    return JSON.parse(fs.readFileSync(AUTH_SESSION_STATE, 'utf8')) as AuthSessionData;
  } catch {
    return null;
  }
}

// 跨端口复用认证态：把 localhost:3000 录下的 localStorage 同步映射到目标 origin（如 localhost:5173）
function loadRemappedStorageState(
  authStatePath: string,
  targetBaseUrl: string
): BrowserContextOptions['storageState'] | undefined {
  if (!fs.existsSync(authStatePath)) return undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(authStatePath, 'utf8')) as {
      cookies?: Array<Record<string, unknown>>;
      origins?: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
    };
    const targetOrigin = new URL(targetBaseUrl).origin;
    const origins = Array.isArray(raw.origins) ? [...raw.origins] : [];
    const hasTarget = origins.some((o) => o.origin === targetOrigin);
    if (!hasTarget && origins.length > 0) {
      const donor = origins.find((o) => Array.isArray(o.localStorage) && o.localStorage.length > 0) || origins[0];
      if (donor && Array.isArray(donor.localStorage) && donor.localStorage.length > 0) {
        origins.push({
          origin: targetOrigin,
          localStorage: donor.localStorage.map((entry) => ({ name: entry.name, value: entry.value }))
        });
      }
    }
    return {
      cookies: (raw.cookies || []) as never,
      origins
    };
  } catch {
    return authStatePath;
  }
}

function isLoginLikeRoute(urlOrPath: string, authRoutes: string[]): boolean {
  let pathname = urlOrPath;
  try {
    pathname = new URL(urlOrPath).pathname;
  } catch {}
  const lower = pathname.toLowerCase();
  const candidates = [...new Set([...authRoutes, '/login', '/ssologin', '/signin', '/oauth/authorize'])];
  return candidates.some((r) => {
    const nr = r.toLowerCase();
    return nr && (lower === nr || lower.startsWith(`${nr}/`) || lower.startsWith(`${nr}?`));
  });
}

interface CapturedCall {
  method: string;
  pathWithQuery: string;
  body: unknown;
}

// 固定时间与随机数，消除渲染与请求中的动态噪声
async function freezeDeterminism(page: Page) {
  await page.addInitScript(() => {
    const fixed = new Date('2026-06-15T08:00:00.000Z').valueOf();
    Date.now = () => fixed;
    let seed = 42;
    Math.random = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
  });
}

// 采集页面语义快照：Playwright >= 1.49 使用 ariaSnapshot；低版本自动降级为 DOM 语义采集
async function captureSemanticSnapshot(page: Page, rootSelector: string) {
  const rootLocator = page.locator(rootSelector);
  if (typeof (rootLocator as { ariaSnapshot?: () => Promise<string> }).ariaSnapshot === 'function') {
    return await (rootLocator as { ariaSnapshot: () => Promise<string> }).ariaSnapshot();
  }
  return await rootLocator.evaluate((el) => {
    const controls = [...el.querySelectorAll('button, a, input, select, textarea, [role]')].map((n) => ({
      tag: n.tagName,
      text: (n as HTMLElement).innerText?.trim().slice(0, 60),
      disabled: (n as HTMLButtonElement).disabled ?? false,
      value: (n as HTMLInputElement).value ?? undefined
    }));
    return { visibleText: (el as HTMLElement).innerText.trim(), controls };
  });
}

async function runWithCapture(
  caseName: string,
  routePath: string,
  rootSelector: string,
  interact: (page: Page) => Promise<void>
) {
  const harPath = path.resolve(DATA_DIR, `har/${caseName}.har`);
  const goldenPath = path.resolve(DATA_DIR, `golden/${caseName}.json`);
  fs.mkdirSync(path.dirname(harPath), { recursive: true });
  fs.mkdirSync(path.dirname(goldenPath), { recursive: true });

  const baseUrl = MODE === 'record' ? OLD_BASE : NEW_BASE;
  const targetOrigin = new URL(baseUrl).origin;
  const authProfile = loadAuthProfile();
  const authSession = loadAuthSession();
  const browser = await chromium.launch({ channel: CHANNEL, headless: true });
  const contextOptions: BrowserContextOptions =
    MODE === 'record' ? { recordHar: { path: harPath, urlFilter: API_HAR_FILTER } } : {};
  const remappedStorageState = loadRemappedStorageState(AUTH_STATE, baseUrl);
  if (remappedStorageState) {
    contextOptions.storageState = remappedStorageState;
  }

  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  await freezeDeterminism(page);

  if (authSession) {
    await page.addInitScript(
      ({ expectedOrigin, sessionEntries, localEntries }) => {
        if (window.location.origin !== expectedOrigin) return;
        for (const [k, v] of Object.entries(localEntries || {})) {
          if (localStorage.getItem(k) === null) localStorage.setItem(k, String(v));
        }
        for (const [k, v] of Object.entries(sessionEntries || {})) {
          if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, String(v));
        }
      },
      {
        expectedOrigin: targetOrigin,
        sessionEntries: authSession.sessionStorage || {},
        localEntries: authSession.localStorage || {}
      }
    );
  }

  if (MODE === 'verify') {
    // 新分支回放老分支录下的同一份接口响应；若新分支多发了老分支没有的接口，直接 abort 报错！
    await page.routeFromHAR(harPath, { url: API_HAR_FILTER, update: false, notFound: 'abort' });
  }

  const outboundApis: CapturedCall[] = [];
  page.on('request', (req) => {
    if (isMatchedApiUrl(req.url())) {
      const u = new URL(req.url());
      u.searchParams.sort();
      let body: unknown = req.postData();
      try {
        if (typeof body === 'string') body = JSON.parse(body);
      } catch {}
      outboundApis.push({
        method: req.method(),
        pathWithQuery: `${u.pathname}${u.search}`,
        body
      });
    }
  });

  await page.goto(`${baseUrl}${routePath}`, { waitUntil: 'networkidle' });

  // 登录/SSO 跳转失效自动识别：抛出 PARITY_AUTH_EXPIRED 供 e2e-run 自动弹窗重登并续跑
  const authRoutes = [...(authProfile.authRoutes || []), ...(authProfile.customAuthRoutes || [])];
  const loginHosts = [...new Set([...DEFAULT_LOGIN_HOSTS, ...(authProfile.loginHosts || [])])];
  if (!isLoginLikeRoute(routePath, authRoutes)) {
    let landedUrl: URL | null = null;
    try {
      landedUrl = new URL(page.url());
    } catch {}
    const hostHit = landedUrl
      ? loginHosts.some((h) => landedUrl!.hostname.toLowerCase().includes(h.toLowerCase()))
      : false;
    const pathHit = landedUrl ? isLoginLikeRoute(landedUrl.pathname, authRoutes) : false;
    if (hostHit || pathHit) {
      await context.close();
      await browser.close();
      throw new Error(`PARITY_AUTH_EXPIRED: 页面跳转到登录/SSO 页 (${page.url()})，请重新登录更新认证态`);
    }
  }

  if (authProfile.readySelector) {
    await page.locator(authProfile.readySelector).first().waitFor({ timeout: 10000 }).catch(() => {});
  }

  await interact(page);
  await page.waitForLoadState('networkidle');

  const ariaTree = await captureSemanticSnapshot(page, rootSelector);
  const storage = await page.evaluate(() => {
    const local: Record<string, string | null> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      local[k] = localStorage.getItem(k);
    }
    const session: Record<string, string | null> = {};
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)!;
      session[k] = sessionStorage.getItem(k);
    }
    return { localStorage: local, sessionStorage: session };
  });

  await context.close();
  await browser.close();

  const snapshot = { outboundApis, ariaTree, storage };
  if (MODE === 'record') {
    fs.writeFileSync(goldenPath, JSON.stringify(snapshot, null, 2), 'utf8');
  } else {
    const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
    if (JSON.stringify(snapshot.outboundApis) !== JSON.stringify(golden.outboundApis)) {
      console.error(`[${caseName}] API 调用序列差异（老: ${golden.outboundApis.length} 条, 新: ${snapshot.outboundApis.length} 条）:`);
      const maxLen = Math.max(golden.outboundApis.length, snapshot.outboundApis.length);
      for (let i = 0; i < maxLen; i++) {
        const o = golden.outboundApis[i];
        const n = snapshot.outboundApis[i];
        if (JSON.stringify(o) !== JSON.stringify(n)) {
          console.error(`  #${i + 1}\n    OLD: ${JSON.stringify(o)}\n    NEW: ${JSON.stringify(n)}`);
        }
      }
    }
    expect(snapshot.outboundApis, '发出的 API 序列或入参不一致').toEqual(golden.outboundApis);
    expect(snapshot.storage, 'localStorage / sessionStorage 写入结果不一致').toEqual(golden.storage);
    expect(snapshot.ariaTree, '页面语义结构/文案/按钮状态不一致').toEqual(golden.ariaTree);
  }
}

test('示例：订单列表查询与状态筛选一致性', async () => {
  await runWithCapture('order-list-filter', '/orders', 'main', async (page) => {
    // 在此编写新旧页面共用的用户语义操作（优先用 getByRole / getByText / getByLabel，不依赖 CSS class）
  });
});
