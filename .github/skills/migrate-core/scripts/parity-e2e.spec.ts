import { test, expect, chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const OLD_BASE = process.env.OLD_URL || 'http://localhost:3000'; // 老分支本地服务
const NEW_BASE = process.env.NEW_URL || 'http://localhost:5173'; // 新分支本地服务
const MODE = process.env.PARITY_MODE || 'verify'; // 'record' 录老分支基准 | 'verify' 验新分支
const CHANNEL = process.env.PW_CHANNEL || 'chrome'; // 离线或受限环境可直接复用本机 'chrome' / 'chromium' / 'msedge'
const BROWSER_PATH = process.env.PARITY_BROWSER_PATH || '';
const HEADLESS = process.env.PARITY_HEADED !== '1';
const ALLOW_REAL_WRITES = process.env.PARITY_ALLOW_REAL_WRITES === '1';
const ALLOW_STALE_GOLDEN = process.env.PARITY_ALLOW_STALE_GOLDEN === '1';
const VISUAL_CHECK = process.env.PARITY_VISUAL_CHECK === '1';
const LEGACY_HEAD = process.env.PARITY_LEGACY_HEAD || null;
const DATA_DIR = process.env.PARITY_DATA_DIR || '.parity'; // 快照/HAR/登录态目录
const AUTH_PROFILE_PATH = process.env.PARITY_AUTH_PROFILE || path.join(DATA_DIR, 'auth-profile.json');
const STATIC_ASSET_RE = /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot)$/i;
const DEFAULT_LOGIN_HOSTS = ['login.microsoftonline.com', 'auth0.com', 'okta.com'];
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ISO_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const SENSITIVE_KEY_RE =
  /(?:authorization|cookie|set-cookie|x-auth-token|x-csrf-token|x-xsrf-token|password|passwd|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token)/i;

interface AuthProfile {
  authRoutes?: string[];
  customAuthRoutes?: string[];
  authEndpoints?: string[];
  loginHosts?: string[];
  devProxyPrefixes?: string[];
  readySelector?: string | null;
  allowRealWrites?: boolean;
  storageAllowlist?: string[];
  headerAllowlist?: string[];
}

interface AuthSessionData {
  origin?: string;
  localStorage?: Record<string, string>;
  sessionStorage?: Record<string, string>;
}

interface CapturedCall {
  key: string;
  method: string;
  pathWithQuery: string;
  headers?: Record<string, string>;
  body: unknown;
}

interface ApiMatcher {
  harFilter: string | RegExp;
  matches(url: string): boolean;
  keyFor(method: string, pathWithQuery: string, body: unknown): string;
}

// Pure-TS synchronous SHA-256 (FIPS 180-4) — avoids requiring node:crypto under minimal stub types
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, '0')).join('');
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(String(key || '').trim());
}

const MAX_MULTIPART_DEPTH = 8;

function extractMultipartBoundary(contentType?: string, rawBody?: string): string | null {
  if (contentType) {
    const m = String(contentType).match(
      /(?:^|;)\s*boundary\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s;"'\r\n]+))/i
    );
    const declared = (m?.[1] || m?.[2] || m?.[3] || '').trim();
    if (declared) return declared;
  }
  if (rawBody) {
    const leadMatch = String(rawBody).match(/^(?:[ \t]*\r?\n)*--([^\r\n]+?)[ \t]*(?:\r?\n|$)/);
    const candidate = (leadMatch?.[1] || '').trim();
    if (candidate && !candidate.endsWith('--')) return candidate;
  }
  return null;
}

