import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AppSettings,
  AppUpdateInfo,
  HotPatchMeta,
  PublishAppOptions,
  PublishRulesOptions,
  RulesUpdateInfo,
  UpdateDownloadProgress,
} from '../../shared/types';
import {
  ACTIVE_SIGNING_KEY_ID,
  ManifestSignatureEnvelope,
  SignedManifestPurpose,
  STRICT_INSTALLER_FILENAME_RE,
  STRICT_PATCH_FILENAME_RE,
  STRICT_SEMVER_RE,
  STRICT_SHA256_RE,
  TRUSTED_UPDATE_PUBLIC_KEYS,
  signManifestObject,
  verifySignedManifest,
} from '../../shared/update-crypto';
import { compareDotVersions, RulesManager, sha256Buffer } from '../rules-manager';
import { assertPathInsideRoot, assertPublicHttpUrl } from '../security/net-guard';
import { HotAppManager, RUNTIME_COMPAT_VERSION } from './hot-app-manager';

const execFileAsync = promisify(execFile);

const MAX_MANIFEST_BYTES = 512 * 1024;      // 512 KB
const MAX_RULES_BUNDLE_BYTES = 12 * 1024 * 1024; // 12 MB
const MAX_PATCH_BYTES = 15 * 1024 * 1024;   // 15 MB
const MAX_INSTALLER_BYTES = 220 * 1024 * 1024; // 220 MB
const MAX_REDIRECT_HOPS = 6;
const TEMP_INSTALLER_TTL_MS = 7 * 24 * 3600 * 1000;

export interface RemoteRulesManifest {
  manifestVersion: 2;
  sequence: number;
  version: string;
  updatedAt: string;
  changelog: string;
  minAppVersion?: string;
  sourceCount?: number;
  sha256: string;
  bundlePath?: string;
  releaseAssetUrl?: string;
  rolloutAll?: boolean;
  forceUpdate?: boolean;
  signature: ManifestSignatureEnvelope;
}

export interface RemoteAppManifest {
  manifestVersion: 2;
  sequence: number;
  version: string;
  publishedAt: string;
  changelog: string;
  installerFileName: string;
  installerVersion?: string;
  sha256: string;
  sizeBytes?: number;
  releaseTag?: string;
  runtimeCompat?: number;
  hotPatch?: HotPatchMeta;
  rolloutAll?: boolean;
  forceUpdate?: boolean;
  signature: ManifestSignatureEnvelope;
}

export function evaluateRolloutVisibility(
  latestVersion: string,
  currentVersion: string,
  rolloutAll: boolean | undefined,
  isMaintainerMode: boolean
): { hasUpdate: boolean; isCanaryPreview: boolean; rolloutAll: boolean } {
  const isAll = rolloutAll !== false;
  const isNewer = compareDotVersions(latestVersion, currentVersion) > 0;
  if (!isNewer) {
    return { hasUpdate: false, isCanaryPreview: false, rolloutAll: isAll };
  }
  if (isAll) {
    return { hasUpdate: true, isCanaryPreview: false, rolloutAll: true };
  }
  if (isMaintainerMode) {
    return { hasUpdate: true, isCanaryPreview: true, rolloutAll: false };
  }
  return { hasUpdate: false, isCanaryPreview: false, rolloutAll: false };
}

export function buildManifestMirrorTiers(
  repo: string,
  relPath: string,
  customMirrorBase?: string,
  latestReleaseAssetName?: string
): { realtimeUrls: string[]; fallbackUrls: string[] } {
  const cleanRepo = (repo || 'histurelinker/sd-bianzhi-radar').trim().replace(/^\/+|\/+$/g, '');
  const rel = relPath.replace(/^\/+/, '');
  const rawOrigin = `https://raw.githubusercontent.com/${cleanRepo}/main/${rel}`;

  const realtimeUrls: string[] = [];
  if (customMirrorBase?.trim()) {
    const base = customMirrorBase.trim().replace(/\/+$/, '');
    if (base.startsWith('https://')) {
      realtimeUrls.push(`${base}/raw/${rel}`);
      realtimeUrls.push(`${base}/${rawOrigin}`);
    }
  }
  realtimeUrls.push(`https://ghfast.top/${rawOrigin}`);
  realtimeUrls.push(`https://gh-proxy.com/${rawOrigin}`);
  realtimeUrls.push(`https://hk.gh-proxy.com/${rawOrigin}`);

  if (latestReleaseAssetName) {
    const latestOrigin = `https://github.com/${cleanRepo}/releases/latest/download/${encodeURIComponent(latestReleaseAssetName)}`;
    realtimeUrls.push(`https://ghfast.top/${latestOrigin}`);
    realtimeUrls.push(`https://gh-proxy.com/${latestOrigin}`);
    realtimeUrls.push(latestOrigin);
  }

  realtimeUrls.push(rawOrigin);

  const fallbackUrls = [
    `https://fastly.jsdelivr.net/gh/${cleanRepo}@main/${rel}`,
    `https://cdn.jsdelivr.net/gh/${cleanRepo}@main/${rel}`,
  ];

  return {
    realtimeUrls: [...new Set(realtimeUrls)],
    fallbackUrls: [...new Set(fallbackUrls)],
  };
}

export function buildMirrorCandidateUrls(
  repo: string,
  kind: 'raw' | 'release',
  relPathOrTagAsset: string,
  customMirrorBase?: string
): string[] {
  const cleanRepo = (repo || 'histurelinker/sd-bianzhi-radar').trim().replace(/^\/+|\/+$/g, '');
  const urls: string[] = [];

  if (kind === 'raw') {
    const { realtimeUrls, fallbackUrls } = buildManifestMirrorTiers(
      cleanRepo,
      relPathOrTagAsset,
      customMirrorBase
    );
    return [...realtimeUrls, ...fallbackUrls];
  } else {
    const asset = relPathOrTagAsset.replace(/^\/+/, '');
    const releaseOrigin = `https://github.com/${cleanRepo}/releases/download/${asset}`;
    if (customMirrorBase?.trim()) {
      const base = customMirrorBase.trim().replace(/\/+$/, '');
      if (base.startsWith('https://')) {
        urls.push(`${base}/releases/${asset}`);
        urls.push(`${base}/${releaseOrigin}`);
      }
    }
    urls.push(`https://ghfast.top/${releaseOrigin}`);
    urls.push(`https://gh-proxy.com/${releaseOrigin}`);
    urls.push(`https://hk.gh-proxy.com/${releaseOrigin}`);
    urls.push(releaseOrigin);
  }

  return [...new Set(urls)];
}

/**
 * 强安全更新下载器（Node HTTPS 通道）：
 * 仅允许公网 HTTPS、严检 TLS 证书、手动逐跳检查重定向防 HTTPS→HTTP 降级、强制字节上限
 */
