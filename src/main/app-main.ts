import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  IpcMainInvokeEvent,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import {
  AnnouncementFilter,
  AppSettings,
  AppUpdateInfo,
  ApplicationStage,
  CandidateProfile,
  ExamSchedule,
  PositionRow,
  PublishAppOptions,
  PublishRulesOptions,
  RulesUpdateInfo,
  SessionMode,
  SourceConfig,
  UiPreferences,
} from '../shared/types';
import { formatDateYmd } from '../shared/constants';
import { evaluateAnnouncementFit, hasConfiguredProfile } from '../shared/matcher';
import { TRUSTED_UPDATE_PUBLIC_KEYS, verifySignedManifest } from '../shared/update-crypto';
import { CrawlEngine } from './crawler/engine';
import {
  BinaryFetchResponse,
  decodeBodyBuffer,
  FetchResponse,
  registerElectronNetworkHooks,
} from './crawler/http-client';
import { RollingLogger } from './logger';
import { testAiConnection } from './parser/ai-enhancer';
import { probeLocalOcrCapability, registerOcrScriptPath } from './parser/local-ocr';
import { registerAttachmentWorkerPaths } from './parser/worker-client';
import { ReminderService } from './reminder-service';
import { RulesManager } from './rules-manager';
import { assertPublicHttpUrl, parseSafeExternalUrl } from './security/net-guard';
import {
  isSameUrlOrigin,
  RadarDatabase,
  sanitizeAnnouncementForTrial,
  SecretCryptoAdapter,
} from './storage/db';
import { HotAppBootTarget, HotAppManager, RUNTIME_COMPAT_VERSION } from './updater/hot-app-manager';
import { HotUpdater } from './updater/hot-updater';

export interface RuntimeLaunchContext {
  bootId: string;
  bootPhase: HotAppBootTarget['bootPhase'];
  isTrial: boolean;
  safeModeReason?: string;
  effectiveAppVersion: string;
  builtinAppVersion: string;
  runtimeCompat: number;
  isHotLoaded: boolean;
  appCodeRoot: string;
  shellAppPath: string;
  baseNodeModulesPath: string;
  workerScriptPath: string;
  ocrScriptPath: string;
  pdfjsResourcesDir: string;
  preloadPath: string;
  rendererIndexHtml: string;
  builtinRulesPath: string;
  shellBuiltinRulesPath: string;
  sqlWasmPath: string;
  userDataDir: string;
  isSmokeTest: boolean;
  isLiveCrawlTest: boolean;
  isStressTest: boolean;
  hotAppManager: HotAppManager;
  trustedUpdatePublicKeys?: Record<string, string>;
  verifySignedManifestBase?: typeof verifySignedManifest;
  confirmBootHealthy: (receivedBootId?: string) => boolean;
  markNormalShutdown: () => void;
  reportAsyncBootFailureAndRollback: (reason: string) => boolean;
}