function redactPlainSensitiveText(raw: string): string {
  const kvKey =
    '[A-Za-z0-9_.-]*(?:authorization|set-cookie|cookie|x-auth-token|x-csrf-token|x-xsrf-token|password|passwd|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token)[A-Za-z0-9_.-]*';
  const quotedKvRe = new RegExp(`(['"]?)\\b(${kvKey})\\1(\\s*[:=]\\s*)(['"])(?:\\\\.|(?!\\4)[^\\\\])*\\4`, 'gi');
  const unquotedKvRe = new RegExp(
    `\\b(${kvKey})(\\s*[:=]\\s*)(?!['"]|\\[REDACTED\\]|Bearer\\s+\\[REDACTED\\])[^\\s,;)}\\]&"']+`,
    'gi'
  );
  return String(raw || '')
    .replace(/\bBearer\s+[^\s'",;)}\]]+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b/g, '[REDACTED]')
    .replace(quotedKvRe, '$1$2$1$3$4[REDACTED]$4')
    .replace(
      /(^|[ \t])(authorization|set-cookie|cookie|x-auth-token|x-csrf-token|x-xsrf-token)(\s*:\s*)(?!['"])([^\r\n'"]+)/gim,
      (_m, lead: string, key: string, sep: string, val: string) => {
        if (/^Bearer\s+\[REDACTED\]$/i.test(val.trim())) return `${lead}${key}${sep}Bearer [REDACTED]`;
        return `${lead}${key}${sep}[REDACTED]`;
      }
    )
    .replace(unquotedKvRe, '$1$2[REDACTED]');
}

function parseMultipartPartHeaders(
  headerBlock: string,
  strict: boolean
): { headersText: string; contentType: string; dispositionName: string } {
  const lines = headerBlock.split(/\r?\n/);
  const unfolded: string[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    if (/^[ \t]+/.test(line) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += ` ${line.trim()}`;
    } else {
      unfolded.push(line);
    }
  }

  let contentType = '';
  let dispositionName = '';
  const sanitizedLines: string[] = [];
  for (const line of unfolded) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) {
      if (strict) throw new Error(`Malformed multipart part header: ${line.slice(0, 80)}`);
      sanitizedLines.push(redactPlainSensitiveText(line));
      continue;
    }
    const headerName = line.slice(0, colonIdx).trim();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(headerName)) {
      if (strict) throw new Error(`Malformed multipart header name: ${headerName.slice(0, 80)}`);
      sanitizedLines.push(redactPlainSensitiveText(line));
      continue;
    }
    const headerValue = line.slice(colonIdx + 1).trim();
    const lowerName = headerName.toLowerCase();
    if (lowerName === 'content-type') {
      contentType = headerValue;
    } else if (lowerName === 'content-disposition') {
      const nameMatch = headerValue.match(/\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s\r\n]+))/i);
      dispositionName = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? '').trim();
    }
    const safeVal = isSensitiveKey(headerName) ? '[REDACTED]' : redactPlainSensitiveText(headerValue);
    sanitizedLines.push(`${headerName}: ${safeVal}`);
  }
  const eol = headerBlock.includes('\r\n') ? '\r\n' : '\n';
  return { headersText: sanitizedLines.join(eol), contentType, dispositionName };
}

function redactMultipartPayload(
  raw: string,
  contentType?: string,
  opts: { strict?: boolean; depth?: number; maxDepth?: number } = {}
): string {
  const strict = opts.strict ?? true;
  const depth = opts.depth ?? 0;
  const maxDepth = opts.maxDepth ?? MAX_MULTIPART_DEPTH;
  if (depth > maxDepth) {
    throw new Error(`Multipart nesting exceeded max depth (${maxDepth})`);
  }

  const text = String(raw || '');
  const boundary = extractMultipartBoundary(contentType, text);
  if (!boundary) {
    if (strict) throw new Error('Multipart payload missing declared boundary');
    return redactPlainSensitiveText(text);
  }

  const delimRe = new RegExp(`(^|\\r?\\n)(--${escapeRegExp(boundary)}(--)?[ \\t]*)(?=\\r?\\n|$)`, 'g');
  const openMatches: Array<{ start: number; end: number; lead: string; marker: string }> = [];
  let closingMatch: { start: number; end: number; lead: string; marker: string } | null = null;
  let m: RegExpExecArray | null;
  while ((m = delimRe.exec(text)) !== null) {
    const entry = {
      start: m.index,
      end: m.index + m[0].length,
      lead: m[1],
      marker: m[2]
    };
    if (m[3] === '--') {
      closingMatch = entry;
      break;
    }
    openMatches.push(entry);
  }

  if (openMatches.length === 0 || !closingMatch) {
    if (strict) throw new Error(`Multipart payload missing opening or closing boundary (${boundary})`);
    return redactPlainSensitiveText(text);
  }

  const parts: string[] = [];
  const preamble = text.slice(0, openMatches[0].start);
  if (preamble) parts.push(redactPlainSensitiveText(preamble));

  for (let i = 0; i < openMatches.length; i++) {
    const cur = openMatches[i];
    const next = i + 1 < openMatches.length ? openMatches[i + 1] : closingMatch;
    parts.push(`${cur.lead}${cur.marker}`);

    const afterMarker = text.slice(cur.end, next.start);
    const lbMatch = afterMarker.match(/^(\r?\n)/);
    if (!lbMatch) {
      if (strict) throw new Error(`Malformed multipart part after boundary (${boundary})`);
      parts.push(redactPlainSensitiveText(afterMarker));
      continue;
    }
    const openEol = lbMatch[1];
    const partRaw = afterMarker.slice(openEol.length);
    const sepMatch = partRaw.match(/\r?\n\r?\n/);
    if (!sepMatch || sepMatch.index === undefined) {
      if (strict) throw new Error(`Malformed multipart part missing header/body separator (${boundary})`);
      parts.push(`${openEol}${redactPlainSensitiveText(partRaw)}`);
      continue;
    }
    const headerBlock = partRaw.slice(0, sepMatch.index);
    const sep = sepMatch[0];
    const partBody = partRaw.slice(sepMatch.index + sep.length);
    const parsedHeaders = parseMultipartPartHeaders(headerBlock, strict);

    let safeBody: string;
    if (isSensitiveKey(parsedHeaders.dispositionName)) {
      safeBody = '[REDACTED]';
    } else if (/^multipart\//i.test(parsedHeaders.contentType.trim())) {
      safeBody = redactMultipartPayload(partBody, parsedHeaders.contentType, {
        strict,
        depth: depth + 1,
        maxDepth
      });
    } else {
      safeBody = redactBodyText(partBody, parsedHeaders.contentType, {
        strict,
        depth: depth + 1,
        maxDepth
      });
    }
    parts.push(`${openEol}${parsedHeaders.headersText}${sep}${safeBody}`);
  }

  parts.push(`${closingMatch.lead}${closingMatch.marker}`);
  const epilogue = text.slice(closingMatch.end);
  if (epilogue) parts.push(redactPlainSensitiveText(epilogue));
  return parts.join('');
}

