import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import iconv from 'iconv-lite';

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
}

// 单主机礼貌限速表：同一政府站点两次请求至少间隔 350ms
const hostLastHit = new Map<string, number>();

async function politeDelay(urlStr: string): Promise<void> {
  try {
    const host = new URL(urlStr).hostname;
    const now = Date.now();
    const prev = hostLastHit.get(host) || 0;
    const wait = Math.max(0, 350 - (now - prev));
    hostLastHit.set(host, now + wait);
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
  } catch {
    // ignore malformed
  }
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// 复用 Keep-Alive 连接池，直连模式不走系统代理
const directHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 40 });
const directHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 40,
  rejectUnauthorized: false, // 兼容部分地市/区县政府旧版或自签国密 HTTPS 证书
});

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
  const utf8Sample = buf.subarray(0, Math.min(buf.length, 4096)).toString('utf-8');
  if (
    encodingHint === 'auto' &&
    /charset\s*=\s*["']?\s*(?:gbk|gb2312|gb18030)/i.test(utf8Sample)
  ) {
    return iconv.decode(buf, 'gb18030');
  }
  const text = buf.toString('utf-8');
  // 容错：若出现大量 UTF-8 替换符 \uFFFD，则回退 GB18030
  if (encodingHint === 'auto') {
    const badCount = (text.slice(0, 4000).match(/\uFFFD/g) || []).length;
    if (badCount >= 6) {
      return iconv.decode(buf, 'gb18030');
    }
  }
  return text;
}

function decompressBuffer(buf: Buffer, contentEncoding: string): Buffer {
  const enc = (contentEncoding || '').toLowerCase();
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buf);
    if (enc.includes('deflate')) return zlib.inflateSync(buf);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buf);
  } catch {
    return buf;
  }
  return buf;
}

/**
 * 直连 Node HTTP/HTTPS 请求（不继承系统 HTTP_PROXY，专门免疫科学上网代理引发的政府站 502/断连）
 */
export function fetchDirectRaw(
  targetUrl: string,
  opts: FetchOptions = {},
  redirectDepth = 0
): Promise<FetchResponse> {
  const timeoutMs = opts.timeoutMs ?? 10000;
  const maxRedirects = opts.maxRedirects ?? 4;
  const t0 = Date.now();

  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch (e) {
      reject(e);
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Accept-Encoding': 'gzip, deflate',
      Connection: 'keep-alive',
      ...(opts.extraHeaders || {}),
    };
    if (opts.etag) headers['If-None-Match'] = opts.etag;
    if (opts.lastModified) headers['If-Modified-Since'] = opts.lastModified;

    const req = lib.request(
      parsed,
      {
        method: 'GET',
        headers,
        agent: isHttps ? directHttpsAgent : directHttpAgent,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        const respHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === 'string') respHeaders[k.toLowerCase()] = v;
          else if (Array.isArray(v)) respHeaders[k.toLowerCase()] = v.join('; ');
        }

        if (status >= 300 && status < 400 && respHeaders.location && redirectDepth < maxRedirects) {
          res.resume();
          const nextUrl = new URL(respHeaders.location, targetUrl).toString();
          fetchDirectRaw(nextUrl, opts, redirectDepth + 1).then(resolve, reject);
          return;
        }

        if (status === 304) {
          res.resume();
          resolve({
            status: 304,
            finalUrl: targetUrl,
            body: '',
            headers: respHeaders,
            latencyMs: Date.now() - t0,
            notModified: true,
          });
          return;
        }

        const chunks: Buffer[] = [];
        let totalLen = 0;
        const MAX_BYTES = 1_500_000;
        res.on('data', (chunk: Buffer) => {
          totalLen += chunk.length;
          if (totalLen <= MAX_BYTES) chunks.push(chunk);
        });
        res.on('end', () => {
          const rawBuf = Buffer.concat(chunks);
          const unz = decompressBuffer(rawBuf, respHeaders['content-encoding'] || '');
          const body = decodeBodyBuffer(unz, respHeaders['content-type'] || '', opts.encoding || 'auto');
          resolve({
            status,
            finalUrl: targetUrl,
            body,
            headers: respHeaders,
            latencyMs: Date.now() - t0,
          });
        });
        res.on('error', reject);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`请求超时 (${timeoutMs}ms)`));
    });
    req.on('error', reject);
    req.end();
  });
}