function downloadHttpsBufferNode(
  urlStr: string,
  timeoutMs: number,
  maxBytes: number,
  onProgress?: (loaded: number, total: number) => void,
  redirectDepth = 0,
  signal?: AbortSignal
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('请求已取消'));
      return;
    }
    let parsed: URL;
    try {
      parsed = assertPublicHttpUrl(urlStr, true);
    } catch (e) {
      reject(e);
      return;
    }

    let settled = false;
    let onAbort: (() => void) | null = null;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      fn();
    };

    const req = https.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        rejectUnauthorized: true,
        headers: {
          'User-Agent': 'QiluBianzhiRadar-Updater/2.0',
          'Cache-Control': 'no-cache, no-store',
          Pragma: 'no-cache',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectDepth >= MAX_REDIRECT_HOPS) {
            done(() => reject(new Error('更新重定向次数过多')));
            return;
          }
          try {
            const next = new URL(res.headers.location, urlStr).toString();
            assertPublicHttpUrl(next, true);
            done(() => {
              downloadHttpsBufferNode(next, timeoutMs, maxBytes, onProgress, redirectDepth + 1, signal).then(
                resolve,
                reject
              );
            });
          } catch (e) {
            done(() => reject(e));
          }
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          done(() => reject(new Error(`HTTP ${status}`)));
          return;
        }
        const total = Number(res.headers['content-length'] || 0);
        if (total > maxBytes) {
          req.destroy();
          done(() => reject(new Error(`更新文件体积超限 (${total} > ${maxBytes})`)));
          return;
        }
        const chunks: Buffer[] = [];
        let loaded = 0;
        res.on('data', (chunk: Buffer) => {
          loaded += chunk.length;
          if (loaded > maxBytes) {
            req.destroy(new Error(`更新文件体积超过上限 (${maxBytes}B)`));
            return;
          }
          chunks.push(chunk);
          onProgress?.(loaded, total);
        });
        res.on('end', () => done(() => resolve(Buffer.concat(chunks))));
        res.on('error', (err) => done(() => reject(err)));
      }
    );
    if (signal) {
      onAbort = () => {
        req.destroy(new Error('请求已取消'));
        done(() => reject(new Error('请求已取消')));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('timeout', () => req.destroy(new Error(`下载超时 (${timeoutMs}ms)`)));
    req.on('error', (err) => done(() => reject(err)));
    req.end();
  });
}

/**
 * 强安全更新下载器（Electron net.request 代理兼容回退）：
 * 使用 redirect: 'manual' 逐跳验证 HTTPS 与公网地址，补齐 B03 漏洞
 */
function downloadHttpsBufferElectron(
  urlStr: string,
  timeoutMs: number,
  maxBytes: number,
  onProgress?: (loaded: number, total: number) => void,
  redirectDepth = 0,
  signal?: AbortSignal
): Promise<Buffer> {
  if (signal?.aborted) {
    return Promise.reject(new Error('请求已取消'));
  }
  assertPublicHttpUrl(urlStr, true);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const electronMod = (() => {
    try {
      return require('electron') as {
        net?: {
          request?: (opts: { method: string; url: string; redirect?: 'manual' }) => Electron.ClientRequest;
        };
      };
    } catch {
      return null;
    }
  })();

  if (!electronMod?.net?.request) {
    return Promise.reject(new Error('Electron net 模块不可用'));
  }

  return new Promise<Buffer>((resolve, reject) => {
    let settled = false;
    let onAbort: (() => void) | null = null;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      fn();
    };

    const req = electronMod.net!.request!({ method: 'GET', url: urlStr, redirect: 'manual' });
    if (signal) {
      onAbort = () => {
        try {
          req.abort();
        } catch {
          // ignore
        }
        done(() => reject(new Error('请求已取消')));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      try {
        req.abort();
      } catch {
        // ignore
      }
      done(() => reject(new Error(`更新下载超时 (${timeoutMs}ms)`)));
    }, timeoutMs);

    req.setHeader('User-Agent', 'QiluBianzhiRadar-Updater/2.0');
    req.setHeader('Cache-Control', 'no-cache, no-store');

    req.on('redirect', (_statusCode, _method, redirectUrl) => {
      try {
        req.abort();
      } catch {
        // ignore
      }
      if (redirectDepth >= MAX_REDIRECT_HOPS) {
        done(() => reject(new Error('更新重定向次数过多')));
        return;
      }
      try {
        const next = new URL(redirectUrl, urlStr).toString();
        assertPublicHttpUrl(next, true);
        done(() => {
          downloadHttpsBufferElectron(next, timeoutMs, maxBytes, onProgress, redirectDepth + 1, signal).then(
            resolve,
            reject
          );
        });
      } catch (e) {
        done(() => reject(e));
      }
    });

    req.on('response', (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400) {
        const locRaw = res.headers.location;
        const loc = Array.isArray(locRaw) ? locRaw[0] : locRaw;
        res.on('data', () => {});
        if (loc && redirectDepth < MAX_REDIRECT_HOPS) {
          try {
            const next = new URL(loc, urlStr).toString();
            assertPublicHttpUrl(next, true);
            done(() => {
              downloadHttpsBufferElectron(next, timeoutMs, maxBytes, onProgress, redirectDepth + 1, signal).then(
                resolve,
                reject
              );
            });
          } catch (e) {
            done(() => reject(e));
          }
          return;
        }
        done(() => reject(new Error(`非法更新重定向 HTTP ${status}`)));
        return;
      }
      if (status < 200 || status >= 300) {
        res.on('data', () => {});
        done(() => reject(new Error(`HTTP ${status}`)));
        return;
      }
      const rawLen = res.headers['content-length'];
      const total = Number(Array.isArray(rawLen) ? rawLen[0] : rawLen || 0);
      if (total > maxBytes) {
        try {
          req.abort();
        } catch {
          // ignore
        }
        done(() => reject(new Error(`更新文件体积超限 (${total} > ${maxBytes})`)));
        return;
      }
      const chunks: Buffer[] = [];
      let loaded = 0;
      res.on('data', (chunk: Buffer) => {
        loaded += chunk.length;
        if (loaded > maxBytes) {
          try {
            req.abort();
          } catch {
            // ignore
          }
          done(() => reject(new Error(`更新文件体积超过上限 (${maxBytes}B)`)));
          return;
        }
        chunks.push(chunk);
        onProgress?.(loaded, total);
      });
      res.on('end', () => done(() => resolve(Buffer.concat(chunks))));
      res.on('error', (err) => done(() => reject(err)));
    });

    req.on('error', (err) => done(() => reject(err)));
    req.end();
  });
}