function redactFormUrlEncoded(raw: string): string {
  return String(raw || '')
    .split('&')
    .map((part) => {
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) return part;
      const rawKey = part.slice(0, eqIdx);
      let decodedKey = rawKey;
      try {
        decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      } catch {}
      if (isSensitiveKey(decodedKey) || isSensitiveKey(rawKey)) {
        return `${rawKey}=[REDACTED]`;
      }
      return part;
    })
    .join('&');
}

function redactSensitiveText(raw: string): string {
  const text = String(raw || '');
  if (/^(?:[ \t]*\r?\n)*--[^\r\n]+\r?\n/.test(text) && /Content-(?:Disposition|Type)\s*:/i.test(text)) {
    return redactMultipartPayload(text, undefined, { strict: false, depth: 0, maxDepth: MAX_MULTIPART_DEPTH });
  }
  return redactPlainSensitiveText(text);
}

function redactSensitiveObject(val: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') return redactSensitiveText(val);
  if (typeof val !== 'object') return val;
  if (seen.has(val as object)) return '[Circular]';
  seen.add(val as object);
  if (Array.isArray(val)) return val.map((item) => redactSensitiveObject(item, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    out[k] = isSensitiveKey(k) ? '[REDACTED]' : redactSensitiveObject(v, seen);
  }
  return out;
}

function normalizeDynamicString(input: string): string {
  return input.replace(ISO_TIMESTAMP_RE, '<ISO_TIMESTAMP>').replace(UUID_RE, '<UUID>');
}

function normalizeDynamicValue(val: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') return normalizeDynamicString(val);
  if (typeof val !== 'object') return val;
  if (seen.has(val as object)) return '[Circular]';
  seen.add(val as object);
  if (Array.isArray(val)) return val.map((item) => normalizeDynamicValue(item, seen));
  const sortedKeys = Object.keys(val as Record<string, unknown>).sort();
  const out: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    out[k] = normalizeDynamicValue((val as Record<string, unknown>)[k], seen);
  }
  return out;
}

function redactUrlQuery(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const k of [...u.searchParams.keys()]) {
      if (isSensitiveKey(k)) u.searchParams.set(k, '[REDACTED]');
    }
    return u.toString();
  } catch {
    return redactSensitiveText(rawUrl);
  }
}

function resolveEffectiveMimeType(
  declaredMime?: string,
  headers?: Array<{ name: string; value: string }>
): string | undefined {
  if (declaredMime && /\bboundary\s*=/i.test(declaredMime)) return declaredMime;
  if (Array.isArray(headers)) {
    const ctHeader = headers.find((h) => String(h.name || '').toLowerCase() === 'content-type');
    if (ctHeader && typeof ctHeader.value === 'string') {
      if (/\bboundary\s*=/i.test(ctHeader.value) || !declaredMime) return ctHeader.value;
    }
  }
  return declaredMime;
}

function redactBodyText(
  text: string,
  mimeType?: string,
  opts: { strict?: boolean; depth?: number; maxDepth?: number } = {}
): string {
  const mt = String(mimeType || '').toLowerCase();
  if (/multipart\//i.test(mt)) {
    return redactMultipartPayload(text, mimeType, {
      strict: opts.strict ?? true,
      depth: opts.depth ?? 0,
      maxDepth: opts.maxDepth ?? MAX_MULTIPART_DEPTH
    });
  }
  if (mt.includes('application/x-www-form-urlencoded')) {
    return redactFormUrlEncoded(text);
  }
  try {
    const parsed = JSON.parse(text);
    return JSON.stringify(redactSensitiveObject(parsed));
  } catch {
    if (/^[^=\s{}[\]]+=[^&\r\n]*(?:&[^=\s{}[\]]+=[^&\r\n]*)*$/.test(text.trim())) {
      return redactFormUrlEncoded(text);
    }
    return redactPlainSensitiveText(text);
  }
}