// 允许由主进程注入 Electron net.request 与隐身渲染器，实现双通道容错与 SPA 动态页渲染
export type ElectronFallbackFetcher = (url: string, timeoutMs: number) => Promise<FetchResponse>;
export type ElectronBinaryFetcher = (
  url: string,
  timeoutMs: number,
  maxBytes: number,
  referer?: string
) => Promise<BinaryFetchResponse>;
export type BrowserRendererFn = (url: string, timeoutMs: number) => Promise<FetchResponse>;

let electronNetFallback: ElectronFallbackFetcher | null = null;
let electronBinaryFallback: ElectronBinaryFetcher | null = null;
let browserRenderer: BrowserRendererFn | null = null;
// 自适应网络学习：若本机环境存在 TUN/代理拦截导致 Node 直连连续被重置，自动优先走 Electron 原生 net.request（提速 5~10 倍）
let consecutiveDirectResets = 0;
let autoPreferElectronNet = false;

export function registerElectronNetworkHooks(
  netFallback: ElectronFallbackFetcher,
  spaRenderer: BrowserRendererFn,
  binaryFallback?: ElectronBinaryFetcher
): void {
  electronNetFallback = netFallback;
  browserRenderer = spaRenderer;
  electronBinaryFallback = binaryFallback || null;
}

/**
 * 直连下载二进制附件（Excel / Word / PDF），带 Referer 与大小上限保护
 */
export function fetchBinaryDirectRaw(
  targetUrl: string,
  timeoutMs = 15000,
  maxBytes = 6_500_000,
  referer?: string,
  redirectDepth = 0
): Promise<BinaryFetchResponse> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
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
    if (referer) headers.Referer = referer;

    const req = lib.request(
      parsed,
      {
        method: 'GET',
        headers,
        agent: isHttps ? directHttpsAgent : directHttpAgent,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        const respHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === 'string') respHeaders[k.toLowerCase()] = v;
          else if (Array.isArray(v)) respHeaders[k.toLowerCase()] = v.join('; ');
        }

        if (status >= 300 && status < 400 && respHeaders.location && redirectDepth < 4) {
          res.resume();
          const nextUrl = new URL(respHeaders.location, targetUrl).toString();
          fetchBinaryDirectRaw(nextUrl, timeoutMs, maxBytes, referer, redirectDepth + 1).then(resolve, reject);
          return;
        }

        const contentLen = Number(respHeaders['content-length'] || 0);
        if (contentLen > maxBytes) {
          res.destroy();
          reject(new Error(`附件体积过大 (${(contentLen / 1048576).toFixed(1)}MB)`));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        let overflow = false;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            overflow = true;
            res.destroy();
            reject(new Error('附件超出 6.5MB 自动解析上限'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (overflow) return;
          const rawBuf = Buffer.concat(chunks);
          const finalBuf = decompressBuffer(rawBuf, respHeaders['content-encoding'] || '');
          resolve({
            status,
            finalUrl: targetUrl,
            buffer: finalBuf,
            headers: respHeaders,
            latencyMs: Date.now() - t0,
          });
        });
        res.on('error', reject);
      }
    );

    req.on('timeout', () => req.destroy(new Error(`附件下载超时 (${timeoutMs}ms)`)));
    req.on('error', reject);
    req.end();
  });
}