export async function downloadBufferSmart(
  urlStr: string,
  timeoutMs = 12000,
  maxBytes = MAX_PATCH_BYTES,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<Buffer> {
  if (signal?.aborted) throw new Error('请求已取消');
  // 拆分双通道超时预算，避免国内被阻断域名先等 9s 再等 9s 拖慢至 18 秒
  const firstBudget = Math.max(2500, Math.min(timeoutMs, Math.round(timeoutMs * 0.6)));
  const secondBudget = Math.max(2500, timeoutMs - firstBudget);
  try {
    return await downloadHttpsBufferNode(urlStr, firstBudget, maxBytes, onProgress, 0, signal);
  } catch (directErr) {
    if (signal?.aborted) throw new Error('请求已取消');
    try {
      return await downloadHttpsBufferElectron(urlStr, secondBudget, maxBytes, onProgress, 0, signal);
    } catch (electronErr) {
      const dMsg = directErr instanceof Error ? directErr.message : String(directErr);
      const eMsg = electronErr instanceof Error ? electronErr.message : String(electronErr);
      throw new Error(`直连失败(${dMsg})，代理回退亦失败(${eMsg})`);
    }
  }
}

/**
 * 流式下载大体积完整安装包到临时文件并边写边算 SHA-256（避免 170 MB 内存峰值；所有错误路径关闭句柄防 Windows EBUSY）
 */
function downloadHttpsToFileNode(
  urlStr: string,
  outFilePath: string,
  timeoutMs: number,
  maxBytes: number,
  onProgress?: (loaded: number, total: number) => void,
  redirectDepth = 0
): Promise<{ sha256: string; bytes: number }> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = assertPublicHttpUrl(urlStr, true);
    } catch (e) {
      reject(e);
      return;
    }

    let settled = false;
    let activeWs: fs.WriteStream | null = null;
    let reqRef: ReturnType<typeof https.request> | null = null;

    const cleanupAndReject = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        reqRef?.destroy();
      } catch {
        // ignore
      }
      const unlinkSafe = () => {
        try {
          if (fs.existsSync(outFilePath)) fs.unlinkSync(outFilePath);
        } catch {
          // ignore
        }
        reject(err);
      };
      if (activeWs) {
        const ws = activeWs;
        activeWs = null;
        let doneClose = false;
        const finishClose = () => {
          if (doneClose) return;
          doneClose = true;
          unlinkSafe();
        };
        ws.once('close', finishClose);
        try {
          ws.destroy();
        } catch {
          finishClose();
        }
        setTimeout(finishClose, 300);
      } else {
        unlinkSafe();
      }
    };

    const req = https.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        rejectUnauthorized: true,
        headers: {
          'User-Agent': 'QiluBianzhiRadar-Updater/2.0',
          'Cache-Control': 'no-cache, no-store',
          Pragma: 'no-cache',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectDepth >= MAX_REDIRECT_HOPS) {
            cleanupAndReject(new Error('安装包重定向次数过多'));
            return;
          }
          try {
            const next = new URL(res.headers.location, urlStr).toString();
            assertPublicHttpUrl(next, true);
            settled = true;
            downloadHttpsToFileNode(next, outFilePath, timeoutMs, maxBytes, onProgress, redirectDepth + 1).then(
              resolve,
              reject
            );
          } catch (e) {
            cleanupAndReject(e instanceof Error ? e : new Error(String(e)));
          }
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          cleanupAndReject(new Error(`HTTP ${status}`));
          return;
        }

        const total = Number(res.headers['content-length'] || 0);
        if (total > maxBytes) {
          cleanupAndReject(new Error(`安装包体积超限 (${total} > ${maxBytes})`));
          return;
        }

        const ws = fs.createWriteStream(outFilePath);
        activeWs = ws;
        const hash = crypto.createHash('sha256');
        let loaded = 0;

        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          loaded += chunk.length;
          if (loaded > maxBytes) {
            cleanupAndReject(new Error(`安装包体积超过安全上限 (${maxBytes}B)`));
            return;
          }
          hash.update(chunk);
          if (!ws.write(chunk)) {
            res.pause();
            ws.once('drain', () => res.resume());
          }
          onProgress?.(loaded, total);
        });
        res.on('end', () => {
          if (settled) return;
          ws.once('close', () => {
            if (settled) return;
            settled = true;
            activeWs = null;
            resolve({ sha256: hash.digest('hex'), bytes: loaded });
          });
          ws.end();
        });
        res.on('close', () => {
          if (!settled && !res.complete) {
            cleanupAndReject(new Error('安装包下载连接提前中断'));
          }
        });
        res.on('error', (err) => cleanupAndReject(err instanceof Error ? err : new Error(String(err))));
        ws.on('error', (err) => cleanupAndReject(err instanceof Error ? err : new Error(String(err))));
      }
    );
    reqRef = req;
    req.on('timeout', () => cleanupAndReject(new Error(`安装包下载超时 (${timeoutMs}ms)`)));
    req.on('error', (err) => cleanupAndReject(err instanceof Error ? err : new Error(String(err))));
    req.end();
  });
}

/**
 * 代理环境 Electron net.request 流式下载安装包到临时文件（避免 118MB+ 安装包堆入主进程内存）
 */
function downloadHttpsToFileElectron(
  urlStr: string,
  outFilePath: string,
  timeoutMs: number,
  maxBytes: number,
  onProgress?: (loaded: number, total: number) => void,
  redirectDepth = 0
): Promise<{ sha256: string; bytes: number }> {
  return new Promise((resolve, reject) => {
    try {
      assertPublicHttpUrl(urlStr, true);
    } catch (e) {
      reject(e);
      return;
    }
    let electronNet: typeof import('electron').net | null = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const el = require('electron');
      electronNet = el?.net || null;
    } catch {
      electronNet = null;
    }
    if (!electronNet) {
      reject(new Error('当前非 Electron 运行时，无法启用代理回退'));
      return;
    }

    let settled = false;
    let activeWs: fs.WriteStream | null = null;
    let req: Electron.ClientRequest | null = null;

    const cleanupAndReject = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        req?.abort();
      } catch {
        // ignore
      }
      const unlinkSafe = () => {
        try {
          if (fs.existsSync(outFilePath)) fs.unlinkSync(outFilePath);
        } catch {
          // ignore
        }
        reject(err);
      };
      if (activeWs) {
        const ws = activeWs;
        activeWs = null;
        let doneClose = false;
        const finishClose = () => {
          if (doneClose) return;
          doneClose = true;
          unlinkSafe();
        };
        ws.once('close', finishClose);
        try {
          ws.destroy();
        } catch {
          finishClose();
        }
        setTimeout(finishClose, 300);
      } else {
        unlinkSafe();
      }
    };

    try {
      req = electronNet.request({ method: 'GET', url: urlStr, redirect: 'manual' });
    } catch (e) {
      reject(e);
      return;
    }

    const timer = setTimeout(() => {
      cleanupAndReject(new Error(`Electron 通道安装包下载超时 (${timeoutMs}ms)`));
    }, timeoutMs);

    req.setHeader('User-Agent', 'QiluBianzhiRadar-Updater/2.0');
    req.setHeader('Cache-Control', 'no-cache, no-store');

    req.on('redirect', (_s, _m, redirectUrl) => {
      if (redirectDepth >= MAX_REDIRECT_HOPS) {
        cleanupAndReject(new Error('安装包重定向次数过多'));
        return;
      }
      try {
        const next = new URL(redirectUrl, urlStr).toString();
        assertPublicHttpUrl(next, true);
        settled = true;
        clearTimeout(timer);
        try {
          req?.abort();
        } catch {
          // ignore
        }
        downloadHttpsToFileElectron(next, outFilePath, timeoutMs, maxBytes, onProgress, redirectDepth + 1).then(
          resolve,
          reject
        );
      } catch (e) {
        cleanupAndReject(e instanceof Error ? e : new Error(String(e)));
      }
    });

    req.on('response', (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400) {
        const loc = res.headers.location;
        const locStr = Array.isArray(loc) ? loc[0] : loc;
        if (locStr && redirectDepth < MAX_REDIRECT_HOPS) {
          try {
            const next = new URL(locStr, urlStr).toString();
            assertPublicHttpUrl(next, true);
            settled = true;
            clearTimeout(timer);
            try {
              req?.abort();
            } catch {
              // ignore
            }
            downloadHttpsToFileElectron(next, outFilePath, timeoutMs, maxBytes, onProgress, redirectDepth + 1).then(
              resolve,
              reject
            );
          } catch (e) {
            cleanupAndReject(e instanceof Error ? e : new Error(String(e)));
          }
          return;
        }
        cleanupAndReject(new Error(`非法更新重定向 HTTP ${status}`));
        return;
      }
      if (status < 200 || status >= 300) {
        res.on('data', () => {});
        cleanupAndReject(new Error(`HTTP ${status}`));
        return;
      }
      const rawLen = res.headers['content-length'];
      const total = Number(Array.isArray(rawLen) ? rawLen[0] : rawLen || 0);
      if (total > maxBytes) {
        cleanupAndReject(new Error(`安装包体积超限 (${total} > ${maxBytes})`));
        return;
      }

      const ws = fs.createWriteStream(outFilePath);
      activeWs = ws;
      const hash = crypto.createHash('sha256');
      let loaded = 0;

      let finished = false;
      res.on('data', (chunk: Buffer) => {
        if (settled) return;
        loaded += chunk.length;
        if (loaded > maxBytes) {
          cleanupAndReject(new Error(`安装包体积超过上限 (${maxBytes}B)`));
          return;
        }
        hash.update(chunk);
        if (!ws.write(chunk)) {
          (res as unknown as { pause?: () => void }).pause?.();
          ws.once('drain', () => (res as unknown as { resume?: () => void }).resume?.());
        }
        onProgress?.(loaded, total);
      });
      res.on('end', () => {
        if (settled) return;
        finished = true;
        ws.once('close', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          activeWs = null;
          resolve({ sha256: hash.digest('hex'), bytes: loaded });
        });
        ws.end();
      });
      res.on('aborted', () => {
        if (!settled) cleanupAndReject(new Error('安装包下载连接被中断'));
      });
      (res as unknown as NodeJS.EventEmitter).on('close', () => {
        if (!settled && !finished) cleanupAndReject(new Error('安装包下载连接提前关闭'));
      });
      res.on('error', (err) => cleanupAndReject(err instanceof Error ? err : new Error(String(err))));
      ws.on('error', (err) => cleanupAndReject(err instanceof Error ? err : new Error(String(err))));
    });

    req.on('error', (err) => cleanupAndReject(err instanceof Error ? err : new Error(String(err))));
    req.end();
  });
}