function redactHarFileOnDisk(harPath: string): void {
  if (!fs.existsSync(harPath)) return;
  try {
    const har = JSON.parse(fs.readFileSync(harPath, 'utf8')) as {
      log?: {
        entries?: Array<{
          request?: {
            url?: string;
            headers?: Array<{ name: string; value: string }>;
            cookies?: Array<{ name: string; value: string }>;
            queryString?: Array<{ name: string; value: string }>;
            postData?: { mimeType?: string; text?: string; params?: Array<{ name: string; value: string }> };
          };
          response?: {
            headers?: Array<{ name: string; value: string }>;
            cookies?: Array<{ name: string; value: string }>;
            content?: { text?: string; mimeType?: string };
          };
        }>;
      };
    };
    if (!har || !har.log || !Array.isArray(har.log.entries)) {
      throw new Error('HAR structure missing log.entries array');
    }
    for (const entry of har.log.entries) {
      if (entry.request) {
        if (entry.request.url) entry.request.url = redactUrlQuery(entry.request.url);
        if (Array.isArray(entry.request.headers)) {
          entry.request.headers = entry.request.headers.map((h) => ({
            name: h.name,
            value: isSensitiveKey(h.name) ? '[REDACTED]' : redactSensitiveText(h.value)
          }));
        }
        if (Array.isArray(entry.request.cookies)) {
          entry.request.cookies = entry.request.cookies.map((c) => ({ name: c.name, value: '[REDACTED]' }));
        }
        if (Array.isArray(entry.request.queryString)) {
          entry.request.queryString = entry.request.queryString.map((q) => ({
            name: q.name,
            value: isSensitiveKey(q.name) ? '[REDACTED]' : redactSensitiveText(q.value)
          }));
        }
        if (entry.request.postData) {
          if (typeof entry.request.postData.text === 'string') {
            const effectiveMime = resolveEffectiveMimeType(entry.request.postData.mimeType, entry.request.headers);
            entry.request.postData.text = redactBodyText(entry.request.postData.text, effectiveMime, { strict: true });
          }
          if (Array.isArray(entry.request.postData.params)) {
            entry.request.postData.params = entry.request.postData.params.map((p) => ({
              name: p.name,
              value: isSensitiveKey(p.name) ? '[REDACTED]' : redactSensitiveText(p.value)
            }));
          }
        }
      }
      if (entry.response) {
        if (Array.isArray(entry.response.headers)) {
          entry.response.headers = entry.response.headers.map((h) => ({
            name: h.name,
            value: isSensitiveKey(h.name) ? '[REDACTED]' : redactSensitiveText(h.value)
          }));
        }
        if (Array.isArray(entry.response.cookies)) {
          entry.response.cookies = entry.response.cookies.map((c) => ({ name: c.name, value: '[REDACTED]' }));
        }
        if (entry.response.content && typeof entry.response.content.text === 'string') {
          const effectiveMime = resolveEffectiveMimeType(entry.response.content.mimeType, entry.response.headers);
          entry.response.content.text = redactBodyText(entry.response.content.text, effectiveMime, { strict: true });
        }
      }
    }
    fs.writeFileSync(harPath, JSON.stringify(har, null, 2) + '\n', 'utf8');
  } catch (err) {
    // Fail closed: remove unredacted/corrupt HAR from disk and abort recording
    try {
      fs.rmSync(harPath, { force: true });
    } catch {}
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`PARITY_HAR_REDACTION_FAILED: HAR 脱敏失败，已删除原始文件 (${msg})`);
  }
}

