import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import zlib from 'node:zlib';
import iconv from 'iconv-lite';
import { assertPublicHttpUrl } from '../security/net-guard';

export interface FetchResponse {
  status: number;
  finalUrl: string;
  body: string;
  headers: Record<string, string>;
  latencyMs: number;
  notModified?: boolean;
}

export interface BinaryFetchResponse {
  status: number;
  finalUrl: string;
  buffer: Buffer;
  headers: Record<string, string>;
  latencyMs: number;
}

export interface FetchOptions {
  timeoutMs?: number;
  bypassProxy?: boolean;
  encoding?: 'utf-8' | 'gbk' | 'auto';
  etag?: string;
  lastModified?: string;
  maxRedirects?: number;
  extraHeaders?: Record<string, string>;
  /** 仅允许经实测确认的老旧政府/高校站点启用 legacy TLS 或 http 降级（B03：禁止全局盲降级） */
  allowLegacyTls?: boolean;
  allowHttpFallback?: boolean;
}

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 15 * 1024 * 1024;
const HOST_ROUTE_TTL_MS = 15 * 60 * 1000;

// 单主机礼貌限速表：同一政府站点两次请求至少间隔 320ms
const hostLastHit = new Map<string, number>();

async function politeDelay(urlStr: string): Promise<void> {
  try {
    const host = new URL(urlStr).hostname;
    const now = Date.now();
    if (hostLastHit.size > 500) {
      for (const [k, ts] of hostLastHit) {
        if (now - ts > 60_000) hostLastHit.delete(k);
      }
      if (hostLastHit.size > 500) {
        let drop = hostLastHit.size - 250;
        for (const k of hostLastHit.keys()) {
          hostLastHit.delete(k);
          if (--drop <= 0) break;
        }
      }
    }
    const prev = hostLastHit.get(host) || 0;
    const wait = Math.max(0, 320 - (now - prev));
    hostLastHit.set(host, now + wait);
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
  } catch {
    // ignore malformed
  }
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

// 隔离网络池：默认严格校验证书；legacyHttpsAgent 仅对白名单老旧高校/政府站按需使用（B03）
const directHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 40 });
const strictHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 40,
  rejectUnauthorized: true,
});
function createCompatibleLegacyHttpsAgent(): https.Agent {
  const baseOpts: https.AgentOptions = {
    keepAlive: true,
    maxSockets: 24,
    rejectUnauthorized: false,
    minVersion: 'TLSv1',
    secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
  };
  // Electron 内置 BoringSSL 不支持 OpenSSL 的 @SECLEVEL=0 指令（会报 SSL_routines:INVALID_COMMAND），启动时自检兼容后再挂接
  try {
    tls.createSecureContext({ ...baseOpts, ciphers: 'DEFAULT:@SECLEVEL=0' });
    return new https.Agent({ ...baseOpts, ciphers: 'DEFAULT:@SECLEVEL=0' });
  } catch {
    return new https.Agent(baseOpts);
  }
}

const legacyHttpsAgent = createCompatibleLegacyHttpsAgent();

// 按域名带 TTL 的通道自学习（取代旧版全局永久锁死 autoPreferElectronNet）
interface HostRouteHint {
  preferElectron: boolean;
  useHttpDowngrade?: boolean;
  useLegacyTls?: boolean;
  expiresAt: number;
}
const hostRouteHints = new Map<string, HostRouteHint>();

function getHostHint(urlStr: string): HostRouteHint | null {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    const hit = hostRouteHints.get(host);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      hostRouteHints.delete(host);
      return null;
    }
    return hit;
  } catch {
    return null;
  }
}

function setHostHint(urlStr: string, patch: Partial<Omit<HostRouteHint, 'expiresAt'>>): void {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    const prev = getHostHint(urlStr) || { preferElectron: false, expiresAt: 0 };
    hostRouteHints.set(host, {
      ...prev,
      ...patch,
      expiresAt: Date.now() + HOST_ROUTE_TTL_MS,
    });
  } catch {
    // ignore
  }
}

export function clearHostRouteHints(): void {
  hostRouteHints.clear();
}