export async function smartFetchBinary(
  url: string,
  opts: { timeoutMs?: number; maxBytes?: number; referer?: string; bypassProxy?: boolean } = {}
): Promise<BinaryFetchResponse> {
  await politeDelay(url);
  const timeoutMs = opts.timeoutMs ?? 15000;
  const maxBytes = opts.maxBytes ?? 6_500_000;

  if ((opts.bypassProxy === false || autoPreferElectronNet) && electronBinaryFallback) {
    try {
      const res = await electronBinaryFallback(url, timeoutMs, maxBytes, opts.referer);
      if (res.status >= 200 && res.status < 400 && res.buffer.length > 0) return res;
    } catch {
      // fall through to direct
    }
  }

  try {
    const res = await fetchBinaryDirectRaw(url, timeoutMs, maxBytes, opts.referer);
    if (res.status >= 200 && res.status < 400) return res;
    if ((res.status === 403 || res.status === 502 || res.status === 503) && electronBinaryFallback) {
      try {
        const fb = await electronBinaryFallback(url, timeoutMs, maxBytes, opts.referer);
        if (fb.status >= 200 && fb.status < 400) return fb;
      } catch {
        // keep original
      }
    }
    return res;
  } catch (err) {
    if (electronBinaryFallback) {
      return electronBinaryFallback(url, timeoutMs, maxBytes, opts.referer);
    }
    throw err;
  }
}

/**
 * 智能抗断连请求：
 * 1. 礼貌单站限速
 * 2. 普通国内宽带走 Node 直连；若检测到本机代理/TUN 导致直连频繁断连，自动切用 Electron 原生 net.request
 */
export async function smartFetch(url: string, opts: FetchOptions = {}): Promise<FetchResponse> {
  await politeDelay(url);
  const timeoutMs = opts.timeoutMs ?? 8000;

  // 若显式要求遵循系统代理，或本机已自动学习到 Electron 原生网络更稳，则直接走 Electron net.request
  if ((opts.bypassProxy === false || autoPreferElectronNet) && electronNetFallback) {
    try {
      const res = await electronNetFallback(url, timeoutMs);
      if (res.status >= 200 && res.status < 400) return res;
      if (res.status >= 400 && res.status !== 502 && res.status !== 503) return res;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/abort|timeout|超时/i.test(msg)) throw e;
    }
  }

  try {
    const res = await fetchDirectRaw(url, { ...opts, timeoutMs: Math.min(timeoutMs, 6500) });
    if (res.status >= 200 && res.status < 400) {
      consecutiveDirectResets = 0;
      return res;
    }
    if ((res.status === 502 || res.status === 503 || res.status === 403) && electronNetFallback) {
      try {
        const fallback = await electronNetFallback(url, Math.min(timeoutMs, 6500));
        if (fallback.status >= 200 && fallback.status < 400) return fallback;
      } catch {
        // keep original
      }
    }
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /超时|timeout|abort/i.test(msg);
    if (!isTimeout) {
      consecutiveDirectResets += 1;
      if (consecutiveDirectResets >= 3 && electronNetFallback) {
        autoPreferElectronNet = true;
      }
    }
    // 仅对连接拒绝/TLS重置快速回退一次 Electron 原生网络栈
    if (!isTimeout && electronNetFallback) {
      try {
        return await electronNetFallback(url, Math.min(timeoutMs, 6500));
      } catch {
        // continue
      }
    }
    if (!isTimeout && url.startsWith('http://')) {
      try {
        return await fetchDirectRaw(url.replace(/^http:\/\//, 'https://'), {
          ...opts,
          timeoutMs: Math.min(timeoutMs, 5000),
        });
      } catch {
        // ignore
      }
    }
    throw err;
  }
}

export async function renderSpaPage(url: string, timeoutMs = 15000): Promise<FetchResponse> {
  await politeDelay(url);
  if (browserRenderer) {
    return browserRenderer(url, timeoutMs);
  }
  return smartFetch(url, { timeoutMs });
}