function createApiMatcher(authProfile: AuthProfile): ApiMatcher {
  const apiMatches = (process.env.PARITY_API_MATCH || '/api/')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const extraPaths = [
    ...(Array.isArray(authProfile.devProxyPrefixes) ? authProfile.devProxyPrefixes : []),
    ...(Array.isArray(authProfile.authEndpoints) ? authProfile.authEndpoints : [])
  ].filter((p) => typeof p === 'string' && p.startsWith('/') && p.length > 1);

  let apiRegex: RegExp | null = null;
  if (process.env.PARITY_API_REGEX) {
    const base = process.env.PARITY_API_REGEX;
    const extras = extraPaths.filter((p) => {
      try {
        return !new RegExp(base, 'i').test(`${p}/test`);
      } catch {
        return false;
      }
    });
    const combined = extras.length > 0 ? `(?:${base}|${extras.map(escapeRegExp).join('|')})` : base;
    apiRegex = new RegExp(combined, 'i');
  }

  let harFilter: string | RegExp = '**/api/**';
  if (process.env.PARITY_API_GLOB) {
    harFilter = process.env.PARITY_API_GLOB;
  } else if (apiRegex) {
    harFilter = new RegExp(`^https?:\\/\\/[^/]+(?:${apiRegex.source})`, 'i');
  } else {
    const tokens = [...new Set([...apiMatches, ...extraPaths])];
    if (tokens.length > 0) {
      harFilter = new RegExp(`(?:${tokens.map(escapeRegExp).join('|')})`, 'i');
    }
  }

  const matches = (url: string): boolean => {
    let pathname = url;
    try {
      pathname = new URL(url).pathname;
    } catch {}
    if (STATIC_ASSET_RE.test(pathname)) return false;
    if (apiRegex) return apiRegex.test(pathname);
    return [...apiMatches, ...extraPaths].some((prefix) => url.includes(prefix));
  };

  const keyFor = (method: string, pathWithQuery: string, body: unknown): string => {
    const upper = method.toUpperCase();
    const isGraphql = /\/graphql(?:[/?]|$)/i.test(pathWithQuery);
    if (WRITE_METHODS.has(upper) || isGraphql) {
      const normalizedBody = JSON.stringify(normalizeDynamicValue(body ?? null));
      return `${upper} ${pathWithQuery} #${sha256Hex(normalizedBody).slice(0, 12)}`;
    }
    return `${upper} ${pathWithQuery}`;
  };

  return { harFilter, matches, keyFor };
}

function loadAuthProfile(): AuthProfile {
  if (!fs.existsSync(AUTH_PROFILE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(AUTH_PROFILE_PATH, 'utf8')) as AuthProfile;
  } catch {
    return {};
  }
}

function resolveAuthFiles(mode: string): { authStatePath: string; authSessionPath: string } {
  const sideFile = mode === 'record' ? 'auth-old.json' : 'auth-new.json';
  const sideSessionFile = mode === 'record' ? 'auth-session-old.json' : 'auth-session-new.json';
  const sideAuthPath = path.join(DATA_DIR, sideFile);
  const sharedAuthPath = path.join(DATA_DIR, 'auth.json');
  const sideSessionPath = path.join(DATA_DIR, sideSessionFile);
  const sharedSessionPath = path.join(DATA_DIR, 'auth-session.json');

  const authStatePath =
    process.env.PARITY_AUTH_STATE || (fs.existsSync(sideAuthPath) ? sideAuthPath : sharedAuthPath);
  const authSessionPath =
    process.env.PARITY_AUTH_SESSION || (fs.existsSync(sideSessionPath) ? sideSessionPath : sharedSessionPath);
  return { authStatePath, authSessionPath };
}

function loadAuthSession(sessionPath: string): AuthSessionData | null {
  if (!fs.existsSync(sessionPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(sessionPath, 'utf8')) as AuthSessionData;
  } catch {
    return null;
  }
}

// 跨端口复用认证态：把来源 origin 的 localStorage 同步映射到目标 origin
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
  const candidates = [...new Set([...authRoutes, '/login', '/signin', '/oauth/authorize', '/sso'])];
  return candidates.some((r) => {
    const nr = r.toLowerCase();
    return nr && (lower === nr || lower.startsWith(`${nr}/`) || lower.startsWith(`${nr}?`));
  });
}