export function decodeBodyBuffer(
  buf: Buffer,
  contentType: string,
  encodingHint: 'utf-8' | 'gbk' | 'auto' = 'auto'
): string {
  if (encodingHint === 'gbk') {
    return iconv.decode(buf, 'gb18030');
  }
  const ctLower = (contentType || '').toLowerCase();
  if (ctLower.includes('gbk') || ctLower.includes('gb2312') || ctLower.includes('gb18030')) {
    return iconv.decode(buf, 'gb18030');
  }
  const explicitUtf8Header = /charset\s*=\s*["']?\s*utf-?8/i.test(ctLower);
  // 扩大头+中段抽检（解决大内联 <style> 挤掉 <meta charset=gbk> 的乱码问题 P1-2）；若响应头明确声明 utf-8 则不因表单 accept-charset=gbk 误判
  const headSample = buf.subarray(0, Math.min(buf.length, 16384)).toString('utf-8');
  if (
    encodingHint === 'auto' &&
    !explicitUtf8Header &&
    /charset\s*=\s*["']?\s*(?:gbk|gb2312|gb18030)/i.test(headSample)
  ) {
    return iconv.decode(buf, 'gb18030');
  }
  const text = buf.toString('utf-8');
  if (encodingHint === 'auto') {
    const sample =
      text.length > 16000
        ? text.slice(0, 6000) + text.slice(Math.floor(text.length / 2), Math.floor(text.length / 2) + 6000)
        : text;
    const badCount = (sample.match(/\uFFFD/g) || []).length;
    if (badCount >= 5) {
      return iconv.decode(buf, 'gb18030');
    }
  }
  return text;
}

function decompressBuffer(buf: Buffer, contentEncoding: string): Buffer {
  const enc = (contentEncoding || '').toLowerCase();
  try {
    if (enc.includes('gzip')) {
      return zlib.gunzipSync(buf, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    }
    if (enc.includes('deflate')) {
      return zlib.inflateSync(buf, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    }
    if (enc.includes('br')) {
      return zlib.brotliDecompressSync(buf, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    }
  } catch (err) {
    // 解压炸弹超限必须显式抛错，绝不吞掉错误返回原始压缩字节
    if ((err as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new Error(`解压后体积超过安全上限 (${MAX_DECOMPRESSED_BYTES}B)`);
    }
    return buf;
  }
  return buf;
}

function mergeCookies(prevCookie: string, setCookies?: string | string[]): string {
  if (!setCookies) return prevCookie;
  const list = Array.isArray(setCookies) ? setCookies : [setCookies];
  const map = new Map<string, string>();
  for (const seg of prevCookie.split(';')) {
    const idx = seg.indexOf('=');
    if (idx > 0) map.set(seg.slice(0, idx).trim(), seg.slice(idx + 1).trim());
  }
  for (const raw of list) {
    const first = raw.split(';')[0] || '';
    const idx = first.indexOf('=');
    if (idx > 0) map.set(first.slice(0, idx).trim(), first.slice(idx + 1).trim());
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/**
 * 直连 Node HTTP/HTTPS 请求（内置公网 SSRF 防护、Cookie 重定向透传、gzip 防截断与防炸弹）
 */
export function fetchDirectRaw(
  targetUrl: string,
  opts: FetchOptions = {},
  redirectDepth = 0,
  cookieHeader = ''
): Promise<FetchResponse> {
  const timeoutMs = opts.timeoutMs ?? 10000;
  const maxRedirects = opts.maxRedirects ?? 5;
  const t0 = Date.now();

  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = assertPublicHttpUrl(targetUrl, false);
    } catch (e) {
      reject(e);
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Accept-Encoding': 'gzip, deflate, br',
      Connection: 'keep-alive',
      ...(opts.extraHeaders || {}),
    };
    if (cookieHeader) headers['Cookie'] = cookieHeader;
    if (opts.etag) headers['If-None-Match'] = opts.etag;
    if (opts.lastModified) headers['If-Modified-Since'] = opts.lastModified;

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      fn();
    };

    const req = lib.request(
      parsed,
      {
        method: 'GET',
        agent: isHttps ? (opts.allowLegacyTls ? legacyHttpsAgent : strictHttpsAgent) : directHttpAgent,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        const respHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          respHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join('; ') : v || '';
        }

        const nextCookie = mergeCookies(cookieHeader, res.headers['set-cookie']);

        if (status === 304) {
          res.resume();
          finish(() =>
            resolve({
              status: 304,
              finalUrl: targetUrl,
              body: '',
              headers: respHeaders,
              latencyMs: Date.now() - t0,
              notModified: true,
            })
          );
          return;
        }

        if (status >= 300 && status < 400 && respHeaders.location && redirectDepth < maxRedirects) {
          res.resume();
          let nextUrl: string;
          let nextHost = '';
          try {
            const nu = assertPublicHttpUrl(new URL(respHeaders.location, targetUrl).toString(), false);
            nextUrl = nu.toString();
            nextHost = nu.hostname.toLowerCase();
          } catch (e) {
            finish(() => reject(e));
            return;
          }
          const sameHost = nextHost === parsed.hostname.toLowerCase();
          const forwardCookie = sameHost ? nextCookie : '';
          const nextOpts = sameHost ? opts : { ...opts, allowLegacyTls: false };
          finish(() => {
            fetchDirectRaw(nextUrl, nextOpts, redirectDepth + 1, forwardCookie).then(resolve, reject);
          });
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let truncated = false;

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_HTML_BYTES) {
            // 超限时对压缩流立即销毁避免损坏 gzip，对明文保留已读前段
            truncated = true;
            if ((respHeaders['content-encoding'] || '').trim()) {
              req.destroy(new Error(`压缩响应体超过上限 (${MAX_HTML_BYTES}B)`));
              return;
            }
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            const rawBuf = Buffer.concat(chunks);
            const decompressed = decompressBuffer(rawBuf, respHeaders['content-encoding'] || '');
            const body = decodeBodyBuffer(decompressed, respHeaders['content-type'] || '', opts.encoding || 'auto');
            finish(() =>
              resolve({
                status,
                finalUrl: targetUrl,
                body,
                headers: respHeaders,
                latencyMs: Date.now() - t0,
              })
            );
          } catch (err) {
            finish(() => reject(err));
          }
        });
        res.on('close', () => {
          if (!settled && truncated) {
            const rawBuf = Buffer.concat(chunks);
            const body = decodeBodyBuffer(rawBuf, respHeaders['content-type'] || '', opts.encoding || 'auto');
            finish(() =>
              resolve({
                status,
                finalUrl: targetUrl,
                body,
                headers: respHeaders,
                latencyMs: Date.now() - t0,
              })
            );
          }
        });
        res.on('error', (err) => finish(() => reject(err)));
      }
    );

    const hardTimer = setTimeout(() => {
      req.destroy(new Error(`请求超时 (${timeoutMs}ms)`));
      finish(() => reject(new Error(`请求超时 (${timeoutMs}ms)`)));
    }, timeoutMs + 500);

    req.on('timeout', () => {
      req.destroy(new Error(`请求超时 (${timeoutMs}ms)`));
    });
    req.on('error', (err) => finish(() => reject(err)));
    req.end();
  });
}

// 由 Electron 主进程注册的可选钩子
let electronNetFallback: ((url: string, timeoutMs: number) => Promise<FetchResponse>) | null = null;
let electronSpaRenderer: ((url: string, timeoutMs: number, allowInsecureCert?: boolean) => Promise<FetchResponse>) | null = null;
let electronBinaryFallback:
  | ((url: string, timeoutMs: number, maxBytes: number, referer?: string) => Promise<BinaryFetchResponse>)
  | null = null;

export function registerElectronNetworkHooks(hooks: {
  netFallback?: (url: string, timeoutMs: number) => Promise<FetchResponse>;
  spaRenderer?: (url: string, timeoutMs: number, allowInsecureCert?: boolean) => Promise<FetchResponse>;
  binaryFallback?: (
    url: string,
    timeoutMs: number,
    maxBytes: number,
    referer?: string
  ) => Promise<BinaryFetchResponse>;
}): void {
  electronNetFallback = hooks.netFallback || null;
  electronSpaRenderer = hooks.spaRenderer || null;
  electronBinaryFallback = hooks.binaryFallback || null;
}

export function fetchBinaryDirectRaw(
  targetUrl: string,
  opts: {
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    referer?: string;
    allowLegacyTls?: boolean;
  } = {},
  redirectDepth = 0,
  cookieHeader = ''
): Promise<BinaryFetchResponse> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const maxBytes = opts.maxBytes ?? 12 * 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 5;
  const t0 = Date.now();

  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = assertPublicHttpUrl(targetUrl, false);
    } catch (e) {
      reject(e);
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Connection: 'keep-alive',
    };
    if (opts.referer) headers['Referer'] = opts.referer;
    if (cookieHeader) headers['Cookie'] = cookieHeader;

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      fn();
    };

    const req = lib.request(
      parsed,
      {
        method: 'GET',
        agent: isHttps ? (opts.allowLegacyTls ? legacyHttpsAgent : strictHttpsAgent) : directHttpAgent,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        const respHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          respHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join('; ') : v || '';
        }
        const nextCookie = mergeCookies(cookieHeader, res.headers['set-cookie']);

        if (status >= 300 && status < 400 && respHeaders.location && redirectDepth < maxRedirects) {
          res.resume();
          let nextUrl: string;
          let nextHost = '';
          try {
            const nu = assertPublicHttpUrl(new URL(respHeaders.location, targetUrl).toString(), false);
            nextUrl = nu.toString();
            nextHost = nu.hostname.toLowerCase();
          } catch (e) {
            finish(() => reject(e));
            return;
          }
          const sameHost = nextHost === parsed.hostname.toLowerCase();
          const forwardCookie = sameHost ? nextCookie : '';
          const nextOpts = sameHost ? opts : { ...opts, allowLegacyTls: false };
          finish(() => {
            fetchBinaryDirectRaw(nextUrl, nextOpts, redirectDepth + 1, forwardCookie).then(resolve, reject);
          });
          return;
        }

        const declaredLen = Number(respHeaders['content-length'] || 0);
        if (declaredLen > maxBytes) {
          req.destroy(new Error(`附件体积 (${(declaredLen / 1048576).toFixed(1)}MB) 超出自动解析上限`));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy(new Error('附件超出自动解析大小上限'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            const rawBuf = Buffer.concat(chunks);
            const buf = decompressBuffer(rawBuf, respHeaders['content-encoding'] || '');
            finish(() =>
              resolve({
                status,
                finalUrl: targetUrl,
                buffer: buf,
                headers: respHeaders,
                latencyMs: Date.now() - t0,
              })
            );
          } catch (err) {
            finish(() => reject(err));
          }
        });
        res.on('error', (err) => finish(() => reject(err)));
      }
    );

    const hardTimer = setTimeout(() => {
      req.destroy(new Error(`附件下载超时 (${timeoutMs}ms)`));
      finish(() => reject(new Error(`附件下载超时 (${timeoutMs}ms)`)));
    }, timeoutMs + 500);

    req.on('timeout', () => req.destroy(new Error(`附件下载超时 (${timeoutMs}ms)`)));
    req.on('error', (err) => finish(() => reject(err)));
    req.end();
  });
}