function appendCacheBuster(urlStr: string, bustToken: string): string {
  const sep = urlStr.includes('?') ? '&' : '?';
  return `${urlStr}${sep}_t=${bustToken}`;
}

/**
 * 并行竞速拉取清单：严格先通过 Ed25519 数字签名 + 防重放 sequence 校验；
 * 首个合法镜像返回后仅设 1.8 秒短窗口汇集更新鲜镜像，避免中国大陆网络干等被阻断直连线路卡满 18 秒。
 */
async function raceVerifiedHighestManifest<T extends { version: string; sequence: number }>(
  urls: string[],
  purpose: SignedManifestPurpose,
  minAcceptedSequence: number,
  timeoutMs: number,
  publicKeys: Record<string, string> = TRUSTED_UPDATE_PUBLIC_KEYS,
  fetcher?: (url: string, timeoutMs: number, signal?: AbortSignal) => Promise<Buffer>,
  verifyFn: typeof verifySignedManifest = verifySignedManifest
): Promise<{ data: T; mirrorUsed: string; keyId: string; sequence: number }> {
  if (!urls.length) {
    throw new Error('无可用更新检测线路');
  }
  const bust = `${Date.now()}`;
  const controller = new AbortController();
  const effectiveFetcher =
    fetcher ||
    ((u: string, t: number, sig?: AbortSignal) =>
      downloadBufferSmart(u, t, MAX_MANIFEST_BYTES, undefined, sig));
  type OkItem = { data: T; mirrorUsed: string; keyId: string; sequence: number };

  return new Promise<OkItem>((resolve, reject) => {
    const okList: OkItem[] = [];
    const errors: string[] = [];
    let pending = urls.length;
    let settled = false;
    let graceTimer: NodeJS.Timeout | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      controller.abort();
      if (okList.length === 0) {
        reject(new Error(errors.slice(0, 3).join(' | ') || '所有线路均验签失败或不可达'));
        return;
      }
      okList.sort((a, b) => {
        if (b.sequence !== a.sequence) return b.sequence - a.sequence;
        return compareDotVersions(b.data.version, a.data.version);
      });
      resolve(okList[0]);
    };

    const graceMs = Math.min(1800, Math.max(400, Math.floor(timeoutMs * 0.25)));

    for (const url of urls) {
      void (async () => {
        try {
          const buf = await effectiveFetcher(appendCacheBuster(url, bust), timeoutMs, controller.signal);
          const text = buf.toString('utf-8').replace(/^\uFEFF/, '');
          const parsed = JSON.parse(text) as T;
          const verRes = verifyFn(parsed, purpose, minAcceptedSequence, publicKeys);
          if (!verRes.valid) {
            throw new Error(`验签拒绝(${url}): ${verRes.reason}`);
          }
          okList.push({
            data: parsed,
            mirrorUsed: url,
            keyId: verRes.keyId || ACTIVE_SIGNING_KEY_ID,
            sequence: verRes.sequence || parsed.sequence,
          });
          if (!graceTimer && !settled && pending > 1) {
            graceTimer = setTimeout(finish, graceMs);
          }
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        } finally {
          pending -= 1;
          if (pending <= 0) finish();
        }
      })();
    }
  });
}

export async function fetchSignedJsonTieredWithMirrors<T extends { version: string; sequence: number }>(
  realtimeUrls: string[],
  fallbackUrls: string[],
  purpose: SignedManifestPurpose,
  minAcceptedSequence: number,
  timeoutMs = 9000,
  publicKeys: Record<string, string> = TRUSTED_UPDATE_PUBLIC_KEYS,
  fetcher?: (url: string, timeoutMs: number) => Promise<Buffer>,
  verifyFn: typeof verifySignedManifest = verifySignedManifest
): Promise<{ data: T; mirrorUsed: string; keyId: string; sequence: number }> {
  try {
    return await raceVerifiedHighestManifest<T>(
      realtimeUrls,
      purpose,
      minAcceptedSequence,
      timeoutMs,
      publicKeys,
      fetcher,
      verifyFn
    );
  } catch (rtErr) {
    if (fallbackUrls.length > 0) {
      try {
        return await raceVerifiedHighestManifest<T>(
          fallbackUrls,
          purpose,
          minAcceptedSequence,
          timeoutMs,
          publicKeys,
          fetcher,
          verifyFn
        );
      } catch (fbErr) {
        const m1 = rtErr instanceof Error ? rtErr.message : String(rtErr);
        const m2 = fbErr instanceof Error ? fbErr.message : String(fbErr);
        throw new Error(`实时线路(${m1})与兜底线路(${m2})均不可用或验签未通过`);
      }
    }
    throw rtErr;
  }
}