function getSemanticHeaderAllowlist(authProfile: AuthProfile): string[] {
  const fromEnv = (process.env.PARITY_SEMANTIC_HEADERS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const fromProfile = Array.isArray(authProfile.headerAllowlist)
    ? authProfile.headerAllowlist.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : [];
  return [...new Set([...fromEnv, ...fromProfile])].sort();
}

function sanitizeStorageSnapshot(
  rawStorage: { localStorage: Record<string, string | null>; sessionStorage: Record<string, string | null> },
  authProfile: AuthProfile
): { localStorage: Record<string, string | null>; sessionStorage: Record<string, string | null> } {
  const fromEnv = (process.env.PARITY_STORAGE_ALLOWLIST || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const fromProfile = Array.isArray(authProfile.storageAllowlist) ? authProfile.storageAllowlist : [];
  const allowlist = new Set([...fromEnv, ...fromProfile]);

  const sanitizeMap = (entries: Record<string, string | null>) => {
    const out: Record<string, string | null> = {};
    for (const k of Object.keys(entries).sort()) {
      const v = entries[k];
      if (v === null) {
        out[k] = null;
      } else if (isSensitiveKey(k)) {
        out[k] = `sha256:${sha256Hex(v).slice(0, 16)}`;
      } else if (allowlist.size > 0 && !allowlist.has(k)) {
        out[k] = `sha256:${sha256Hex(v).slice(0, 16)}`;
      } else {
        out[k] = normalizeDynamicString(redactSensitiveText(v));
      }
    }
    return out;
  };

  return {
    localStorage: sanitizeMap(rawStorage.localStorage || {}),
    sessionStorage: sanitizeMap(rawStorage.sessionStorage || {})
  };
}

// 固定时间、随机数与 UUID，消除渲染与请求中的动态噪声
async function freezeDeterminism(page: Page) {
  await page.addInitScript(() => {
    const FIXED_MS = new Date('2026-06-15T08:00:00.000Z').valueOf();
    const OriginalDate = Date;
    function FrozenDate(this: Date, ...args: unknown[]) {
      if (!(this instanceof FrozenDate)) {
        return new OriginalDate(FIXED_MS).toString();
      }
      if (args.length === 0) return new OriginalDate(FIXED_MS);
      return new (OriginalDate as unknown as new (...a: unknown[]) => Date)(...args);
    }
    FrozenDate.prototype = OriginalDate.prototype;
    FrozenDate.now = () => FIXED_MS;
    FrozenDate.parse = OriginalDate.parse;
    FrozenDate.UTC = OriginalDate.UTC;
    (globalThis as unknown as { Date: unknown }).Date = FrozenDate;

    let seed = 42;
    Math.random = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    let uuidCounter = 0;
    const deterministicUuid = () => {
      uuidCounter += 1;
      const tail = uuidCounter.toString(16).padStart(12, '0');
      return `00000000-0000-4000-8000-${tail}`;
    };
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      try {
        Object.defineProperty(globalThis.crypto, 'randomUUID', {
          configurable: true,
          value: deterministicUuid
        });
      } catch {
        (globalThis.crypto as { randomUUID: () => string }).randomUUID = deterministicUuid;
      }
    }
  });
}

// 采集页面语义快照：Playwright >= 1.49 使用 ariaSnapshot；低版本递归穿透开放 shadowRoot 采集 DOM 语义
async function captureSemanticSnapshot(page: Page, rootSelector: string) {
  const rootLocator = page.locator(rootSelector);
  if (typeof (rootLocator as { ariaSnapshot?: () => Promise<string> }).ariaSnapshot === 'function') {
    const aria = await (rootLocator as { ariaSnapshot: () => Promise<string> }).ariaSnapshot();
    return normalizeDynamicString(aria);
  }
  const fallback = await rootLocator.evaluate((el) => {
    const controls: Array<{ tag: string; text?: string; disabled: boolean; value?: string }> = [];
    const textParts: string[] = [];

    const walk = (node: ParentNode) => {
      const children = Array.from(node.childNodes || []);
      for (const child of children) {
        if (child.nodeType === 3) {
          const t = (child.textContent || '').trim();
          if (t) textParts.push(t);
          continue;
        }
        if (child.nodeType !== 1) continue;
        const elem = child as Element;
        const tag = elem.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'noscript') continue;
        const role = elem.getAttribute('role');
        if (['button', 'a', 'input', 'select', 'textarea'].includes(tag) || role) {
          controls.push({
            tag: elem.tagName,
            text: (elem as HTMLElement).innerText?.trim().slice(0, 60),
            disabled: (elem as HTMLButtonElement).disabled ?? false,
            value: (elem as HTMLInputElement).value ?? undefined
          });
        }
        if ((elem as HTMLElement & { shadowRoot?: ShadowRoot | null }).shadowRoot) {
          walk((elem as HTMLElement & { shadowRoot: ShadowRoot }).shadowRoot);
        }
        walk(elem);
      }
    };

    if ((el as HTMLElement & { shadowRoot?: ShadowRoot | null }).shadowRoot) {
      walk((el as HTMLElement & { shadowRoot: ShadowRoot }).shadowRoot);
    }
    walk(el);
    return {
      visibleText: textParts.join(' ').replace(/\s+/g, ' ').trim(),
      controls
    };
  });
  return normalizeDynamicValue(fallback);
}

async function checkAuthExpiry(
  page: Page,
  routePath: string,
  authProfile: AuthProfile,
  authExpiredError: Error | null
): Promise<void> {
  if (authExpiredError) throw authExpiredError;
  const authRoutes = [...(authProfile.authRoutes || []), ...(authProfile.customAuthRoutes || [])];
  const loginHosts = [...new Set([...DEFAULT_LOGIN_HOSTS, ...(authProfile.loginHosts || [])])];
  if (isLoginLikeRoute(routePath, authRoutes)) return;

  let landedUrl: URL | null = null;
  try {
    landedUrl = new URL(page.url());
  } catch {}
  const hostHit = landedUrl
    ? loginHosts.some((h) => landedUrl!.hostname.toLowerCase().includes(h.toLowerCase()))
    : false;
  const pathHit = landedUrl ? isLoginLikeRoute(landedUrl.pathname, authRoutes) : false;
  if (hostHit || pathHit) {
    throw new Error(`PARITY_AUTH_EXPIRED: 页面跳转到登录/SSO 页 (${page.url()})，请重新登录更新认证态`);
  }
  const passwordInputs = await page.locator('input[type="password"]').count();
  if (passwordInputs > 0) {
    throw new Error(`PARITY_AUTH_EXPIRED: 非登录路由 (${page.url()}) 出现密码输入框，请重新登录更新认证态`);
  }
}