/**
 * 下载二进制附件（支持防盗链 Referer 自动切换：原 Referer -> 同源 Origin Referer -> 无 Referer，修复 6 份省市官表 ERR_BLOCKED_BY_CLIENT）
 */
export async function smartFetchBinary(
  url: string,
  opts: {
    timeoutMs?: number;
    maxBytes?: number;
    bypassProxy?: boolean;
    referer?: string;
    allowLegacyTls?: boolean;
    allowHttpFallback?: boolean;
  } = {}
): Promise<BinaryFetchResponse> {
  await politeDelay(url);
  assertPublicHttpUrl(url, false);
  const timeoutMs = opts.timeoutMs ?? 15000;
  const maxBytes = opts.maxBytes ?? 12 * 1024 * 1024;
  const bypass = opts.bypassProxy ?? true;

  let sameOriginReferer = '';
  try {
    sameOriginReferer = `${new URL(url).origin}/`;
  } catch {
    sameOriginReferer = '';
  }

  const refererOrder: Array<string | undefined> = [];
  // 跨站聚合链接优先尝试同源 Referer 与无 Referer，避开政府防盗链与 Chromium ERR_BLOCKED_BY_CLIENT
  if (opts.referer && sameOriginReferer && !opts.referer.startsWith(sameOriginReferer)) {
    refererOrder.push(sameOriginReferer, undefined, opts.referer);
  } else {
    refererOrder.push(opts.referer, sameOriginReferer || undefined, undefined);
  }
  const uniqueReferers = refererOrder.filter((v, idx, arr) => arr.indexOf(v) === idx);

  let lastErr: unknown = null;

  for (const ref of uniqueReferers) {
    // 1. 直连尝试（含白名单 legacy TLS）
    if (bypass || !electronBinaryFallback) {
      try {
        const res = await fetchBinaryDirectRaw(url, {
          timeoutMs,
          maxBytes,
          referer: ref,
          allowLegacyTls: opts.allowLegacyTls,
        });
        if (res.status >= 200 && res.status < 300 && res.buffer.length > 0) {
          return res;
        }
        lastErr = new Error(`HTTP ${res.status}`);
        // 404/410 说明官网文件已失效，直接终止无意义重试；403/401/412 允许继续走到 Electron 回退突破 WAF/防盗链
        if (res.status === 404 || res.status === 410) {
          break;
        }
      } catch (err) {
        lastErr = err;
        // 若允许老站 legacy TLS 兜底，单独试一次
        if (!opts.allowLegacyTls && isTlsHandshakeError(err) && isKnownGovEduOrgHost(url)) {
          try {
            const res = await fetchBinaryDirectRaw(url, {
              timeoutMs,
              maxBytes,
              referer: ref,
              allowLegacyTls: true,
            });
            if (res.status >= 200 && res.status < 300 && res.buffer.length > 0) return res;
          } catch (e2) {
            lastErr = e2;
          }
        }
      }
    }

    // 2. Electron 回退
    if (electronBinaryFallback) {
      try {
        const res = await electronBinaryFallback(url, timeoutMs, maxBytes, ref);
        if (res.status >= 200 && res.status < 300 && res.buffer.length > 0) {
          return res;
        }
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
    }
  }

  // 3. 若配置允许 HTTP 回退且 HTTPS 握手断开
  if (opts.allowHttpFallback && url.startsWith('https://')) {
    const httpUrl = url.replace(/^https:\/\//i, 'http://');
    try {
      const res = await fetchBinaryDirectRaw(httpUrl, { timeoutMs, maxBytes, referer: undefined });
      if (res.status >= 200 && res.status < 300 && res.buffer.length > 0) return res;
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || '附件下载失败'));
}

function isTlsHandshakeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /TLS|SSL|EPROTO|CERT|UNABLE_TO_VERIFY|SELF_SIGNED|HANDSHAKE|socket disconnected before secure/i.test(msg);
}

function isRetryableNetError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /ECONNRESET|ETIMEDOUT|socket hang up|EAI_AGAIN/i.test(msg);
}