function cleanupOldTempInstallers(outDir: string): void {
  try {
    if (!fs.existsSync(outDir)) return;
    const now = Date.now();
    for (const ent of fs.readdirSync(outDir, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      const abs = path.join(outDir, ent.name);
      const st = fs.statSync(abs);
      if (now - st.mtimeMs > TEMP_INSTALLER_TTL_MS) {
        fs.unlinkSync(abs);
      }
    }
  } catch {
    // ignore cleanup error
  }
}

function loadLocalSigningPrivateKey(): string {
  const envPath = process.env.QILU_SIGNING_KEY_PATH?.trim();
  const keyPath = envPath || path.join(os.homedir(), '.qilu-radar-release', 'ed25519-private.pem');
  if (!fs.existsSync(keyPath)) {
    throw new Error(`未找到本机离线 Ed25519 签名私钥：${keyPath}`);
  }
  return fs.readFileSync(keyPath, 'utf-8');
}

export class HotUpdater {
  private inflightStagePromises = new Map<
    string,
    { promise: Promise<{ version: string; alreadyStaged: boolean }>; silent: boolean }
  >();
  /** 主进程权威缓存最近一次验签通过的更新元数据，拒绝渲染层篡改 URL/哈希（P0-2） */
  private lastVerifiedRulesUpdate: (RulesUpdateInfo & { keyId: string; sequence: number }) | null = null;
  private lastVerifiedAppUpdate: (AppUpdateInfo & { keyId: string; sequence: number }) | null = null;

  constructor(
    private readonly currentAppVersion: string,
    private readonly rulesManager: RulesManager,
    private readonly getSettings: () => AppSettings,
    private readonly onProgress: (p: UpdateDownloadProgress) => void,
    private readonly hotAppManager?: HotAppManager,
    private readonly runtimeCompat = RUNTIME_COMPAT_VERSION,
    private readonly trustedPublicKeys: Record<string, string> = TRUSTED_UPDATE_PUBLIC_KEYS,
    private readonly verifyManifestFn: typeof verifySignedManifest = verifySignedManifest
  ) {}

  getLastVerifiedRulesUpdate(): RulesUpdateInfo | null {
    return this.lastVerifiedRulesUpdate;
  }

  getLastVerifiedAppUpdate(): AppUpdateInfo | null {
    return this.lastVerifiedAppUpdate;
  }

  async checkRulesUpdate(): Promise<RulesUpdateInfo> {
    const settings = this.getSettings();
    const minSeq = this.hotAppManager?.getTrustedRulesSequence() ?? 0;
    const { realtimeUrls, fallbackUrls } = buildManifestMirrorTiers(
      settings.updateRepo,
      'updates/rules-manifest.json',
      settings.customMirrorBase
    );
    const { data, mirrorUsed, keyId, sequence } = await fetchSignedJsonTieredWithMirrors<RemoteRulesManifest>(
      realtimeUrls,
      fallbackUrls,
      'rules_manifest',
      minSeq,
      9000,
      this.trustedPublicKeys,
      undefined,
      this.verifyManifestFn
    );
    this.hotAppManager?.recordTrustedSequence('rules', sequence);

    const currentVersion = this.rulesManager.getVersion();
    const vis = evaluateRolloutVisibility(
      data.version,
      currentVersion,
      data.rolloutAll,
      settings.maintainerMode
    );
    // 强制校核规则库 minAppVersion 门槛，旧版客户端绝不强装不兼容的新版规则
    const appCompatible =
      !data.minAppVersion || compareDotVersions(this.currentAppVersion, data.minAppVersion) >= 0;
    const effectiveHasUpdate = vis.hasUpdate && appCompatible;
    const bundleRelPath = data.bundlePath || 'resources/rules-bundle.json';
    const downloadUrls = buildMirrorCandidateUrls(
      settings.updateRepo,
      'raw',
      bundleRelPath,
      settings.customMirrorBase
    );
    if (data.releaseAssetUrl && data.releaseAssetUrl.startsWith('https://')) {
      downloadUrls.unshift(data.releaseAssetUrl);
    }

    const info: RulesUpdateInfo & { keyId: string; sequence: number } = {
      hasUpdate: effectiveHasUpdate,
      currentVersion,
      latestVersion: data.version,
      changelog: appCompatible
        ? data.changelog || '优化山东省直/地市/区县招聘采集规则'
        : `该规则库需先升级软件本体至 v${data.minAppVersion} 后生效`,
      publishedAt: data.updatedAt || '',
      downloadUrls: [...new Set(downloadUrls)],
      sha256: data.sha256,
      sourceCount: data.sourceCount || 290,
      rolloutAll: vis.rolloutAll,
      forceUpdate: Boolean(data.forceUpdate),
      isCanaryPreview: vis.isCanaryPreview,
      mirrorUsed,
      sequence,
      verifiedBySignature: true,
      keyId,
    };
    this.lastVerifiedRulesUpdate = info;
    return info;
  }

  /**
   * 仅使用主进程已验签缓存的权威 RulesUpdateInfo 下载并应用规则包（绝不信任渲染层传参）
   */
  async applyRulesUpdate(expectedVersion?: string): Promise<{ version: string; sourceCount: number }> {
    const info = this.lastVerifiedRulesUpdate;
    if (!info || !info.hasUpdate) {
      throw new Error('请先重新检测规则库更新');
    }
    if (expectedVersion && info.latestVersion !== expectedVersion) {
      throw new Error(`规则版本不一致（期望 ${expectedVersion}，已验签 ${info.latestVersion}），请重新检测`);
    }
    if (!STRICT_SHA256_RE.test(info.sha256)) {
      throw new Error('规则包缺少有效 64 位 SHA-256，已拒绝应用');
    }

    let lastErr = '';
    for (const url of info.downloadUrls) {
      try {
        this.onProgress({
          kind: 'rules',
          percent: 15,
          downloadedBytes: 0,
          totalBytes: 0,
          mirrorUrl: url,
          stage: 'downloading',
          message: '正在从国内高速通道拉取已签名招聘源规则库...',
        });
        const buf = await downloadBufferSmart(url, 15000, MAX_RULES_BUNDLE_BYTES, (loaded, total) => {
          const pct = total > 0 ? Math.min(85, Math.round((loaded / total) * 85)) : 50;
          this.onProgress({
            kind: 'rules',
            percent: pct,
            downloadedBytes: loaded,
            totalBytes: total,
            mirrorUrl: url,
            stage: 'downloading',
            message: '正在下载最新招聘源规则库...',
          });
        });
        this.onProgress({
          kind: 'rules',
          percent: 92,
          downloadedBytes: buf.length,
          totalBytes: buf.length,
          mirrorUrl: url,
          stage: 'verifying',
          message: '正在校验文件完整性（SHA-256）...',
        });
        const actualSha = sha256Buffer(buf);
        if (actualSha.toLowerCase() !== info.sha256.toLowerCase()) {
          throw new Error(`SHA-256 不一致 (${actualSha.slice(0, 8)} != ${info.sha256.slice(0, 8)})`);
        }
        const applied = this.rulesManager.applyVerifiedSignedBundle(buf.toString('utf-8'), {
          sha256: actualSha,
          sequence: info.sequence,
          keyId: info.keyId,
        });
        this.onProgress({
          kind: 'rules',
          percent: 100,
          downloadedBytes: buf.length,
          totalBytes: buf.length,
          mirrorUrl: url,
          stage: 'done',
          message: `招聘源规则库已秒级热更新至 v${applied.version}（共 ${applied.sources.length} 个源）`,
        });
        return { version: applied.version, sourceCount: applied.sources.length };
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
    this.onProgress({
      kind: 'rules',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      mirrorUrl: '',
      stage: 'error',
      message: `规则库更新失败：${lastErr}`,
    });
    throw new Error(`规则库下载失败：${lastErr}`);
  }

  async checkAppUpdate(): Promise<AppUpdateInfo> {
    const settings = this.getSettings();
    const minSeq = this.hotAppManager?.getTrustedAppSequence() ?? 0;
    const { realtimeUrls, fallbackUrls } = buildManifestMirrorTiers(
      settings.updateRepo,
      'updates/app-manifest.json',
      settings.customMirrorBase,
      'app-manifest.json'
    );
    const { data, mirrorUsed, keyId, sequence } = await fetchSignedJsonTieredWithMirrors<RemoteAppManifest>(
      realtimeUrls,
      fallbackUrls,
      'app_manifest',
      minSeq,
      9000,
      this.trustedPublicKeys,
      undefined,
      this.verifyManifestFn
    );
    this.hotAppManager?.recordTrustedSequence('app', sequence);

    const vis = evaluateRolloutVisibility(
      data.version,
      this.currentAppVersion,
      data.rolloutAll,
      settings.maintainerMode
    );
    const effectiveInstallerVer = data.installerVersion || data.version;
    const installerTag = data.releaseTag || `v${effectiveInstallerVer}`;
    const encodedInstaller = encodeURIComponent(data.installerFileName);
    const installerUrls = buildMirrorCandidateUrls(
      settings.updateRepo,
      'release',
      `${installerTag}/${encodedInstaller}`,
      settings.customMirrorBase
    );

    const hp = data.hotPatch;
    const canHotPatch = Boolean(
      vis.hasUpdate &&
        this.hotAppManager &&
        hp &&
        hp.fileName &&
        STRICT_PATCH_FILENAME_RE.test(hp.fileName) &&
        hp.version &&
        STRICT_SEMVER_RE.test(hp.version) &&
        STRICT_SHA256_RE.test(hp.sha256) &&
        hp.runtimeCompat === this.runtimeCompat &&
        compareDotVersions(hp.version, this.currentAppVersion) > 0 &&
        !this.hotAppManager.isBadVersion(hp.version)
    );
    // 防止热补丁被拉黑或仅发轻量补丁时，把旧版/同版本 118 MB 安装包伪装成新版引发无限重装死循环
    const canFullInstall = Boolean(
      vis.hasUpdate &&
        !canHotPatch &&
        STRICT_INSTALLER_FILENAME_RE.test(data.installerFileName) &&
        STRICT_SHA256_RE.test(data.sha256) &&
        compareDotVersions(effectiveInstallerVer, this.currentAppVersion) > 0
    );
    const effectiveHasUpdate = canHotPatch || canFullInstall;

    let patchUrls: string[] | undefined;
    let stagedReady = false;
    if (canHotPatch && hp) {
      const patchTag = hp.releaseTag || `v${hp.version}`;
      patchUrls = buildMirrorCandidateUrls(
        settings.updateRepo,
        'release',
        `${patchTag}/${encodeURIComponent(hp.fileName)}`,
        settings.customMirrorBase
      );
      stagedReady = this.hotAppManager?.getStagedPendingVersion() === hp.version;
    }

    const info: AppUpdateInfo & { keyId: string; sequence: number } = {
      hasUpdate: effectiveHasUpdate,
      currentVersion: this.currentAppVersion,
      latestVersion: canHotPatch && hp ? hp.version : canFullInstall ? effectiveInstallerVer : data.version,
      changelog: data.changelog || '新版本已发布，包含功能优化与采集增强',
      publishedAt: data.publishedAt || '',
      updateMode: canHotPatch ? 'hot_patch' : 'full_installer',
      stagedReady,
      patchUrls,
      patchFileName: hp?.fileName,
      patchSha256: hp?.sha256,
      patchSizeBytes: hp?.sizeBytes,
      runtimeCompat: hp?.runtimeCompat ?? data.runtimeCompat ?? this.runtimeCompat,
      includedRulesVersion: hp?.rulesVersion,
      installerUrls,
      installerFileName: data.installerFileName,
      sha256: data.sha256,
      sizeBytes: data.sizeBytes,
      rolloutAll: vis.rolloutAll,
      forceUpdate: Boolean(data.forceUpdate),
      isCanaryPreview: vis.isCanaryPreview,
      mirrorUsed,
      sequence,
      verifiedBySignature: true,
      keyId,
    };
    this.lastVerifiedAppUpdate = info;
    return info;
  }

  async stageHotPatch(
    expectedVersion?: string,
    silent = false
  ): Promise<{ version: string; alreadyStaged: boolean }> {
    const info = this.lastVerifiedAppUpdate;
    if (!this.hotAppManager) {
      throw new Error('当前环境不支持轻量热更新');
    }
    if (!info || !info.hasUpdate || info.updateMode !== 'hot_patch' || !info.patchUrls?.length || !info.patchSha256) {
      throw new Error('缺少已验签的轻量更新包信息，请重新检查更新');
    }
    if (expectedVersion && info.latestVersion !== expectedVersion) {
      throw new Error(`版本不一致（期望 ${expectedVersion}，已验签 ${info.latestVersion}），请重新检查更新`);
    }
    const targetVer = info.latestVersion;
    if (this.hotAppManager.getStagedPendingVersion() === targetVer) {
      return { version: targetVer, alreadyStaged: true };
    }

    const existing = this.inflightStagePromises.get(targetVer);
    if (existing) {
      if (!silent) existing.silent = false;
      return existing.promise;
    }

    const entry = {
      silent,
      promise: null as unknown as Promise<{ version: string; alreadyStaged: boolean }>,
    };

    const run = (async (): Promise<{ version: string; alreadyStaged: boolean }> => {
      let lastErr = '';
      for (const url of info.patchUrls!) {
        try {
          if (!entry.silent) {
            this.onProgress({
              kind: 'app',
              percent: 10,
              downloadedBytes: 0,
              totalBytes: info.patchSizeBytes || 0,
              mirrorUrl: url,
              stage: 'downloading',
              message: '正在下载轻量更新包...',
            });
          }

          const buf = await downloadBufferSmart(url, 30000, MAX_PATCH_BYTES, (loaded, total) => {
            if (entry.silent) return;
            const denom = total || info.patchSizeBytes || 1;
            const pct = Math.min(88, Math.round((loaded / denom) * 88));
            const kb = Math.round(loaded / 1024);
            const totalKb = total ? Math.round(total / 1024) : Math.round((info.patchSizeBytes || 0) / 1024);
            this.onProgress({
              kind: 'app',
              percent: pct,
              downloadedBytes: loaded,
              totalBytes: total || info.patchSizeBytes || 0,
              mirrorUrl: url,
              stage: 'downloading',
              message: `正在下载更新 (${kb} KB${totalKb ? ` / ${totalKb} KB` : ''})...`,
            });
          });

          if (!entry.silent) {
            this.onProgress({
              kind: 'app',
              percent: 93,
              downloadedBytes: buf.length,
              totalBytes: buf.length,
              mirrorUrl: url,
              stage: 'verifying',
              message: '正在校验更新包签名与完整性并解包...',
            });
          }

          this.hotAppManager!.stagePatchArchive(buf, info.patchSha256!, targetVer, {
            sequence: info.sequence,
            keyId: info.keyId,
          });

          if (!entry.silent) {
            this.onProgress({
              kind: 'app',
              percent: 100,
              downloadedBytes: buf.length,
              totalBytes: buf.length,
              mirrorUrl: url,
              stage: 'staged',
              message: `新版 v${targetVer} 已就绪，正在重启生效...`,
            });
          }
          return { version: targetVer, alreadyStaged: false };
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      if (!entry.silent) {
        this.onProgress({
          kind: 'app',
          percent: 0,
          downloadedBytes: 0,
          totalBytes: 0,
          mirrorUrl: '',
          stage: 'error',
          message: `更新包下载失败：${lastErr}`,
        });
      }
      throw new Error(`无法从任何线路下载轻量更新包：${lastErr}`);
    })();

    entry.promise = run;
    this.inflightStagePromises.set(targetVer, entry);
    try {
      return await run;
    } finally {
      this.inflightStagePromises.delete(targetVer);
    }
  }

  /**
   * 流式下载已验签的完整安装包并校验 SHA-256（拒绝路径穿越、空哈希与非 full_installer 降级）
   */
  async downloadAppInstaller(expectedVersion?: string): Promise<string> {
    const info = this.lastVerifiedAppUpdate;
    if (!info || !info.hasUpdate) {
      throw new Error('缺少已验签的更新清单，请重新检查更新');
    }
    if (info.updateMode !== 'full_installer') {
      throw new Error('当前更新属于轻量热更模式，拒绝降级下载旧版完整安装包');
    }
    if (expectedVersion && info.latestVersion !== expectedVersion) {
      throw new Error(`安装包版本不一致（期望 ${expectedVersion}，已验签 ${info.latestVersion}）`);
    }
    if (!STRICT_INSTALLER_FILENAME_RE.test(info.installerFileName)) {
      throw new Error(`非法安装包文件名：${info.installerFileName}`);
    }
    if (!STRICT_SHA256_RE.test(info.sha256)) {
      throw new Error('安装包缺少有效 64 位 SHA-256，已拒绝下载');
    }

    const outDir = path.join(os.tmpdir(), 'sd-bianzhi-radar-updates');
    fs.mkdirSync(outDir, { recursive: true });
    cleanupOldTempInstallers(outDir);

    const outPath = assertPathInsideRoot(outDir, path.join(outDir, info.installerFileName));

    let lastErr = '';
    for (let idx = 0; idx < info.installerUrls.length; idx += 1) {
      const url = info.installerUrls[idx];
      let activeTmpPath = assertPathInsideRoot(
        outDir,
        path.join(outDir, `${info.installerFileName}.part.${idx}.n.${Date.now()}`)
      );
      try {
        this.onProgress({
          kind: 'app',
          percent: 1,
          downloadedBytes: 0,
          totalBytes: info.sizeBytes || 0,
          mirrorUrl: url,
          stage: 'downloading',
          message: '正在连接高速通道下载新版安装包...',
        });

        let actualSha = '';
        let totalWritten = 0;

        try {
          const streamRes = await downloadHttpsToFileNode(
            url,
            activeTmpPath,
            180000,
            MAX_INSTALLER_BYTES,
            (loaded, total) => {
              const denom = total || info.sizeBytes || 1;
              const pct = Math.min(94, Math.round((loaded / denom) * 94));
              const mb = (loaded / 1048576).toFixed(1);
              const totalMb = total ? (total / 1048576).toFixed(1) : '?';
              this.onProgress({
                kind: 'app',
                percent: pct,
                downloadedBytes: loaded,
                totalBytes: total || info.sizeBytes || 0,
                mirrorUrl: url,
                stage: 'downloading',
                message: `正在下载新版本 (${mb} MB / ${totalMb} MB)...`,
              });
            }
          );
          actualSha = streamRes.sha256;
          totalWritten = streamRes.bytes;
        } catch {
          try {
            if (fs.existsSync(activeTmpPath)) fs.unlinkSync(activeTmpPath);
          } catch {
            // ignore
          }
          // 代理环境使用独立临时文件流式写盘，杜绝 EBUSY 句柄碰撞与 220MB+ 内存峰值
          activeTmpPath = assertPathInsideRoot(
            outDir,
            path.join(outDir, `${info.installerFileName}.part.${idx}.e.${Date.now()}`)
          );
          const streamRes = await downloadHttpsToFileElectron(
            url,
            activeTmpPath,
            180000,
            MAX_INSTALLER_BYTES,
            (loaded, total) => {
              const denom = total || info.sizeBytes || 1;
              const pct = Math.min(94, Math.round((loaded / denom) * 94));
              const mb = (loaded / 1048576).toFixed(1);
              const totalMb = total ? (total / 1048576).toFixed(1) : '?';
              this.onProgress({
                kind: 'app',
                percent: pct,
                downloadedBytes: loaded,
                totalBytes: total || info.sizeBytes || 0,
                mirrorUrl: url,
                stage: 'downloading',
                message: `正在下载新版本 (${mb} MB / ${totalMb} MB)...`,
              });
            }
          );
          actualSha = streamRes.sha256;
          totalWritten = streamRes.bytes;
        }

        this.onProgress({
          kind: 'app',
          percent: 96,
          downloadedBytes: totalWritten,
          totalBytes: totalWritten,
          mirrorUrl: url,
          stage: 'verifying',
          message: '正在校验安装包完整性（SHA-256）...',
        });

        if (actualSha.toLowerCase() !== info.sha256.toLowerCase()) {
          if (fs.existsSync(activeTmpPath)) fs.unlinkSync(activeTmpPath);
          throw new Error('安装包校验失败，自动切换下一线路重试');
        }

        if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
        fs.renameSync(activeTmpPath, outPath);

        this.onProgress({
          kind: 'app',
          percent: 100,
          downloadedBytes: totalWritten,
          totalBytes: totalWritten,
          mirrorUrl: url,
          stage: 'installing',
          message: '校验完成，即将启动自动升级并重启软件...',
        });
        return outPath;
      } catch (err) {
        try {
          if (fs.existsSync(activeTmpPath)) fs.unlinkSync(activeTmpPath);
        } catch {
          // ignore
        }
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    this.onProgress({
      kind: 'app',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      mirrorUrl: '',
      stage: 'error',
      message: `下载更新包失败：${lastErr}`,
    });
    throw new Error(`无法从任何线路下载新版安装包：${lastErr}`);
  }

  /**
   * 维护者发布已签名的规则库热更新（必须开启维护者模式且本机存在 Ed25519 签名私钥）
   */
  async publishCurrentRules(
    opts: PublishRulesOptions
  ): Promise<{ version: string; sha256: string; rolloutAll: boolean }> {
    const settings = this.getSettings();
    if (!settings.maintainerMode) {
      throw new Error('仅维护者模式允许发布更新');
    }
    const privateKeyPem = loadLocalSigningPrivateKey();
    const repo = settings.updateRepo.trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new Error(`非法发布仓库格式：${repo}`);
    }
    const changelog = opts.changelog.trim() || '修复并更新全山东招聘官网规则库';
    const rolloutAll = opts.rolloutAll !== false;
    const forceUpdate = Boolean(opts.forceUpdate);

    // 先检查鉴权 Token，避免未鉴权时提前修改本地维护者草稿
    let token = settings.githubPublishToken?.trim() || '';
    if (!token) {
      try {
        const { stdout } = await execFileAsync('gh', ['auth', 'token'], { timeout: 8000 });
        token = stdout.trim();
      } catch {
        throw new Error('未检测到本机 GitHub CLI 登录态，请在设置中填写 GitHub 发布 Token 或先登录 gh');
      }
    }

    const updated = this.rulesManager.saveLocalEdit(this.rulesManager.getSources(), changelog);
    const bundleJson = JSON.stringify(updated, null, 2);
    const bundleSha = sha256Buffer(bundleJson);

    // 读取远端已有 sequence 实现单调递增
    let prevSeq = this.hotAppManager?.getTrustedRulesSequence() ?? 0;
    try {
      const prevRes = await fetch(`https://api.github.com/repos/${repo}/contents/updates/rules-manifest.json`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(15000),
      });
      if (prevRes.ok) {
        const meta = (await prevRes.json()) as { content?: string };
        if (meta.content) {
          const prev = JSON.parse(Buffer.from(meta.content, 'base64').toString('utf-8')) as { sequence?: number };
          if (typeof prev.sequence === 'number' && prev.sequence > prevSeq) {
            prevSeq = prev.sequence;
          }
        }
      }
    } catch {
      // ignore
    }

    const unsignedManifest = {
      manifestVersion: 2 as const,
      sequence: prevSeq + 1,
      version: updated.version,
      updatedAt: updated.updatedAt,
      changelog,
      minAppVersion: updated.minAppVersion || '2.0.0',
      sourceCount: updated.sources.length,
      sha256: bundleSha,
      bundlePath: 'resources/rules-bundle.json',
      rolloutAll,
      forceUpdate,
    };
    const signature = signManifestObject('rules_manifest', unsignedManifest, privateKeyPem, ACTIVE_SIGNING_KEY_ID);
    const manifest: RemoteRulesManifest = { ...unsignedManifest, signature };
    const manifestJson = JSON.stringify(manifest, null, 2);

    const putGithubFile = async (filePath: string, contentUtf8: string, commitMsg: string) => {
      const apiUrl = `https://api.github.com/repos/${repo}/contents/${filePath}`;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'QiluBianzhiRadar-Publisher/2.0',
        'Content-Type': 'application/json',
      };
      let existingSha: string | undefined;
      const getRes = await fetch(apiUrl, { headers, signal: AbortSignal.timeout(15000) });
      if (getRes.ok) {
        const meta = (await getRes.json()) as { sha?: string };
        existingSha = meta.sha;
      }

      const body = {
        message: commitMsg,
        content: Buffer.from(contentUtf8, 'utf-8').toString('base64'),
        ...(existingSha ? { sha: existingSha } : {}),
      };
      const putRes = await fetch(apiUrl, {
        method: 'PUT',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
      if (!putRes.ok) {
        const errText = await putRes.text();
        throw new Error(`推送 ${filePath} 失败 (HTTP ${putRes.status}): ${errText.slice(0, 160)}`);
      }
    };

    // 先传规则内容，再推已签名清单（防清单领先于数据）
    const tagLabel = rolloutAll ? '[全量推送]' : '[仅维护者灰度]';
    await putGithubFile(
      'resources/rules-bundle.json',
      bundleJson,
      `rules: publish v${updated.version} ${tagLabel} - ${changelog}`
    );
    await putGithubFile(
      'updates/rules-manifest.json',
      manifestJson,
      `rules-manifest: v${updated.version} ${tagLabel}`
    );

    for (const rel of ['updates/rules-manifest.json', 'resources/rules-bundle.json']) {
      try {
        await fetch(`https://purge.jsdelivr.net/gh/${repo}@main/${rel}`, {
          signal: AbortSignal.timeout(8000),
        });
      } catch {
        // ignore
      }
    }

    return { version: updated.version, sha256: bundleSha, rolloutAll };
  }

  /**
   * 维护者在软件内触发离线签名打包发布（失败自动回滚 package.json 与 rules-bundle.json 防脏写）
   */
  async publishAppUpdate(
    opts: PublishAppOptions
  ): Promise<{ version: string; rolloutAll: boolean; logTail: string }> {
    const settings = this.getSettings();
    if (!settings.maintainerMode) {
      throw new Error('仅维护者模式允许发布软件更新');
    }
    const projectRoot = (settings.projectRoot || '').trim();
    if (!projectRoot) {
      throw new Error('请先在维护者设置中填写本机开发工程目录路径');
    }
    const pkgPath = path.join(projectRoot, 'package.json');
    const releaseScript = path.join(projectRoot, 'scripts', 'release-app.mjs');
    const rulesFilePath = path.join(projectRoot, 'resources', 'rules-bundle.json');
    if (!fs.existsSync(pkgPath) || !fs.existsSync(releaseScript)) {
      throw new Error(`未在 ${projectRoot} 找到合法开发工程目录`);
    }

    const nextVer = opts.nextVersion.trim().replace(/^v/i, '');
    if (!STRICT_SEMVER_RE.test(nextVer)) {
      throw new Error('新版本号格式应为如 2.0.1（三位数字）');
    }

    const appManifestPath = path.join(projectRoot, 'updates', 'app-manifest.json');
    const rulesManifestPath = path.join(projectRoot, 'updates', 'rules-manifest.json');
    const origPkgRaw = fs.readFileSync(pkgPath, 'utf-8');
    const origRulesRaw = fs.existsSync(rulesFilePath) ? fs.readFileSync(rulesFilePath, 'utf-8') : null;
    const origAppManifestRaw = fs.existsSync(appManifestPath) ? fs.readFileSync(appManifestPath, 'utf-8') : null;
    const origRulesManifestRaw = fs.existsSync(rulesManifestPath) ? fs.readFileSync(rulesManifestPath, 'utf-8') : null;

    fs.writeFileSync(rulesFilePath, JSON.stringify(this.rulesManager.getBundle(), null, 2), 'utf-8');
    const pkg = JSON.parse(origPkgRaw) as { version: string };
    pkg.version = nextVer;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');

    const safeChangelog = (opts.changelog.trim() || `齐鲁编制雷达 v${nextVer} 升级`).replace(/[\r\n]+/g, ' ');
    const args = [
      releaseScript,
      opts.rolloutAll ? '--rollout-all' : '--canary',
      ...(opts.forceUpdate ? ['--force'] : []),
      ...(opts.includeFullInstaller ? ['--full-installer'] : []),
      `--changelog=${safeChangelog}`,
    ];

    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, {
        cwd: projectRoot,
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      const logs: string[] = [];
      child.stdout.on('data', (d: Buffer) => logs.push(d.toString('utf-8')));
      child.stderr.on('data', (d: Buffer) => logs.push(d.toString('utf-8')));
      const restoreFiles = () => {
        try {
          fs.writeFileSync(pkgPath, origPkgRaw, 'utf-8');
          if (origRulesRaw !== null) fs.writeFileSync(rulesFilePath, origRulesRaw, 'utf-8');
          if (origAppManifestRaw !== null) fs.writeFileSync(appManifestPath, origAppManifestRaw, 'utf-8');
          if (origRulesManifestRaw !== null) fs.writeFileSync(rulesManifestPath, origRulesManifestRaw, 'utf-8');
        } catch {
          // ignore
        }
      };
      child.on('error', (err) => {
        restoreFiles();
        reject(err);
      });
      child.on('close', (code) => {
        const tail = logs.join('').slice(-800);
        if (code === 0) {
          resolve({ version: nextVer, rolloutAll: opts.rolloutAll, logTail: tail });
        } else {
          restoreFiles();
          reject(new Error(`一键打包发布失败 (退出码 ${code})，已回滚本地文件：\n${tail}`));
        }
      });
    });
  }
}