function createElectronSecretCrypto(): SecretCryptoAdapter {
  return {
    isAvailable(): boolean {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    encrypt(plain: string): string {
      if (!plain) return '';
      if (safeStorage.isEncryptionAvailable()) {
        return `dpapi:${safeStorage.encryptString(plain).toString('base64')}`;
      }
      if (process.platform === 'win32') {
        throw new Error('Windows 系统安全加密服务（DPAPI）当前不可用，拒绝以明文方式保存敏感密钥');
      }
      return `b64:${Buffer.from(plain, 'utf-8').toString('base64')}`;
    },
    decrypt(encoded: string): string {
      if (!encoded) return '';
      if (encoded.startsWith('dpapi:')) {
        try {
          if (safeStorage.isEncryptionAvailable()) {
            return safeStorage.decryptString(Buffer.from(encoded.slice(6), 'base64'));
          }
          // OS 加密能力暂时不可用时严禁把 dpapi: 密文当明文透传出去
          return '';
        } catch {
          return '';
        }
      }
      if (encoded.startsWith('b64:')) {
        try {
          return Buffer.from(encoded.slice(4), 'base64').toString('utf-8');
        } catch {
          return '';
        }
      }
      return encoded;
    },
  };
}

export function startRadarApp(ctx: RuntimeLaunchContext): void {
  const IS_SMOKE_TEST = ctx.isSmokeTest;
  const IS_LIVE_CRAWL_TEST = ctx.isLiveCrawlTest;
  const IS_STRESS_TEST = ctx.isStressTest;
  const STARTED_HIDDEN_TO_TRAY = process.argv.includes('--hidden-to-tray');

  const logger = new RollingLogger(ctx.userDataDir, 'runtime.log');

  process.on('uncaughtException', (err) => {
    logger.error('uncaughtException', err);
  });

  process.on('unhandledRejection', (reason) => {
    logger.error('unhandledRejection', reason);
  });

  // 注册隔离附件解析子进程与 Windows 本地免费 OCR 路径
  registerAttachmentWorkerPaths({
    workerScriptPath: ctx.workerScriptPath,
    baseNodeModulesPath: ctx.baseNodeModulesPath,
    pdfjsMjsPath: path.join(ctx.pdfjsResourcesDir, 'legacy', 'build', 'pdf.mjs'),
    pdfCmapsDir: path.join(ctx.pdfjsResourcesDir, 'cmaps'),
    pdfStandardFontsDir: path.join(ctx.pdfjsResourcesDir, 'standard_fonts'),
  });
  registerOcrScriptPath(ctx.ocrScriptPath);

  let isQuitting = false;
  let shutdownPromise: Promise<void> | null = null;
  let bootConfirmed = false;
  let rollbackInFlight = false;
  let pendingInitialMaximize = false;
  let mainWindow: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let db!: RadarDatabase;
  let rulesManager!: RulesManager;
  let crawler!: CrawlEngine;
  let updater!: HotUpdater;
  let reminderService!: ReminderService;

  let fastCrawlTimer: NodeJS.Timeout | null = null;
  let fullCrawlTimer: NodeJS.Timeout | null = null;
  let autoUpdateTimer: NodeJS.Timeout | null = null;
  let reminderTimer: NodeJS.Timeout | null = null;
  let statusRecalcTimer: NodeJS.Timeout | null = null;
  let renderWatchdogTimer: NodeJS.Timeout | null = null;
  let windowBoundsTimer: NodeJS.Timeout | null = null;
  let lastUpdateCheckAt = 0;

  const activeSpaWindows = new Set<BrowserWindow>();
  let spaInFlight = 0;
  const spaWaitQueue: Array<() => void> = [];

  async function acquireSpaSlot(): Promise<void> {
    if (spaInFlight < 2) {
      spaInFlight += 1;
      return;
    }
    await new Promise<void>((resolve) => spaWaitQueue.push(resolve));
  }

  function releaseSpaSlot(): void {
    // 若有等待者直接交接槽位而不先递减，彻底消灭微任务窗口导致的并发超限竞态
    const next = spaWaitQueue.shift();
    if (next) {
      next();
      return;
    }
    spaInFlight = Math.max(0, spaInFlight - 1);
  }

  function clearAllTimers(): void {
    if (fastCrawlTimer) clearInterval(fastCrawlTimer);
    if (fullCrawlTimer) clearInterval(fullCrawlTimer);
    if (autoUpdateTimer) clearInterval(autoUpdateTimer);
    if (reminderTimer) clearInterval(reminderTimer);
    if (statusRecalcTimer) clearInterval(statusRecalcTimer);
    if (renderWatchdogTimer) clearTimeout(renderWatchdogTimer);
    if (windowBoundsTimer) clearTimeout(windowBoundsTimer);
    fastCrawlTimer = null;
    fullCrawlTimer = null;
    autoUpdateTimer = null;
    reminderTimer = null;
    statusRecalcTimer = null;
    renderWatchdogTimer = null;
    windowBoundsTimer = null;
  }

  /**
   * 统一优雅关闭流程（覆盖热更重启、安装包启动、托盘彻底退出、before-quit 与 Windows 关机 B05）
   */
  async function gracefulShutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise;
    isQuitting = true;
    shutdownPromise = (async () => {
      clearAllTimers();
      try {
        if (crawler) {
          await Promise.race([
            crawler.waitForIdle(),
            new Promise((r) => setTimeout(r, 2500)),
          ]);
        }
      } catch {
        // ignore
      }
      for (const win of [...activeSpaWindows]) {
        try {
          if (!win.isDestroyed()) win.destroy();
        } catch {
          // ignore
        }
      }
      activeSpaWindows.clear();
      try {
        if (db) await db.flushAndCloseAsync();
      } catch (e) {
        logger.error('shutdown.db', e);
      }
      try {
        ctx.markNormalShutdown();
      } catch {
        // ignore
      }
      try {
        if (tray && !tray.isDestroyed()) tray.destroy();
        tray = null;
      } catch {
        // ignore
      }
    })();
    return shutdownPromise;
  }

  function sendToRenderer(channel: string, payload: unknown): void {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  }

  function restoreAndFocusMainWindow(): void {
    if (isQuitting) return;
    if (!mainWindow || mainWindow.isDestroyed()) {
      void createMainWindow(false);
      return;
    }
    if (!mainWindow.isVisible()) mainWindow.show();
    if (pendingInitialMaximize) {
      pendingInitialMaximize = false;
      if (!mainWindow.isMaximized()) mainWindow.maximize();
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }

  function showClickableNotification(title: string, body: string, announcementId?: string): void {
    if (IS_SMOKE_TEST || IS_LIVE_CRAWL_TEST || IS_STRESS_TEST) return;
    if (!Notification.isSupported()) return;
    try {
      const n = new Notification({ title, body });
      n.on('click', () => {
        restoreAndFocusMainWindow();
        if (announcementId) {
          sendToRenderer('app:open-announcement', { announcementId });
        }
      });
      n.show();
    } catch (e) {
      logger.warn('notification', e);
    }
  }

  function resolveTrayIconPath(): string | null {
    const candidates = [
      path.join(process.resourcesPath || '', 'icon.png'),
      path.join(ctx.shellAppPath, 'build', 'icon.png'),
      path.join(ctx.appCodeRoot, 'build', 'icon.png'),
    ];
    return candidates.find((p) => p && fs.existsSync(p)) || null;
  }

  function ensureSystemTray(): void {
    if (IS_SMOKE_TEST || IS_LIVE_CRAWL_TEST || IS_STRESS_TEST) return;
    if (tray && !tray.isDestroyed()) return;
    try {
      const iconPath = resolveTrayIconPath();
      const img = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
      tray = new Tray(img.isEmpty() ? img : img.resize({ width: 16, height: 16 }));
      tray.setToolTip(`齐鲁编制雷达 v${ctx.effectiveAppVersion}（后台守护中）`);
      const menu = Menu.buildFromTemplate([
        {
          label: '打开齐鲁编制雷达',
          click: () => restoreAndFocusMainWindow(),
        },
        {
          label: '立即极速刷新',
          click: () => {
            if (!crawler.getProgress().running) {
              void crawler.run({ mode: 'fast' });
            }
            restoreAndFocusMainWindow();
          },
        },
        { type: 'separator' },
        {
          label: '彻底退出',
          click: () => {
            void gracefulShutdown().then(() => app.exit(0));
          },
        },
      ]);
      tray.setContextMenu(menu);
      tray.on('click', () => restoreAndFocusMainWindow());
      tray.on('double-click', () => restoreAndFocusMainWindow());
    } catch (e) {
      logger.warn('tray.init', e);
    }
  }

  function syncLaunchAtStartup(enabled: boolean): void {
    if (IS_SMOKE_TEST || IS_LIVE_CRAWL_TEST || IS_STRESS_TEST || !app.isPackaged) return;
    try {
      app.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        args: enabled ? ['--hidden-to-tray'] : [],
      });
    } catch (e) {
      logger.warn('loginItem', e);
    }
  }

  /**
   * 注册硬化后的 Electron 网络回退与隐身 SPA 渲染器（零 unhandledRejection、并发<=2、SSRF/权限隔离）
   */
  function setupElectronCrawlerHooks(): void {
    const MAX_ELECTRON_REDIRECTS = 5;
    let spaWebRequestHooked = false;

    const netFallback = (url: string, timeoutMs: number, redirectDepth = 0): Promise<FetchResponse> => {
      const t0 = Date.now();
      return new Promise<FetchResponse>((resolve, reject) => {
        try {
          assertPublicHttpUrl(url, false);
        } catch (e) {
          reject(e);
          return;
        }
        let settled = false;
        const done = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };

        let req: Electron.ClientRequest;
        try {
          req = net.request({ method: 'GET', url, redirect: 'manual' });
        } catch (e) {
          reject(e);
          return;
        }

        const timer = setTimeout(() => {
          try {
            req.abort();
          } catch {
            // ignore
          }
          done(() => reject(new Error(`Electron 请求超时 (${timeoutMs}ms)`)));
        }, timeoutMs);

        req.setHeader(
          'User-Agent',
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
        );
        req.setHeader('Accept-Language', 'zh-CN,zh;q=0.9');

        const followNextHop = (rawTarget: string) => {
          if (redirectDepth >= MAX_ELECTRON_REDIRECTS) {
            done(() => reject(new Error('重定向次数过多')));
            return;
          }
          let nextUrl: string;
          try {
            nextUrl = new URL(rawTarget, url).toString();
            assertPublicHttpUrl(nextUrl, false);
          } catch (e) {
            try {
              req.abort();
            } catch {
              // ignore
            }
            done(() => reject(e instanceof Error ? e : new Error('阻止不安全的重定向目标')));
            return;
          }
          const remainingMs = Math.max(1500, timeoutMs - (Date.now() - t0));
          done(() => {
            try {
              req.abort();
            } catch {
              // ignore
            }
            netFallback(nextUrl, remainingMs, redirectDepth + 1).then(resolve, reject);
          });
        };

        req.on('redirect', (_statusCode, _method, redirectUrl) => {
          if (redirectUrl) followNextHop(redirectUrl);
        });

        req.on('response', (response) => {
          const status = response.statusCode || 0;
          const headers: Record<string, string> = {};
          try {
            for (const [k, v] of Object.entries(response.headers || {})) {
              headers[k.toLowerCase()] = Array.isArray(v) ? v.join('; ') : String(v ?? '');
            }
          } catch {
            // ignore malformed headers
          }

          if (status >= 300 && status < 400 && headers.location) {
            response.on('data', () => {});
            followNextHop(headers.location);
            return;
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;
          const MAX_BYTES = 2 * 1024 * 1024;
          response.on('data', (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_BYTES) {
              try {
                req.abort();
              } catch {
                // ignore
              }
              const buf = Buffer.concat(chunks);
              const body = decodeBodyBuffer(buf, headers['content-type'] || '', 'auto');
              done(() =>
                resolve({
                  status,
                  finalUrl: url,
                  body,
                  headers,
                  latencyMs: Date.now() - t0,
                })
              );
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => {
            const buf = Buffer.concat(chunks);
            const body = decodeBodyBuffer(buf, headers['content-type'] || '', 'auto');
            done(() =>
              resolve({
                status,
                finalUrl: url,
                body,
                headers,
                latencyMs: Date.now() - t0,
              })
            );
          });
          response.on('error', (err) => done(() => reject(err)));
        });

        req.on('error', (err) => done(() => reject(err)));
        try {
          req.end();
        } catch (e) {
          done(() => reject(e));
        }
      });
    };

    // 单 Promise 严格封装的隐身 SPA 渲染器：彻底消灭 SPA 渲染超时 unhandledRejection（P1-1 / P1-4）并拦截全部子资源 SSRF
    const spaRenderer = async (
      url: string,
      timeoutMs: number,
      allowInsecureCert = false
    ): Promise<FetchResponse> => {
      assertPublicHttpUrl(url, false);
      if (isQuitting) throw new Error('应用正在退出');
      await acquireSpaSlot();
      const t0 = Date.now();
      const spaSession = session.fromPartition('ephemeral-spa', { cache: false });
      spaSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
      if (!spaWebRequestHooked) {
        spaWebRequestHooked = true;
        spaSession.webRequest.onBeforeRequest((details, cb) => {
          const reqUrl = details.url || '';
          if (reqUrl === 'about:blank' || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
            cb({ cancel: false });
            return;
          }
          cb({ cancel: !parseSafeExternalUrl(reqUrl) });
        });
      }

      const win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 800,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          images: false,
          session: spaSession,
        },
      });
      activeSpaWindows.add(win);
      win.webContents.setAudioMuted(true);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

      let targetHost = '';
      try {
        targetHost = new URL(url).hostname.toLowerCase();
      } catch {
        targetHost = '';
      }

      const blockedByPolicyRef = { blocked: false, reason: '' };
      win.webContents.on('will-navigate', (ev, navUrl) => {
        if (!parseSafeExternalUrl(navUrl)) {
          blockedByPolicyRef.blocked = true;
          blockedByPolicyRef.reason = `安全策略拦截不安全导航: ${navUrl.slice(0, 80)}`;
          ev.preventDefault();
        }
      });
      win.webContents.on('will-redirect', (ev, navUrl) => {
        if (!parseSafeExternalUrl(navUrl)) {
          blockedByPolicyRef.blocked = true;
          blockedByPolicyRef.reason = `安全策略拦截不安全重定向: ${navUrl.slice(0, 80)}`;
          ev.preventDefault();
        }
      });

      if (allowInsecureCert && targetHost) {
        win.webContents.on('certificate-error', (ev, reqUrl, _err, _cert, cb) => {
          try {
            if (new URL(reqUrl).hostname.toLowerCase() === targetHost) {
              ev.preventDefault();
              cb(true);
              return;
            }
          } catch {
            // fall through
          }
          cb(false);
        });
      }

      try {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          let settlePoll: NodeJS.Timeout | null = null;
          const onDidFailLoad = (_e: Electron.Event, code: number, desc: string, _val: string, isMainFrame: boolean) => {
            if (!isMainFrame) return;
            if (code === -3) {
              if (blockedByPolicyRef.blocked) {
                finish(new Error(blockedByPolicyRef.reason || '安全策略拦截重定向'));
              }
              return;
            }
            finish(new Error(`SPA 加载失败 (${code}): ${desc}`));
          };
          const finish = (err?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(hardTimer);
            if (settlePoll) clearTimeout(settlePoll);
            try {
              if (!win.isDestroyed()) win.webContents.removeListener('did-fail-load', onDidFailLoad);
            } catch {
              // ignore
            }
            if (err) reject(err);
            else resolve();
          };

          const hardTimer = setTimeout(() => {
            finish(new Error(`SPA 渲染超时 (${timeoutMs}ms)`));
          }, timeoutMs);

          win.webContents.once('did-finish-load', () => {
            // 智能 DOM 稳定轮询（最多 3.2s，连续两次锚点数稳定且有正文立即返回，替代盲睡 2200ms）
            let prevScore = -1;
            let ticks = 0;
            const pollDom = () => {
              if (settled || win.isDestroyed()) return;
              ticks += 1;
              win.webContents
                .executeJavaScript(
                  '(() => ({ a: document.querySelectorAll("a[href]").length, t: (document.body?.innerText || "").length }))()'
                )
                .then((metrics: { a: number; t: number }) => {
                  if (settled) return;
                  const score = (metrics?.a || 0) * 10 + Math.min(2000, metrics?.t || 0);
                  if ((score > 200 && score === prevScore && ticks >= 2) || ticks >= 9) {
                    finish();
                  } else {
                    prevScore = score;
                    settlePoll = setTimeout(pollDom, 350);
                  }
                })
                .catch(() => {
                  if (!settled) finish();
                });
            };
            settlePoll = setTimeout(pollDom, 450);
          });

          win.webContents.on('did-fail-load', onDidFailLoad);

          win.webContents.once('render-process-gone', (_e, details) => {
            finish(new Error(`SPA 渲染进程异常退出 (${details.reason})`));
          });

          win.loadURL(url).catch((e) => {
            const msg = e instanceof Error ? e.message : String(e);
            if (blockedByPolicyRef.blocked) {
              finish(new Error(blockedByPolicyRef.reason || '安全策略拦截重定向'));
            } else if (!/ERR_ABORTED/i.test(msg)) {
              finish(new Error(`SPA 导航失败: ${msg}`));
            }
          });
        });

        if (win.isDestroyed()) throw new Error('SPA 窗口已销毁');
        const html = (await win.webContents.executeJavaScript(
          'document.documentElement ? document.documentElement.outerHTML : ""'
        )) as string;
        return {
          status: 200,
          finalUrl: win.webContents.getURL() || url,
          body: html || '',
          headers: {},
          latencyMs: Date.now() - t0,
        };
      } finally {
        activeSpaWindows.delete(win);
        try {
          if (!win.isDestroyed()) win.destroy();
        } catch {
          // ignore
        }
        releaseSpaSlot();
      }
    };

    const binaryFallback = (
      url: string,
      timeoutMs: number,
      maxBytes: number,
      referer?: string,
      redirectDepth = 0
    ): Promise<BinaryFetchResponse> => {
      const t0 = Date.now();
      return new Promise<BinaryFetchResponse>((resolve, reject) => {
        try {
          assertPublicHttpUrl(url, false);
        } catch (e) {
          reject(e);
          return;
        }
        let settled = false;
        const done = (fn: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };
        let req: Electron.ClientRequest;
        try {
          req = net.request({ method: 'GET', url, redirect: 'manual' });
        } catch (e) {
          reject(e);
          return;
        }
        const timer = setTimeout(() => {
          try {
            req.abort();
          } catch {
            // ignore
          }
          done(() => reject(new Error(`附件下载超时 (${timeoutMs}ms)`)));
        }, timeoutMs);
        req.setHeader(
          'User-Agent',
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
        );
        if (referer) req.setHeader('Referer', referer);

        const followBinaryHop = (rawTarget: string) => {
          if (redirectDepth >= MAX_ELECTRON_REDIRECTS) {
            done(() => reject(new Error('附件重定向次数过多')));
            return;
          }
          let nextUrl: string;
          try {
            nextUrl = new URL(rawTarget, url).toString();
            assertPublicHttpUrl(nextUrl, false);
          } catch (e) {
            try {
              req.abort();
            } catch {
              // ignore
            }
            done(() => reject(e instanceof Error ? e : new Error('阻止不安全的附件重定向')));
            return;
          }
          const remainingMs = Math.max(1500, timeoutMs - (Date.now() - t0));
          done(() => {
            try {
              req.abort();
            } catch {
              // ignore
            }
            binaryFallback(nextUrl, remainingMs, maxBytes, referer, redirectDepth + 1).then(resolve, reject);
          });
        };

        req.on('redirect', (_s, _m, rUrl) => {
          if (rUrl) followBinaryHop(rUrl);
        });
        req.on('response', (response) => {
          const status = response.statusCode || 0;
          const headers: Record<string, string> = {};
          try {
            for (const [k, v] of Object.entries(response.headers || {})) {
              headers[k.toLowerCase()] = Array.isArray(v) ? v.join('; ') : String(v ?? '');
            }
          } catch {
            // ignore
          }
          if (status >= 300 && status < 400 && headers.location) {
            response.on('data', () => {});
            followBinaryHop(headers.location);
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          response.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              try {
                req.abort();
              } catch {
                // ignore
              }
              done(() => reject(new Error('附件超出安全解析大小上限')));
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => {
            done(() =>
              resolve({
                status,
                finalUrl: url,
                buffer: Buffer.concat(chunks),
                headers,
                latencyMs: Date.now() - t0,
              })
            );
          });
          response.on('error', (err) => done(() => reject(err)));
        });
        req.on('error', (err) => done(() => reject(err)));
        try {
          req.end();
        } catch (e) {
          done(() => reject(e));
        }
      });
    };

    registerElectronNetworkHooks({ netFallback, spaRenderer, binaryFallback });
  }

  function scheduleBackgroundTasks(): void {
    if (fastCrawlTimer) clearInterval(fastCrawlTimer);
    if (fullCrawlTimer) clearInterval(fullCrawlTimer);
    if (autoUpdateTimer) clearInterval(autoUpdateTimer);
    if (reminderTimer) clearInterval(reminderTimer);
    if (statusRecalcTimer) clearInterval(statusRecalcTimer);

    const settings = db.getSettings();
    syncLaunchAtStartup(Boolean(settings.launchAtStartup));

    // 1. 定时极速巡检（默认 4 小时）：仅当发现匹配个人条件的新公告时推送桌面提醒（M04）
    if (settings.autoCrawlIntervalHours > 0) {
      fastCrawlTimer = setInterval(() => {
        if (!crawler.getProgress().running && !isQuitting) {
          crawler
            .run({ mode: 'fast' })
            .then((prog) => {
              const curSettings = db.getSettings();
              const matchedNew = prog.matchedNewFound ?? prog.newFound;
              if (curSettings.notifyOnUrgentOrNew && matchedNew > 0) {
                showClickableNotification(
                  '齐鲁编制雷达发现新匹配机会',
                  `本次后台巡检新发现 ${matchedNew} 条符合关注条件的新招聘公告，点击查看！`
                );
              }
            })
            .catch((e) => logger.warn('autoCrawl.fast', e));
        }
      }, Math.max(1, settings.autoCrawlIntervalHours) * 3600 * 1000);

      // 2. 每 24 小时后台低速全量巡检（保护长尾区县源，不抢带宽）
      fullCrawlTimer = setInterval(() => {
        if (!crawler.getProgress().running && !isQuitting) {
          void crawler.run({ mode: 'full' }).catch((e) => logger.warn('autoCrawl.full', e));
        }
      }, 24 * 3600 * 1000);
    }

    // 3. 每 15 分钟检查报考日程提醒（24h/6h报名截止、12h缴费截止、准考证当日、笔面试前1天）
    reminderTimer = setInterval(() => {
      if (!isQuitting) reminderService.checkAndNotify();
    }, 15 * 60 * 1000);

    // 4. 每 10 分钟本地重算公告报名截止状态，防止跨点卡在“正在报名”
    statusRecalcTimer = setInterval(() => {
      if (!isQuitting) {
        db.recalculateAllStatuses();
        sendToRenderer('data:updated', {});
      }
    }, 10 * 60 * 1000);

    // 5. 每 30 分钟静默检查已签名规则与软件更新
    autoUpdateTimer = setInterval(() => {
      void silentCheckUpdatesAndPrompt();
    }, 30 * 60 * 1000);
  }

  async function checkUpdatesWithSilentPrestage(force = false): Promise<{
    rulesUpdate: RulesUpdateInfo | null;
    rulesError: string | null;
    appUpdate: AppUpdateInfo | null;
    appError: string | null;
  }> {
    const now = Date.now();
    if (!force && now - lastUpdateCheckAt < 60_000) {
      return { rulesUpdate: null, rulesError: null, appUpdate: null, appError: null };
    }
    lastUpdateCheckAt = now;

    const [rulesRes, appRes] = await Promise.allSettled([
      updater.checkRulesUpdate(),
      updater.checkAppUpdate(),
    ]);
    const rulesUpdate = rulesRes.status === 'fulfilled' ? rulesRes.value : null;
    const rulesError = rulesRes.status === 'rejected' ? String(rulesRes.reason) : null;
    let appUpdate = appRes.status === 'fulfilled' ? appRes.value : null;
    const appError = appRes.status === 'rejected' ? String(appRes.reason) : null;

    if (appUpdate?.hasUpdate && appUpdate.updateMode === 'hot_patch' && !appUpdate.stagedReady) {
      try {
        await updater.stageHotPatch(appUpdate.latestVersion, true);
        appUpdate = { ...appUpdate, stagedReady: true };
      } catch (e) {
        logger.warn('updater.prestage', e);
      }
    }

    return { rulesUpdate, rulesError, appUpdate, appError };
  }

  async function silentCheckUpdatesAndPrompt(): Promise<void> {
    try {
      const res = await checkUpdatesWithSilentPrestage(false);
      const rulesUpdate = res.rulesUpdate?.hasUpdate ? res.rulesUpdate : null;
      const appUpdate = res.appUpdate?.hasUpdate ? res.appUpdate : null;
      if (rulesUpdate || appUpdate) {
        sendToRenderer('updater:available', { rulesUpdate, appUpdate });
      }
    } catch {
      // quiet
    }
  }

  function assertNotTrialWrite(sessionMode?: SessionMode): void {
    if (sessionMode === 'trial') {
      throw new Error('当前处于临时试算模式，不能修改本人收藏、进度或备注；切回“本人档案”即可操作');
    }
  }

  /**
   * P0-01：主进程统一校验试算档案上下文，失效/缺失时明确拒绝，严禁静默回退到本人档案
   */
  function resolveStrictTrialPreset(opts?: {
    sessionMode?: SessionMode;
    trialProfileId?: string | null;
  }) {
    if (opts?.sessionMode !== 'trial') return null;
    const id = (opts.trialProfileId || '').trim();
    if (!id) {
      throw new Error('试算上下文缺少亲友档案编号，已拒绝回退至本人档案');
    }
    const preset = db.getTrialProfileById(id);
    if (!preset) {
      throw new Error('当前亲友试算档案已失效或被删除，请重新选择或切回本人档案');
    }
    return preset;
  }

  function assertMaintainerEnabled(): void {
    if (!db.getSettings().maintainerMode) {
      throw new Error('该操作仅限维护者模式使用');
    }
  }

  function assertDbWritable(): void {
    if (!db.isWritable()) {
      throw new Error('数据库当前处于只读恢复模式，无法写入更改；请先恢复备份后再试');
    }
  }

  function getTrustedDevServerUrl(): string | null {
    if (app.isPackaged) return null;
    const raw = process.env.VITE_DEV_SERVER_URL;
    if (!raw) return null;
    try {
      const u = new URL(raw);
      const h = u.hostname.toLowerCase();
      if ((u.protocol === 'http:' || u.protocol === 'https:') && (h === 'localhost' || h === '127.0.0.1' || h === '[::1]')) {
        return u.toString();
      }
    } catch {
      // ignore invalid dev URL
    }
    return null;
  }

  function isTrustedAppFrameUrl(rawUrl: string): boolean {
    if (!rawUrl) return false;
    const devUrl = getTrustedDevServerUrl();
    if (devUrl) {
      try {
        return new URL(rawUrl).origin === new URL(devUrl).origin;
      } catch {
        return false;
      }
    }
    try {
      const expected = pathToFileURL(path.resolve(ctx.rendererIndexHtml)).href.toLowerCase();
      const actual = new URL(rawUrl);
      if (actual.protocol !== 'file:') return false;
      const actualBase = `${actual.origin}${actual.pathname}`.toLowerCase();
      const expectedParsed = new URL(expected);
      const expectedBase = `${expectedParsed.origin}${expectedParsed.pathname}`.toLowerCase();
      return actualBase === expectedBase;
    } catch {
      return false;
    }
  }

  function assertTrustedIpcSender(event: IpcMainInvokeEvent): void {
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new Error('主窗口不可用，已拒绝 IPC 调用');
    }
    if (event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('安全策略拒绝非主窗口主框架的 IPC 调用');
    }
    const frameUrl = event.senderFrame?.url || '';
    if (!isTrustedAppFrameUrl(frameUrl)) {
      logger.warn('ipc.untrusted_sender', frameUrl);
      throw new Error('安全策略拒绝不受信任来源的 IPC 调用');
    }
  }

  function registerIpcHandlers(): void {
    const handleIpc = (
      channel: string,
      handler: (event: IpcMainInvokeEvent, ...args: any[]) => unknown
    ): void => {
      ipcMain.handle(channel, (event, ...args) => {
        assertTrustedIpcSender(event);
        return handler(event, ...args);
      });
    };

    handleIpc('app:set-theme-overlay', (_ev, isDark: boolean, themeMode?: 'light' | 'system' | 'dark') => {
      try {
        if (themeMode === 'light' || themeMode === 'system' || themeMode === 'dark') {
          nativeTheme.themeSource = themeMode;
        } else {
          nativeTheme.themeSource = Boolean(isDark) ? 'dark' : 'light';
        }
      } catch {
        // ignore
      }
      const dark = themeMode === 'system' ? nativeTheme.shouldUseDarkColors : Boolean(isDark);
      if (mainWindow && !mainWindow.isDestroyed()) {
        try {
          mainWindow.setBackgroundColor(dark ? '#0B1220' : '#F3F5F8');
          if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
            mainWindow.setTitleBarOverlay({
              color: dark ? '#0B1220' : '#F3F5F8',
              symbolColor: dark ? '#CBD5E1' : '#475569',
              height: 40,
            });
          }
        } catch {
          // ignore unsupported platform overlay
        }
      }
      return dark;
    });

    handleIpc('app:get-meta', () => ({
      bootId: ctx.bootId,
      bootPhase: ctx.bootPhase,
      isTrial: ctx.isTrial,
      safeModeReason: ctx.safeModeReason || '',
      dbRecoveryMode: db.recoveryMode,
      dbRecoveryReason: db.recoveryMessage,
      appVersion: ctx.effectiveAppVersion,
      builtinAppVersion: ctx.builtinAppVersion,
      isHotLoaded: ctx.isHotLoaded,
      runtimeCompat: ctx.runtimeCompat,
      rulesVersion: rulesManager.getVersion(),
      rulesTrack: rulesManager.getActiveTrack(),
      rulesUpdatedAt: rulesManager.getBundle().updatedAt,
      rulesChangelog: rulesManager.getBundle().changelog,
      userDataDir: ctx.userDataDir,
    }));

    // Stage 2 渲染健康确认（P0-04：先严格核验 bootId 并确认热更管理器接受，再停止看门狗）
    handleIpc('app:confirm-rendered', (event, receivedBootId?: string) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      if (event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
        return false;
      }
      const cleanId = typeof receivedBootId === 'string' ? receivedBootId.trim() : '';
      if (!cleanId || cleanId !== ctx.bootId) {
        return false;
      }
      const accepted = ctx.confirmBootHealthy(cleanId);
      if (accepted) {
        bootConfirmed = true;
        if (renderWatchdogTimer) {
          clearTimeout(renderWatchdogTimer);
          renderWatchdogTimer = null;
        }
      }
      return accepted;
    });

    handleIpc('app:quit-completely', async () => {
      await gracefulShutdown();
      app.exit(0);
      return true;
    });

    handleIpc('announcements:query', (_, filter: AnnouncementFilter) => {
      return db.queryAnnouncements({ ...filter, lightweight: filter.lightweight !== false });
    });

    handleIpc(
      'announcements:get-detail',
      (_, id: string, opts?: { sessionMode?: SessionMode; trialProfileId?: string }) => {
        const trialPreset = resolveStrictTrialPreset(opts);
        const ann = db.getAnnouncementById(id);
        if (!ann) return null;
        if (trialPreset) {
          return sanitizeAnnouncementForTrial(ann);
        }
        return ann;
      }
    );

    handleIpc('announcements:stats', () => db.getStats(rulesManager.getSources()));

    handleIpc(
      'announcements:global-fit-stats',
      (_, opts?: { sessionMode?: SessionMode; trialProfileId?: string }) => {
        const trialPreset = resolveStrictTrialPreset(opts);
        if (trialPreset) {
          return db.getGlobalFitStats(trialPreset.profile);
        }
        return db.getGlobalFitStats();
      }
    );

    handleIpc(
      'announcements:update-state',
      async (
        _,
        id: string,
        patch: { isBookmarked?: boolean; isRead?: boolean; isApplied?: boolean; userNote?: string },
        sessionMode?: SessionMode
      ) => {
        assertNotTrialWrite(sessionMode);
        if (!db.isWritable()) {
          return { ok: false, persistedRevision: 0 };
        }
        const rev = db.updateUserState(id, patch);
        // 高价值写入（备注/收藏/已报名）真实等待落盘完成后才回传成功（B05）
        if (
          patch.userNote !== undefined ||
          patch.isBookmarked !== undefined ||
          patch.isApplied !== undefined
        ) {
          await db.waitForPersisted(rev);
        }
        return { ok: true, persistedRevision: rev };
      }
    );

    handleIpc('announcements:mark-all-read', async (_, sessionMode?: SessionMode) => {
      assertNotTrialWrite(sessionMode);
      if (!db.isWritable()) return { ok: false };
      const rev = db.markAllVisibleRead();
      await db.waitForPersisted(rev);
      return { ok: true };
    });

    handleIpc(
      'announcements:export-excel',
      async (_, filter: AnnouncementFilter, onlyQualified = false, selectedIds?: string[]) => {
        const trialPreset = resolveStrictTrialPreset({
          sessionMode: filter.sessionMode,
          trialProfileId: filter.trialProfileId,
        });
        const activeProfile = trialPreset ? trialPreset.profile : db.getCandidateProfile();
        const profileActive = hasConfiguredProfile(activeProfile);

        let list;
        if (Array.isArray(selectedIds) && selectedIds.length > 0) {
          // 显式指定 ID 时直查单条（兼容已隐藏的收藏/跟踪公告，不再经过 tab='all' 被误过滤成 0 行）
          list = selectedIds
            .map((id) => {
              const raw = db.getAnnouncementById(id);
              if (!raw) return null;
              const projected = trialPreset ? sanitizeAnnouncementForTrial(raw) : raw;
              if (profileActive) {
                const { positionResults: _omit, ...summary } = evaluateAnnouncementFit(projected, activeProfile);
                projected.listMatchSummary = summary;
              }
              return projected;
            })
            .filter((a): a is NonNullable<typeof a> => Boolean(a));
        } else {
          list = db.queryAnnouncements({ ...filter, lightweight: false }, activeProfile);
          const effectiveFitMode = filter.fitMode ?? (onlyQualified ? 'qualified' : 'all');
          if (profileActive && filter.tab !== 'saved' && effectiveFitMode !== 'all') {
            list = list.filter((a) => {
              const st = a.listMatchSummary?.eligibilityStatus;
              const isOut = st === 'ineligible' || st === 'low_fit';
              return effectiveFitMode === 'filtered' ? isOut : !isOut;
            });
          }
        }
        const safeTrialLabel = trialPreset
          ? trialPreset.label.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 32)
          : '';
        const { canceled, filePath } = await dialog.showSaveDialog({
          title: '导出山东在报编制岗位表',
          defaultPath: `齐鲁编制雷达-${safeTrialLabel ? `试算-${safeTrialLabel}-` : ''}${formatDateYmd()}.xlsx`,
          filters: [{ name: 'Excel 表格', extensions: ['xlsx'] }],
        });
        if (canceled || !filePath) return { canceled: true };
        db.exportToExcel(list, filePath, activeProfile, trialPreset ? { trialLabel: trialPreset.label } : undefined);
        shell.showItemInFolder(filePath);
        return { canceled: false, filePath, count: list.length };
      }
    );

    // 报考进度状态机、单行岗位收藏与日历（H10）
    handleIpc('tracker:list', () => db.listApplicationTrackers());
    handleIpc(
      'tracker:upsert',
      async (
        _,
        announcementId: string,
        patch: { stage?: ApplicationStage | null; manualSchedule?: ExamSchedule },
        sessionMode?: SessionMode
      ) => {
        assertNotTrialWrite(sessionMode);
        assertDbWritable();
        const { record, rev } = db.upsertApplicationTracker(announcementId, patch);
        await db.waitForPersisted(rev);
        sendToRenderer('data:updated', {});
        return record;
      }
    );

    handleIpc('saved-positions:list', (_, announcementId?: string) =>
      db.listSavedPositions(announcementId)
    );
    handleIpc(
      'saved-positions:toggle',
      async (_, announcementId: string, position: PositionRow, note?: string, sessionMode?: SessionMode) => {
        assertNotTrialWrite(sessionMode);
        assertDbWritable();
        const res = db.toggleSavedPosition(announcementId, position, note || '');
        await db.waitForPersisted(res.rev);
        sendToRenderer('data:updated', {});
        return { saved: res.saved, record: res.record };
      }
    );
    handleIpc(
      'saved-positions:update-note',
      async (_, savedPosId: string, note: string, sessionMode?: SessionMode) => {
        assertNotTrialWrite(sessionMode);
        assertDbWritable();
        const rev = db.updateSavedPositionNote(savedPosId, note);
        await db.waitForPersisted(rev);
        return { ok: true };
      }
    );

    handleIpc('calendar:events', () => db.getCalendarEvents());

    // 本人档案 & 亲友临时试算画像（D4 / H09）
    handleIpc('profile:get', () => db.getCandidateProfile());
    handleIpc('profile:save', async (_, patch: Partial<CandidateProfile>) => {
      assertDbWritable();
      const saved = db.saveCandidateProfile(patch);
      await db.waitForPersisted();
      return saved;
    });

    handleIpc('trial-profiles:list', () => db.listTrialProfiles());
    handleIpc(
      'trial-profiles:save',
      async (_, preset: { id?: string; label: string; profile: CandidateProfile }) => {
        assertDbWritable();
        const res = db.saveTrialProfile(preset);
        await db.waitForPersisted(res.rev);
        return { preset: res.preset, list: res.list };
      }
    );
    handleIpc('trial-profiles:delete', async (_, id: string) => {
      assertDbWritable();
      const res = db.deleteTrialProfile(id);
      await db.waitForPersisted(res.rev);
      return res.list;
    });

    // 后台岗位表自动拆解、本地免费 OCR 与 AI 复核
    handleIpc('enrich:start', async (_, limit?: number) => {
      void crawler.enrichPendingAnnouncements({ limit: limit ?? 150 }).catch((err) => logger.error('enrich.run', err));
      return crawler.getEnrichProgress();
    });
    handleIpc('enrich:cancel', () => {
      crawler.cancelEnrich();
      return crawler.getEnrichProgress();
    });
    handleIpc('enrich:progress', () => crawler.getEnrichProgress());
    handleIpc(
      'enrich:single',
      async (_, id: string, opts?: { sessionMode?: SessionMode; trialProfileId?: string }) => {
        const trialPreset = resolveStrictTrialPreset(opts);
        const updated = await crawler.enrichSingleAnnouncement(id);
        if (!updated) return null;
        return trialPreset ? sanitizeAnnouncementForTrial(updated) : updated;
      }
    );

    handleIpc('ocr:probe', async (_, forceReprobe = false) => {
      return probeLocalOcrCapability(Boolean(forceReprobe));
    });
    handleIpc(
      'ocr:run',
      async (_, announcementId: string, opts?: { sessionMode?: SessionMode; trialProfileId?: string }) => {
        const trialPreset = resolveStrictTrialPreset(opts);
        const res = await crawler.runLocalOcrForAnnouncement(announcementId);
        if (trialPreset && res.announcement) {
          return { ...res, announcement: sanitizeAnnouncementForTrial(res.announcement) };
        }
        return res;
      }
    );

    handleIpc(
      'ai:review-eligibility',
      async (_, id: string, opts?: { sessionMode?: SessionMode; trialProfileId?: string }) => {
        const trialPreset = resolveStrictTrialPreset(opts);
        if (trialPreset) {
          return crawler.reviewAnnouncementWithAI(id, { profileOverride: trialPreset.profile, persist: false });
        }
        return crawler.reviewAnnouncementWithAI(id, { persist: true });
      }
    );

    handleIpc(
      'ai:test-connection',
      async (_, params: { baseUrl?: string; apiKey?: string; model?: string }) => {
        const cur = db.getSettings();
        const baseUrl = (params.baseUrl ?? cur.aiBaseUrl ?? '').trim();
        const typedKey = params.apiKey?.trim() || '';
        let apiKey = typedKey;
        if (!apiKey) {
          // P0-03：切换服务商/跨源时严禁把已保存的旧密钥自动发往新地址
          if (!isSameUrlOrigin(baseUrl, cur.aiBaseUrl)) {
            return {
              ok: false,
              latencyMs: 0,
              message: '已更换接口地址，请填写新平台对应的访问密钥（API Key）后再测试连接',
            };
          }
          apiKey = cur.aiApiKey || '';
        }
        const model = (params.model ?? cur.aiModel ?? 'deepseek-chat').trim();
        return testAiConnection(baseUrl, apiKey, model);
      }
    );

    // 采集任务
    handleIpc(
      'crawl:start',
      async (_, opts: { mode: 'full' | 'fast' | 'single'; singleSourceId?: string; onlyCity?: string; ignoreBackoff?: boolean }) => {
        void crawler.run(opts).catch((err) => logger.error('crawl.run', err));
        return crawler.getProgress();
      }
    );
    handleIpc('crawl:run-single', async (_, sourceId: string) => {
      return crawler.run({
        mode: 'single',
        singleSourceId: sourceId,
        ignoreBackoff: true,
        skipBackgroundEnrich: true,
      });
    });
    handleIpc('crawl:cancel', () => {
      crawler.cancel();
      return crawler.getProgress();
    });
    handleIpc('crawl:progress', () => crawler.getProgress());

    // 规则与站点健康
    handleIpc('rules:get-bundle', () => rulesManager.getBundle());
    handleIpc('rules:get-health', () => db.getAllSourceHealth());

    handleIpc('rules:upsert-source', (_, src: SourceConfig) => {
      assertMaintainerEnabled();
      return rulesManager.upsertSource(src);
    });

    handleIpc('rules:delete-source', (_, sourceId: string) => {
      assertMaintainerEnabled();
      const b = rulesManager.deleteSource(sourceId);
      db.deleteSourceHealth(sourceId);
      return b;
    });

    handleIpc('rules:export-local', async () => {
      assertMaintainerEnabled();
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出网址规则包（维护者本地备份）',
        defaultPath: `sd-rules-v${rulesManager.getVersion()}.json`,
        filters: [{ name: '规则配置文件', extensions: ['json'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      fs.writeFileSync(filePath, JSON.stringify(rulesManager.getBundle(), null, 2), 'utf-8');
      shell.showItemInFolder(filePath);
      return { canceled: false, filePath };
    });

    // B01/B03：移除任意本地路径读取，仅允许系统文件弹窗或维护者草稿 JSON
    handleIpc('rules:import-local', async (_, rawJson?: string) => {
      assertMaintainerEnabled();
      let payload = '';
      if (rawJson && rawJson.trim().startsWith('{')) {
        payload = rawJson;
      } else {
        const { canceled, filePaths } = await dialog.showOpenDialog({
          title: '选择新版网址规则配置文件 (.json)',
          filters: [{ name: '规则配置文件', extensions: ['json'] }],
          properties: ['openFile'],
        });
        if (canceled || !filePaths.length) return { canceled: true };
        payload = fs.readFileSync(filePaths[0], 'utf-8');
      }
      const updated = rulesManager.applyHotBundle(payload);
      return { canceled: false, version: updated.version, sourceCount: updated.sources.length };
    });

    // 设置与密钥（M01：永不返回明文密钥给渲染进程）
    handleIpc('settings:get', () => db.getSanitizedSettings());
    handleIpc('settings:save', async (_, patch: Partial<AppSettings>) => {
      assertDbWritable();
      const saved = db.saveSettings(patch);
      rulesManager.setMaintainerMode(Boolean(saved.maintainerMode));
      await db.waitForPersisted();
      scheduleBackgroundTasks();
      return saved;
    });
    handleIpc(
      'settings:update-secret',
      async (_, kind: 'aiApiKey' | 'githubPublishToken', plainValue: string) => {
        assertDbWritable();
        const { sanitized, rev } = db.updateSecret(kind, plainValue);
        await db.waitForPersisted(rev);
        return sanitized;
      }
    );
    handleIpc('settings:save-ui-prefs', (_, patch: Partial<UiPreferences>) => {
      if (!db.isWritable()) return db.getSettings().uiPreferences || {};
      return db.saveUiPreferences(patch);
    });

    // 个人数据备份导出 / 导入与脱敏诊断包
    handleIpc('backup:export', async () => {
      const data = db.exportPersonalBackup();
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出个人档案与报考记录备份',
        defaultPath: `齐鲁编制雷达-个人备份-${formatDateYmd()}.json`,
        filters: [{ name: '备份文件', extensions: ['json'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
      shell.showItemInFolder(filePath);
      return { canceled: false, filePath };
    });

    handleIpc('backup:import', async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择个人备份文件 (.json) 进行恢复',
        filters: [{ name: '备份文件', extensions: ['json'] }],
        properties: ['openFile'],
      });
      if (canceled || !filePaths.length) return { canceled: true };
      const raw = JSON.parse(fs.readFileSync(filePaths[0], 'utf-8'));
      const res = db.importPersonalBackup(raw);
      await db.waitForPersisted(res.rev);
      scheduleBackgroundTasks();
      sendToRenderer('data:updated', {});
      return { canceled: false, ...res };
    });

    handleIpc('diagnostics:export', async () => {
      const stats = db.getStats(rulesManager.getSources());
      const ocrCap = await probeLocalOcrCapability(false);
      const diag = logger.buildSanitizedDiagnostics({
        effectiveAppVersion: ctx.effectiveAppVersion,
        builtinAppVersion: ctx.builtinAppVersion,
        runtimeCompat: ctx.runtimeCompat,
        isHotLoaded: ctx.isHotLoaded,
        rulesVersion: rulesManager.getVersion(),
        hotAppState: ctx.hotAppManager.readState(),
        dbStats: { ...stats, recoveryMode: db.recoveryMode, recoveryReason: db.recoveryMessage },
        sourceHealthSummary: {
          healthy: stats.healthySources,
          warn: stats.warnSources,
          error: stats.errorSources,
          total: stats.totalSources,
        },
        ocrCapability: { ...ocrCap },
      });
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出脱敏运行诊断报告（不含隐私与密钥）',
        defaultPath: `齐鲁编制雷达-诊断报告-${formatDateYmd()}.json`,
        filters: [{ name: '诊断报告', extensions: ['json'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      fs.writeFileSync(filePath, JSON.stringify(diag, null, 2), 'utf-8');
      shell.showItemInFolder(filePath);
      return { canceled: false, filePath };
    });

    // 三层验签热更新 IPC（B01：只接受版本号校验，从主进程已验签缓存读取 URL/SHA）
    handleIpc('updater:check-all', async () => {
      return checkUpdatesWithSilentPrestage(true);
    });

    handleIpc('updater:apply-rules', async (_, infoOrVersion?: RulesUpdateInfo | string) => {
      const expectedVer = typeof infoOrVersion === 'string' ? infoOrVersion : infoOrVersion?.latestVersion;
      const res = await updater.applyRulesUpdate(expectedVer);
      sendToRenderer('data:updated', {});
      return res;
    });

    handleIpc('updater:install-app', async (_, info: AppUpdateInfo) => {
      const verified = updater.getLastVerifiedAppUpdate();
      if (!verified || !verified.hasUpdate) {
        throw new Error('缺少已验签的更新清单，请重新检查更新');
      }
      if (info?.latestVersion && info.latestVersion !== verified.latestVersion) {
        throw new Error(`更新版本与已验签清单不一致（请求 ${info.latestVersion}，已验签 ${verified.latestVersion}）`);
      }

      if (verified.updateMode === 'hot_patch') {
        await updater.stageHotPatch(verified.latestVersion, false);
        sendToRenderer('updater:progress', {
          kind: 'app',
          percent: 100,
          downloadedBytes: verified.patchSizeBytes || 0,
          totalBytes: verified.patchSizeBytes || 0,
          mirrorUrl: '',
          stage: 'installing',
          message: `新版 v${verified.latestVersion} 已校验完成，正在重启生效...`,
        });
        setTimeout(() => {
          void gracefulShutdown().then(() => {
            const cleanArgs = process.argv
              .slice(1)
              .filter((a) => !a.startsWith('--smoke') && a !== '--relaunch-wait' && a !== '--hidden-to-tray');
            app.relaunch({ args: [...cleanArgs, '--relaunch-wait'] });
            app.exit(0);
          });
        }, 300);
        return { started: true, mode: 'hot_patch' as const, installerPath: '' };
      }

      const installerPath = await updater.downloadAppInstaller(verified.latestVersion);
      // 先落盘个人数据并停止抓取，防止 NSIS 强杀进程时与数据库落盘竞争
      crawler.cancel();
      crawler.cancelEnrich();
      try {
        if (db.isWritable()) await db.waitForPersisted();
      } catch {
        // ignore if already flushed or read-only
      }
      // M02 修复 NSIS /D= 含空格路径问题：windowsVerbatimArguments + 无引号且置于末尾
      const installDir = path.dirname(process.execPath);
      const installArgs = app.isPackaged ? [`/D=${installDir}`] : [];
      const child = spawn(installerPath, installArgs, {
        detached: true,
        stdio: 'ignore',
        windowsVerbatimArguments: true,
      });
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const t = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        }, 1500);
        child.once('spawn', () => {
          if (!settled) {
            settled = true;
            clearTimeout(t);
            resolve();
          }
        });
        child.once('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(t);
            reject(new Error(`启动安装程序失败（可能被安全软件拦截）：${err.message}`));
          }
        });
      });
      child.unref();
      await gracefulShutdown();
      app.exit(0);
      return { started: true, mode: 'full_installer' as const, installerPath };
    });

    handleIpc('updater:publish-rules', async (_, opts: PublishRulesOptions | string) => {
      assertMaintainerEnabled();
      const normalized: PublishRulesOptions =
        typeof opts === 'string' ? { changelog: opts, rolloutAll: true, forceUpdate: false } : opts;
      return updater.publishCurrentRules(normalized);
    });

    handleIpc('updater:publish-app', async (_, opts: PublishAppOptions) => {
      assertMaintainerEnabled();
      return updater.publishAppUpdate(opts);
    });

    handleIpc('shell:open-external', async (_, url: string) => {
      const safeUrl = parseSafeExternalUrl(url);
      if (!safeUrl) {
        logger.warn('shell.openExternal.blocked', url);
        return false;
      }
      await shell.openExternal(safeUrl.toString());
      return true;
    });
  }

  async function triggerTrialRollbackAndRelaunch(reason: string): Promise<void> {
    if (rollbackInFlight) return;
    rollbackInFlight = true;
    logger.error('boot.watchdog', reason);
    const shouldRelaunch = ctx.reportAsyncBootFailureAndRollback(reason);
    if (IS_SMOKE_TEST) return;
    const cleanArgs = process.argv
      .slice(1)
      .filter((a) => !a.startsWith('--smoke') && a !== '--relaunch-wait' && a !== '--hidden-to-tray');
    await gracefulShutdown();
    if (shouldRelaunch) {
      app.relaunch({ args: [...cleanArgs, '--relaunch-wait'] });
      app.exit(0);
      return;
    }
    if (ctx.isHotLoaded && ctx.bootPhase !== 'safe_mode') {
      app.relaunch({ args: [...cleanArgs, '--relaunch-wait'] });
      app.exit(0);
      return;
    }
    try {
      dialog.showErrorBox(
        '齐鲁编制雷达启动异常',
        `软件在安全恢复模式下仍遇到异常，已自动停止重启：\n\n${reason}\n\n请尝试重新安装最新版本或导出诊断报告。`
      );
    } catch {
      // ignore
    }
    app.exit(1);
  }

  async function createMainWindow(initialHidden = false): Promise<void> {
    const prefs = db.getSettings().uiPreferences || {};
    const savedBounds = prefs.windowBounds;
    const width = Math.max(920, Math.min(2560, savedBounds?.width || 1380));
    const height = Math.max(680, Math.min(1600, savedBounds?.height || 880));

    // P1-02：多显示器工作区越界校验（同时保证顶部 40px 标题栏在屏幕工作区内可拖动）
    let safeX: number | undefined;
    let safeY: number | undefined;
    if (typeof savedBounds?.x === 'number' && typeof savedBounds?.y === 'number') {
      const displays = screen.getAllDisplays();
      const visibleOnAny = displays.some((d) => {
        const wa = d.workArea;
        return (
          savedBounds.x! + width > wa.x + 80 &&
          savedBounds.x! < wa.x + wa.width - 80 &&
          savedBounds.y! >= wa.y - 10 &&
          savedBounds.y! < wa.y + wa.height - 60
        );
      });
      if (visibleOnAny) {
        safeX = savedBounds.x;
        safeY = savedBounds.y;
      }
    }

    const isWin = process.platform === 'win32';
    const initialThemeMode = prefs.theme === 'dark' || prefs.theme === 'system' ? prefs.theme : 'light';
    try {
      nativeTheme.themeSource = initialThemeMode;
    } catch {
      // ignore
    }
    const initialDark =
      initialThemeMode === 'dark' || (initialThemeMode === 'system' && nativeTheme.shouldUseDarkColors);
    const initialBg = initialDark ? '#0B1220' : '#F3F5F8';
    const initialSymbol = initialDark ? '#CBD5E1' : '#475569';
    mainWindow = new BrowserWindow({
      x: safeX,
      y: safeY,
      width,
      height,
      minWidth: 920,
      minHeight: 680,
      backgroundColor: initialBg,
      title: '齐鲁编制雷达 — 山东考编与国企招聘助手',
      show: !IS_SMOKE_TEST && !initialHidden,
      autoHideMenuBar: true,
      ...(isWin
        ? {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: {
              color: initialBg,
              symbolColor: initialSymbol,
              height: 40,
            },
          }
        : {}),
      webPreferences: {
        preload: ctx.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    if (prefs.windowMaximized && !IS_SMOKE_TEST) {
      if (initialHidden) {
        pendingInitialMaximize = true;
      } else {
        mainWindow.maximize();
      }
    }

    // R1-B3：主窗口会话统一拒绝敏感权限并拦截内网/回环字面量 SSRF 请求
    const mainSession = mainWindow.webContents.session;
    mainSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    mainSession.webRequest.onBeforeRequest((details, cb) => {
      const reqUrl = details.url || '';
      if (/^(?:file:|devtools:|chrome-devtools:|data:|blob:)/i.test(reqUrl)) {
        cb({});
        return;
      }
      const devUrl = getTrustedDevServerUrl();
      if (devUrl) {
        try {
          if (new URL(reqUrl).origin === new URL(devUrl).origin) {
            cb({});
            return;
          }
        } catch {
          // fall through
        }
      }
      cb({ cancel: !parseSafeExternalUrl(reqUrl) });
    });

    // B03 导航隔离：仅允许当前应用的精确入口页（严禁任意 file:// 拖拽本地 HTML 接管 preload）
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      const safe = parseSafeExternalUrl(url);
      if (safe) void shell.openExternal(safe.toString());
      return { action: 'deny' };
    });
    mainWindow.webContents.on('will-navigate', (ev, url) => {
      if (!isTrustedAppFrameUrl(url)) {
        ev.preventDefault();
        const safe = parseSafeExternalUrl(url);
        if (safe) void shell.openExternal(safe.toString());
      }
    });

    // Stage 2 渲染看门狗：任意外置热更加载（含 trial 与 rollback）若 15s 内未确认或渲染器崩溃，自动回滚重启（B04 / R1-B6）
    if (ctx.isHotLoaded && !IS_SMOKE_TEST) {
      renderWatchdogTimer = setTimeout(() => {
        if (!bootConfirmed && !isQuitting) {
          void triggerTrialRollbackAndRelaunch('首屏渲染 15 秒超时未确认，疑似白屏');
        }
      }, 15_000);
    }

    mainWindow.webContents.on('render-process-gone', (_ev, details) => {
      logger.error('renderer.gone', details);
      if (ctx.isHotLoaded && !bootConfirmed && !IS_SMOKE_TEST) {
        void triggerTrialRollbackAndRelaunch(`渲染进程异常退出: ${details.reason}`);
      }
    });

    // P1-02：使用 getNormalBounds() + 独立 windowMaximized 记忆窗口状态，屏蔽全屏干扰
    const saveBoundsDebounced = () => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
      if (windowBoundsTimer) clearTimeout(windowBoundsTimer);
      windowBoundsTimer = setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
        const nb = mainWindow.getNormalBounds();
        db.saveUiPreferences({
          windowBounds: { x: nb.x, y: nb.y, width: nb.width, height: nb.height },
          windowMaximized: mainWindow.isMaximized(),
        });
      }, 600);
    };
    mainWindow.on('resize', saveBoundsDebounced);
    mainWindow.on('move', saveBoundsDebounced);
    mainWindow.on('maximize', saveBoundsDebounced);
    mainWindow.on('unmaximize', saveBoundsDebounced);

    // D5：默认点右上角 × 缩至系统托盘继续监控提醒（用户可在设置里改成直接退出）
    mainWindow.on('close', (ev) => {
      if (isQuitting || IS_SMOKE_TEST) return;
      const settings = db.getSettings();
      if (settings.minimizeToTrayOnClose !== false && tray && !tray.isDestroyed()) {
        ev.preventDefault();
        mainWindow?.hide();
        if (!settings.trayFirstHintShown) {
          db.saveSettings({ trayFirstHintShown: true });
          showClickableNotification(
            '齐鲁编制雷达已缩小到右下角托盘',
            '软件将在后台安静守护你的报考截止时间；双击右下角图标随时打开，右键图标可彻底退出。'
          );
        }
      }
    });

    mainWindow.on('closed', () => {
      mainWindow = null;
    });

    const devUrl = getTrustedDevServerUrl();
    if (devUrl) {
      await mainWindow.loadURL(devUrl);
    } else {
      await mainWindow.loadFile(ctx.rendererIndexHtml);
    }

    if (IS_SMOKE_TEST) {
      try {
        await new Promise((r) => setTimeout(r, 1500));
        const rootText = (await mainWindow.webContents.executeJavaScript(
          'document.body ? document.body.innerText.slice(0, 180) : ""'
        )) as string;
        const ocrCap = await probeLocalOcrCapability(false);
        const smokeLog = [
          `SMOKE_TEST_RENDER_OK: ${rootText.replace(/\s+/g, ' ')}`,
          `SMOKE_TEST_APP_VERSION: ${ctx.effectiveAppVersion}`,
          `SMOKE_TEST_BOOT_PHASE: ${ctx.bootPhase}`,
          `SMOKE_TEST_BOOT_CONFIRMED: ${bootConfirmed}`,
          `SMOKE_TEST_DB_RECOVERY: ${db.recoveryMode}`,
          `SMOKE_TEST_OCR_AVAILABLE: ${ocrCap.available}`,
          `SMOKE_TEST_HOT_LOADED: ${ctx.isHotLoaded}`,
          `SMOKE_TEST_SOURCES: ${rulesManager.getSources().length}`,
          `SMOKE_TEST_RULES_VERSION: ${rulesManager.getVersion()}`,
          `SMOKE_TEST_UNCAUGHT: ${logger.getUncaughtCount()}`,
        ].join('\n');
        console.log(smokeLog);
        const allowSmokeOut = !app.isPackaged || process.env.QILU_ALLOW_TEST_FLAGS === '1';
        const smokeOutArg = allowSmokeOut ? process.argv.find((a) => a.startsWith('--smoke-out=')) : undefined;
        if (smokeOutArg) {
          const outPath = path.resolve(smokeOutArg.slice('--smoke-out='.length));
          const tmpRoot = path.resolve(os.tmpdir()).toLowerCase();
          const dataRoot = path.resolve(ctx.userDataDir).toLowerCase();
          const outLower = outPath.toLowerCase();
          if (outLower.startsWith(tmpRoot + path.sep) || outLower.startsWith(dataRoot + path.sep)) {
            fs.writeFileSync(outPath, smokeLog, 'utf-8');
          }
        }
      } finally {
        await gracefulShutdown();
        app.exit(0);
      }
    }
  }

  app.on('second-instance', () => {
    restoreAndFocusMainWindow();
  });

  app.on('before-quit', (ev) => {
    if (!isQuitting) {
      ev.preventDefault();
      void gracefulShutdown().then(() => app.exit(0));
    }
  });

  app.on('window-all-closed', () => {
    const keepInTray =
      !isQuitting &&
      !IS_SMOKE_TEST &&
      Boolean(db && db.getSettings().minimizeToTrayOnClose !== false && tray && !tray.isDestroyed());
    if (!keepInTray) {
      void gracefulShutdown().then(() => app.exit(0));
    }
  });

  app
    .whenReady()
    .then(async () => {
      if (isQuitting) return;

      const dbPath = path.join(ctx.userDataDir, 'radar.db');
      db = new RadarDatabase(dbPath, ctx.sqlWasmPath, {
        secretCrypto: createElectronSecretCrypto(),
        onSaveError: (err) => logger.error('db.save', err),
      });
      await db.init();

      const initSettings = db.getSettings();
      const baseTrustKeys = ctx.trustedUpdatePublicKeys || TRUSTED_UPDATE_PUBLIC_KEYS;
      const baseVerifyFn = ctx.verifySignedManifestBase || verifySignedManifest;
      rulesManager = new RulesManager(
        ctx.userDataDir,
        ctx.builtinRulesPath,
        Boolean(initSettings.maintainerMode),
        { trustedPublicKeys: baseTrustKeys, currentAppVersion: ctx.effectiveAppVersion }
      );
      setupElectronCrawlerHooks();

      crawler = new CrawlEngine(
        db,
        () => rulesManager.getSources(),
        () => db.getSettings(),
        (p) => sendToRenderer('crawl:progress', p),
        () => sendToRenderer('data:updated', {}),
        (ep) => sendToRenderer('enrich:progress', ep)
      );

      updater = new HotUpdater(
        ctx.effectiveAppVersion,
        rulesManager,
        () => db.getSettings(),
        (p) => sendToRenderer('updater:progress', p),
        ctx.hotAppManager,
        ctx.runtimeCompat || RUNTIME_COMPAT_VERSION,
        baseTrustKeys,
        baseVerifyFn
      );

      reminderService = new ReminderService(db, (payload) => {
        showClickableNotification(payload.title, payload.body, payload.announcementId);
      });

      if (IS_STRESS_TEST) {
        const allSrc = rulesManager.getSources().filter((s) => s.enabled && s.adapter !== 'spa_browser');
        const picked = [
          ...allSrc.filter((s) => s.layer === 'provincial').slice(0, 5),
          ...allSrc.filter((s) => s.layer === 'city').slice(0, 8),
          ...allSrc.filter((s) => s.layer === 'county').slice(0, 6),
          ...allSrc.filter((s) => s.layer === 'university').slice(0, 4),
          ...allSrc.filter((s) => s.layer === 'hospital').slice(0, 4),
          ...allSrc.filter((s) => s.layer === 'soe').slice(0, 2),
          ...allSrc.filter((s) => s.layer === 'aggregator').slice(0, 1),
        ];
        const stressCrawler = new CrawlEngine(
          db,
          () => picked,
          () => ({ ...db.getSettings(), concurrency: 16, bypassProxyForDomestic: true }),
          () => {},
          () => {}
        );
        const prog = await stressCrawler.run({ mode: 'full', skipBackgroundEnrich: true, ignoreBackoff: true });
        const all = db.queryAnnouncements({ tab: 'all', lightweight: true });
        const active = db.queryAnnouncements({ tab: 'active', lightweight: true });
        const outPath = path.join(ctx.shellAppPath, 'stress-report.txt');
        fs.writeFileSync(
          outPath,
          `STRESS_OK: sources=${prog.completedSources}/${prog.totalSources} ok=${prog.successSources} fail=${prog.failedSources} saved=${all.length} active=${active.length} uncaught=${logger.getUncaughtCount()}\n`,
          'utf-8'
        );
        await gracefulShutdown();
        app.exit(logger.getUncaughtCount() === 0 ? 0 : 2);
        return;
      }

      if (IS_LIVE_CRAWL_TEST) {
        const sampleIds = new Set([
          'prov-gzw-soe',
          'prov-wsjkw-qlws',
          'prov-edu-gx',
          'prov-hrss-notice',
          'city-jn-hrss-sydw',
          'city-qd-hrss',
          'city-yt-hrss',
          'county-061',
          'hosp-001',
          'agg-offcn-sydw',
        ]);
        const liveCrawler = new CrawlEngine(
          db,
          () => rulesManager.getSources().filter((s) => sampleIds.has(s.id)),
          () => ({ ...db.getSettings(), concurrency: 6, bypassProxyForDomestic: false }),
          () => {},
          () => {}
        );
        const prog = await liveCrawler.run({ mode: 'full', skipBackgroundEnrich: true, ignoreBackoff: true });
        const enrichProg = await liveCrawler.enrichPendingAnnouncements({ limit: 15 });
        const all = db.queryAnnouncements({ tab: 'all', lightweight: false });
        const active = db.queryAnnouncements({ tab: 'active', lightweight: true });
        const health = db.getAllSourceHealth();
        const withReq = all.filter((a) => (a.requirements?.cardBadges?.length || 0) > 0).length;
        const withAtt = all.filter((a) => (a.attachments?.length || 0) > 0).length;
        const totalPositions = all.reduce((s, a) => s + (a.positions?.length || 0), 0);
        const outPath = path.join(ctx.shellAppPath, 'live-crawl-report.txt');
        const lines = [
          `LIVE_CRAWL_OK: success=${prog.successSources}/${prog.totalSources} totalSaved=${all.length} active=${active.length} withReq=${withReq} withAtt=${withAtt} parsedPositions=${totalPositions} enrichDone=${enrichProg.completed}/${enrichProg.total} uncaught=${logger.getUncaughtCount()}`,
          ...all
            .slice(0, 15)
            .map(
              (a) =>
                `  [${a.status}] [${a.city}${a.county ? '·' + a.county : ''}] [${a.primaryCategory}] ${a.title.slice(0, 36)} | 门槛=${(a.requirements?.cardBadges || []).join('/')} | 附件=${a.attachments?.length || 0} 岗位行=${a.positions?.length || 0}`
            ),
          '--- HEALTH ---',
          ...health.map(
            (h) =>
              `  ${h.sourceId}: ${h.status} HTTP=${h.httpStatus} ${h.latencyMs}ms found=${h.foundCount} ${h.errorMessage || ''}`
          ),
        ];
        fs.writeFileSync(outPath, lines.join('\n'), 'utf-8');
        await gracefulShutdown();
        app.exit(0);
        return;
      }

      ensureSystemTray();
      registerIpcHandlers();
      await createMainWindow(STARTED_HIDDEN_TO_TRAY);

      if (!IS_SMOKE_TEST) {
        // 系统睡眠唤醒后立即补查一次报考日程提醒与状态重算
        powerMonitor.on('resume', () => {
          if (!isQuitting) {
            db.recalculateAllStatuses();
            reminderService.checkAndNotify();
            sendToRenderer('data:updated', {});
          }
        });

        scheduleBackgroundTasks();
        // 后台非阻塞大库瘦身检查（仅 >30MB 时生效）
        db.pruneExpiredLargePayloads(false);

        // 启动 3 秒后静默查版与首次提醒检查
        setTimeout(() => {
          if (isQuitting) return;
          reminderService.checkAndNotify();
          if (db.getSettings().autoCheckUpdateOnStart) {
            void silentCheckUpdatesAndPrompt();
          }
        }, 3000);

        // 启动 8 秒后静默补全升级到 v2 的旧在报公告（地市纠偏 + 新版拆表 + 考务日程）
        setTimeout(() => {
          if (isQuitting || crawler.getProgress().running) return;
          const stale = db.getAnnouncementsNeedingEnrichment(20);
          if (stale.length > 0) {
            void crawler.enrichPendingAnnouncements({ limit: 40 });
          }
        }, 8000);
      }
    })
    .catch(async (err) => {
      logger.error('app.whenReady', err);
      const errMsg = err instanceof Error ? err.message : String(err);
      if (ctx.isHotLoaded) {
        await triggerTrialRollbackAndRelaunch(`主进程初始化失败: ${errMsg}`);
        return;
      }
      // 非试用版初始化失败时弹窗告知并干净退出释放单实例锁，杜绝后台隐身僵尸进程锁死桌面图标
      try {
        if (!IS_SMOKE_TEST && !IS_LIVE_CRAWL_TEST && !IS_STRESS_TEST) {
          dialog.showErrorBox(
            '齐鲁编制雷达启动失败',
            `软件初始化时遇到异常，无法继续运行：\n\n${errMsg}\n\n请检查数据目录访问权限或关闭占用数据库的程序后重试。`
          );
        }
      } catch {
        // ignore dialog error
      }
      await gracefulShutdown();
      app.exit(1);
    });
}