function updateGoldenManifest(caseName: string, recordedAt: string): void {
  const manifestPath = path.resolve(DATA_DIR, 'golden/manifest.json');
  let manifest: {
    schemaVersion: number;
    legacyHead: string | null;
    updatedAt: string;
    cases: Record<string, { recordedAt: string; legacyHead: string | null }>;
  } = {
    schemaVersion: 2,
    legacyHead: LEGACY_HEAD,
    updatedAt: recordedAt,
    cases: {}
  };
  if (fs.existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (existing && existing.schemaVersion === 2 && typeof existing.cases === 'object') {
        manifest = {
          schemaVersion: 2,
          legacyHead: LEGACY_HEAD || existing.legacyHead || null,
          updatedAt: recordedAt,
          cases: { ...existing.cases }
        };
      }
    } catch {}
  }
  manifest.cases[caseName] = { recordedAt, legacyHead: LEGACY_HEAD };
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

async function runWithCapture(
  caseName: string,
  routePath: string,
  rootSelector: string,
  interact: (page: Page) => Promise<void>
) {
  const harPath = path.resolve(DATA_DIR, `har/${caseName}.har`);
  const goldenPath = path.resolve(DATA_DIR, `golden/${caseName}.json`);
  const manifestPath = path.resolve(DATA_DIR, 'golden/manifest.json');
  fs.mkdirSync(path.dirname(harPath), { recursive: true });
  fs.mkdirSync(path.dirname(goldenPath), { recursive: true });

  const baseUrl = MODE === 'record' ? OLD_BASE : NEW_BASE;
  const targetOrigin = new URL(baseUrl).origin;
  const authProfile = loadAuthProfile();
  const { authStatePath, authSessionPath } = resolveAuthFiles(MODE);
  const authSession = loadAuthSession(authSessionPath);
  const matcher = createApiMatcher(authProfile);
  const semanticHeaders = getSemanticHeaderAllowlist(authProfile);
  const effectiveAllowRealWrites = ALLOW_REAL_WRITES || Boolean(authProfile.allowRealWrites);

  const launchOptions: { channel?: string; executablePath?: string; headless: boolean } = {
    headless: HEADLESS
  };
  if (BROWSER_PATH && fs.existsSync(BROWSER_PATH)) {
    launchOptions.executablePath = BROWSER_PATH;
  } else {
    launchOptions.channel = CHANNEL;
  }

  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let harRedacted = false;
  let writeBlockedError: Error | null = null;
  let authExpiredError: Error | null = null;
  const outboundApis: CapturedCall[] = [];
  let ariaTree: unknown = null;
  let storage: { localStorage: Record<string, string | null>; sessionStorage: Record<string, string | null> } = {
    localStorage: {},
    sessionStorage: {}
  };

  try {
    browser = await chromium.launch(launchOptions);
    const contextOptions: BrowserContextOptions =
      MODE === 'record' ? { recordHar: { path: harPath, urlFilter: matcher.harFilter } } : {};
    const remappedStorageState = loadRemappedStorageState(authStatePath, baseUrl);
    if (remappedStorageState) {
      contextOptions.storageState = remappedStorageState;
    }

    context = await browser.newContext(contextOptions);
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

    if (MODE === 'record' && !effectiveAllowRealWrites) {
      await page.route(matcher.harFilter, async (route, request) => {
        const method = request.method().toUpperCase();
        if (WRITE_METHODS.has(method) && matcher.matches(request.url())) {
          writeBlockedError = new Error(
            `PARITY_WRITE_BLOCKED_IN_RECORD: 录制模式已拦截非幂等写请求 ${method} ${redactUrlQuery(request.url())}（如确需真实写入，请设置 PARITY_ALLOW_REAL_WRITES=1 或 --allow-real-writes）`
          );
          await route.abort('blockedbyclient');
          return;
        }
        await route.fallback();
      });
    }

    if (MODE === 'verify') {
      // 新分支回放老分支录下的同一份接口响应；若新分支多发了老分支没有的接口，直接 abort 报错！
      await page.routeFromHAR(harPath, { url: matcher.harFilter, update: false, notFound: 'abort' });
    }

    page.on('request', (req) => {
      if (!matcher.matches(req.url())) return;
      const u = new URL(req.url());
      for (const k of [...u.searchParams.keys()]) {
        if (isSensitiveKey(k)) u.searchParams.set(k, '[REDACTED]');
      }
      u.searchParams.sort();
      const pathWithQuery = normalizeDynamicString(`${u.pathname}${u.search}`);
      let body: unknown = req.postData();
      try {
        if (typeof body === 'string') body = JSON.parse(body);
      } catch {}
      const cleanBody = normalizeDynamicValue(redactSensitiveObject(body));
      const captured: CapturedCall = {
        key: matcher.keyFor(req.method(), pathWithQuery, cleanBody),
        method: req.method().toUpperCase(),
        pathWithQuery,
        body: cleanBody
      };
      if (semanticHeaders.length > 0) {
        const reqHeaders = req.headers();
        const picked: Record<string, string> = {};
        for (const h of semanticHeaders) {
          if (reqHeaders[h] !== undefined) {
            picked[h] = isSensitiveKey(h) ? '[REDACTED]' : redactSensitiveText(reqHeaders[h]);
          }
        }
        if (Object.keys(picked).length > 0) captured.headers = picked;
      }
      outboundApis.push(captured);
    });

    page.on('response', (res) => {
      if (!authExpiredError && matcher.matches(res.url())) {
        const status = res.status();
        if (status === 401 || status === 403) {
          authExpiredError = new Error(
            `PARITY_AUTH_EXPIRED: 接口返回 ${status} (${redactUrlQuery(res.url())})，请重新登录更新认证态`
          );
        }
      }
    });

    // 使用 domcontentloaded + 显式可见等待 + 有界收敛，避免 SSE/长轮询导致永不空闲
    await page.goto(`${baseUrl}${routePath}`, { waitUntil: 'domcontentloaded' });
    if (writeBlockedError) throw writeBlockedError;
    await checkAuthExpiry(page, routePath, authProfile, authExpiredError);

    if (authProfile.readySelector) {
      await page.locator(authProfile.readySelector).first().waitFor({ state: 'visible', timeout: 10000 });
    } else {
      await page.locator(rootSelector).first().waitFor({ state: 'visible', timeout: 10000 });
    }
    await checkAuthExpiry(page, routePath, authProfile, authExpiredError);

    await interact(page);
    if (writeBlockedError) throw writeBlockedError;
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(300);
    await checkAuthExpiry(page, routePath, authProfile, authExpiredError);

    if (VISUAL_CHECK) {
      await expect(page).toHaveScreenshot(`${caseName}.png`, { fullPage: true });
    }

    ariaTree = await captureSemanticSnapshot(page, rootSelector);
    const rawStorage = await page.evaluate(() => {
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
    storage = sanitizeStorageSnapshot(rawStorage, authProfile);

    if (writeBlockedError) throw writeBlockedError;
    if (authExpiredError) throw authExpiredError;

    // 录制模式下先关闭 context 刷新 HAR，再就地脱敏敏感字段
    await context.close();
    context = null;
    if (MODE === 'record') {
      redactHarFileOnDisk(harPath);
      harRedacted = true;
    }
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    if (MODE === 'record' && !harRedacted && fs.existsSync(harPath)) {
      redactHarFileOnDisk(harPath);
      harRedacted = true;
    }
  }

  const recordedAt = new Date().toISOString();
  const snapshot = {
    schemaVersion: 2,
    legacyHead: LEGACY_HEAD,
    recordedAt,
    outboundApis,
    ariaTree,
    storage
  };
  if (MODE === 'record') {
    fs.writeFileSync(goldenPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
    updateGoldenManifest(caseName, recordedAt);
  } else {
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        schemaVersion?: number;
        legacyHead?: string | null;
        cases?: Record<string, { legacyHead?: string | null }>;
      };
      expect(manifest.schemaVersion, 'golden manifest schemaVersion 必须为 2').toBe(2);
      if (LEGACY_HEAD && !ALLOW_STALE_GOLDEN) {
        expect(manifest.legacyHead, 'golden manifest legacyHead 与当前老分支不一致，请重录或传 PARITY_ALLOW_STALE_GOLDEN=1').toBe(
          LEGACY_HEAD
        );
        const caseMeta = manifest.cases ? manifest.cases[caseName] : undefined;
        expect(caseMeta?.legacyHead, `用例 ${caseName} legacyHead 与当前老分支不一致`).toBe(LEGACY_HEAD);
      }
    }
    const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8')) as {
      schemaVersion?: number;
      legacyHead?: string | null;
      outboundApis: CapturedCall[];
      ariaTree: unknown;
      storage: unknown;
    };
    expect(golden.schemaVersion, 'golden 快照 schemaVersion 必须为 2，请重录 --mode record').toBe(2);
    if (LEGACY_HEAD && !ALLOW_STALE_GOLDEN) {
      expect(golden.legacyHead, 'golden 快照 legacyHead 与当前老分支不一致，请重录或传 PARITY_ALLOW_STALE_GOLDEN=1').toBe(
        LEGACY_HEAD
      );
    }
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