function isKnownGovEduOrgHost(urlStr: string): boolean {
  try {
    const h = new URL(urlStr).hostname.toLowerCase();
    return h.endsWith('.gov.cn') || h.endsWith('.edu.cn') || h.endsWith('.org.cn');
  } catch {
    return false;
  }
}

/**
 * 智能拉取网页（按 host 隔离学习 + 严格默认 TLS + 仅白名单/gov.cn/edu.cn 老站允许 legacy TLS 与 HTTP 降级 + 502/503 指数退避重试）
 */
export async function smartFetch(url: string, opts: FetchOptions = {}): Promise<FetchResponse> {
  await politeDelay(url);
  assertPublicHttpUrl(url, false);

  const timeoutMs = opts.timeoutMs ?? 10000;
  const bypass = opts.bypassProxy ?? true;
  const hint = getHostHint(url);
  const effectiveLegacyTls = Boolean(opts.allowLegacyTls || hint?.useLegacyTls);
  const allowHttpDowngrade = Boolean(opts.allowHttpFallback || hint?.useHttpDowngrade);

  const tryDirectWithRetry = async (targetUrl: string, legacyTls: boolean): Promise<FetchResponse> => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fetchDirectRaw(targetUrl, {
          ...opts,
          timeoutMs,
          allowLegacyTls: legacyTls,
        });
        if ((res.status === 502 || res.status === 503 || res.status === 429) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
        return res;
      } catch (err) {
        lastErr = err;
        if (attempt === 0 && isRetryableNetError(err)) {
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  };

  // 如果之前学习到该 host 需 HTTP 降级且允许降级，直接使用 http
  if (allowHttpDowngrade && hint?.useHttpDowngrade && url.startsWith('https://')) {
    const httpUrl = url.replace(/^https:\/\//i, 'http://');
    try {
      const res = await tryDirectWithRetry(httpUrl, false);
      if (res.status >= 200 && res.status < 400 && res.body.length > 0) return res;
    } catch {
      // fall through
    }
  }

  // 若 host 学习为需 Electron 代理通道，先走 Electron
  if (hint?.preferElectron && electronNetFallback) {
    try {
      const res = await electronNetFallback(url, timeoutMs);
      if (res.status >= 200 && res.status < 400 && res.body.length > 0) return res;
    } catch {
      // fall back to direct
    }
  }

  let directErr: unknown = null;
  if (bypass || !electronNetFallback) {
    try {
      const res = await tryDirectWithRetry(url, effectiveLegacyTls);
      if (res.status >= 200 && res.status < 400 && res.body.length > 0) {
        return res;
      }
      // 412/403/502 时若有 Electron 回退尝试一次
      if (electronNetFallback && (res.status === 502 || res.status === 503 || res.status === 403)) {
        try {
          const fb = await electronNetFallback(url, timeoutMs);
          if (fb.status >= 200 && fb.status < 400 && fb.body.length > 0) {
            setHostHint(url, { preferElectron: true });
            return fb;
          }
        } catch {
          // ignore
        }
      }
      return res;
    } catch (err) {
      directErr = err;

      // 针对白名单源或山东老旧 .gov.cn/.edu.cn TLS 握手错误：尝试 legacy HTTPS agent（不降级全局默认！）
      if (
        url.startsWith('https://') &&
        isTlsHandshakeError(err) &&
        !effectiveLegacyTls &&
        (opts.allowLegacyTls || isKnownGovEduOrgHost(url))
      ) {
        try {
          const legRes = await tryDirectWithRetry(url, true);
          if (legRes.status >= 200 && legRes.status < 400 && legRes.body.length > 0) {
            setHostHint(url, { useLegacyTls: true });
            return legRes;
          }
        } catch (legErr) {
          directErr = legErr;
        }
      }

      // 仅对显式允许 http 回退的白名单源（如已实测仅支持 HTTP 的高校/医院官网）在 TLS 失败后回退 http://
      if (url.startsWith('https://') && isTlsHandshakeError(directErr) && allowHttpDowngrade) {
        try {
          const httpRes = await tryDirectWithRetry(url.replace(/^https:\/\//i, 'http://'), false);
          if (httpRes.status >= 200 && httpRes.status < 400 && httpRes.body.length > 0) {
            setHostHint(url, { useHttpDowngrade: true });
            return httpRes;
          }
        } catch {
          // ignore
        }
      }
    }
  }

  // Electron 回退
  if (electronNetFallback) {
    try {
      const res = await electronNetFallback(url, timeoutMs);
      if (res.status >= 200 && res.status < 400 && res.body.length > 0) {
        setHostHint(url, { preferElectron: true });
        return res;
      }
      // http -> https 升级重试
      if (url.startsWith('http://')) {
        const httpsUrl = url.replace(/^http:\/\//i, 'https://');
        try {
          const upRes = await tryDirectWithRetry(httpsUrl, effectiveLegacyTls);
          if (upRes.status >= 200 && upRes.status < 400 && upRes.body.length > 0) return upRes;
        } catch {
          // ignore
        }
      }
      return res;
    } catch (eErr) {
      if (url.startsWith('http://')) {
        const httpsUrl = url.replace(/^http:\/\//i, 'https://');
        try {
          const upRes = await tryDirectWithRetry(httpsUrl, effectiveLegacyTls);
          if (upRes.status >= 200 && upRes.status < 400 && upRes.body.length > 0) return upRes;
        } catch {
          // ignore
        }
      }
      throw directErr || eErr;
    }
  }

  if (url.startsWith('http://')) {
    const httpsUrl = url.replace(/^http:\/\//i, 'https://');
    try {
      const upRes = await tryDirectWithRetry(httpsUrl, effectiveLegacyTls);
      if (upRes.status >= 200 && upRes.status < 400 && upRes.body.length > 0) return upRes;
    } catch {
      // ignore
    }
  }

  throw directErr || new Error(`请求失败: ${url}`);
}

export async function renderSpaPage(
  url: string,
  timeoutMs = 15000,
  allowInsecureCert = false
): Promise<FetchResponse> {
  assertPublicHttpUrl(url, false);
  if (electronSpaRenderer) {
    return electronSpaRenderer(url, timeoutMs, allowInsecureCert);
  }
  return smartFetch(url, { timeoutMs, bypassProxy: true });
}
