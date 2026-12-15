import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  Notification,
  shell,
} from 'electron';
import {
  AnnouncementFilter,
  AppSettings,
  AppUpdateInfo,
  CandidateProfile,
  PublishAppOptions,
  PublishRulesOptions,
  RulesUpdateInfo,
  SourceConfig,
} from '../shared/types';
import { evaluateAnnouncementFit, hasConfiguredProfile } from '../shared/matcher';
import { CrawlEngine } from './crawler/engine';
import {
  BinaryFetchResponse,
  decodeBodyBuffer,
  FetchResponse,
  registerElectronNetworkHooks,
} from './crawler/http-client';
import { RulesManager } from './rules-manager';
import { RadarDatabase } from './storage/db';
import { HotUpdater } from './updater/hot-updater';

const IS_SMOKE_TEST = process.argv.includes('--smoke-test');
const IS_LIVE_CRAWL_TEST = process.argv.includes('--live-crawl-test');
const IS_STRESS_TEST = process.argv.includes('--stress-crawl-test');

// 全局主进程防崩溃兜底：个别政府/医院网站返回畸形响应头或断连时，只记录日志，绝不弹红叉报错窗中断使用
let uncaughtCount = 0;
function logRuntimeError(tag: string, err: unknown): void {
  uncaughtCount += 1;
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  try {
    const logPath = path.join(app.getPath('userData'), 'runtime-errors.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] [${tag}] ${msg}\n`, 'utf-8');
  } catch {
    // ignore logging failure
  }
}

process.on('uncaughtException', (err) => {
  logRuntimeError('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  logRuntimeError('unhandledRejection', reason);
});

// 遵循 Windows GUI 单实例锁规范：若已有实例运行，立刻同步退出，绝不继续执行 whenReady 造成关库竞态
let hasSingleLock = true;
if (!IS_SMOKE_TEST && !IS_LIVE_CRAWL_TEST && !IS_STRESS_TEST) {
  hasSingleLock = app.requestSingleInstanceLock();
  if (!hasSingleLock) {
    app.exit(0);
  }
}

let isQuitting = false;
let mainWindow: BrowserWindow | null = null;
let db!: RadarDatabase;
let rulesManager!: RulesManager;
let crawler!: CrawlEngine;
let updater!: HotUpdater;
let autoCrawlTimer: NodeJS.Timeout | null = null;
let autoUpdateTimer: NodeJS.Timeout | null = null;

function resolveResourcePath(fileName: string): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, fileName);
  }
  if (fileName === 'sql-wasm.wasm') {
    return path.join(app.getAppPath(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  }
  return path.join(app.getAppPath(), 'resources', fileName);
}

/**
 * 注册 Electron Chromium 原生 net.request 回退与隐身 SPA 动态页面渲染器。
 * 重要：严禁使用 Electron net.fetch！因为部分国内政府/医院官网的响应头包含未编码中文字符（如左引号“ / 8220），
 * 会触发 Undici Headers.set ByteString 未捕获异常；改用 net.request 原生流完全免疫此类畸形响应头并支持 GBK 自动解码。
 */
function setupElectronCrawlerHooks(): void {
  const netFallback = (url: string, timeoutMs: number): Promise<FetchResponse> => {
    const t0 = Date.now();
    return new Promise<FetchResponse>((resolve, reject) => {
      let settled = false;
      let finalUrl = url;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      let req: Electron.ClientRequest;
      try {
        req = net.request({
          method: 'GET',
          url,
          redirect: 'follow',
        });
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
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      );
      req.setHeader('Accept-Language', 'zh-CN,zh;q=0.9');

      req.on('redirect', (_statusCode, _method, redirectUrl) => {
        if (redirectUrl) finalUrl = redirectUrl;
      });

      req.on('response', (response) => {
        const status = response.statusCode || 0;
        const headers: Record<string, string> = {};
        try {
          for (const [k, v] of Object.entries(response.headers || {})) {
            const rawVal = Array.isArray(v) ? v.join('; ') : String(v ?? '');
            headers[k.toLowerCase()] = rawVal;
          }
        } catch {
          // 忽略畸形响应头
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        const MAX_BYTES = 1_500_000;

        response.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes <= MAX_BYTES) chunks.push(chunk);
        });
        response.on('end', () => {
          const buf = Buffer.concat(chunks);
          const body = decodeBodyBuffer(buf, headers['content-type'] || '', 'auto');
          done(() =>
            resolve({
              status,
              finalUrl,
              body,
              headers,
              latencyMs: Date.now() - t0,
            })
          );
        });
        response.on('error', (err) => {
          done(() => reject(err));
        });
      });

      req.on('error', (err) => {
        done(() => reject(err));
      });

      try {
        req.end();
      } catch (e) {
        done(() => reject(e));
      }
    });
  };

  // 隐身浏览器窗口渲染动态 SPA（如山东高速、国聘网、国家电网招聘平台）
  const spaRenderer = async (url: string, timeoutMs: number): Promise<FetchResponse> => {
    const t0 = Date.now();
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        images: false, // 禁加载图片加速 SPA 渲染
      },
    });
    try {
      const loadPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`SPA 渲染超时 (${timeoutMs}ms)`)), timeoutMs);
        win.webContents.once('did-finish-load', () => {
          // 给 Vue/React 额外 2.2 秒拉取列表 API 并渲染 DOM
          setTimeout(() => {
            clearTimeout(timer);
            resolve();
          }, 2200);
        });
        win.webContents.once('did-fail-load', (_, code, desc) => {
          clearTimeout(timer);
          reject(new Error(`SPA 加载失败 (${code}): ${desc}`));
        });
      });

      await win.loadURL(url);
      await loadPromise;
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
      if (!win.isDestroyed()) win.destroy();
    }
  };

  // Electron 原生流式二进制附件下载回退（同样免疫畸形中文响应头，供 Excel/Word/PDF 拆表使用）
  const binaryFallback = (
    url: string,
    timeoutMs: number,
    maxBytes: number,
    referer?: string
  ): Promise<BinaryFetchResponse> => {
    const t0 = Date.now();
    return new Promise<BinaryFetchResponse>((resolve, reject) => {
      let settled = false;
      let finalUrl = url;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      let req: Electron.ClientRequest;
      try {
        req = net.request({ method: 'GET', url, redirect: 'follow' });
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
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      );
      if (referer) req.setHeader('Referer', referer);
      req.on('redirect', (_s, _m, rUrl) => {
        if (rUrl) finalUrl = rUrl;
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
            done(() => reject(new Error('附件超出 6.5MB 自动解析上限')));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          done(() =>
            resolve({
              status,
              finalUrl,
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

  registerElectronNetworkHooks(netFallback, spaRenderer, binaryFallback);
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function scheduleBackgroundTasks(): void {
  if (autoCrawlTimer) clearInterval(autoCrawlTimer);
  if (autoUpdateTimer) clearInterval(autoUpdateTimer);

  const settings = db.getSettings();
  if (settings.autoCrawlIntervalHours > 0) {
    autoCrawlTimer = setInterval(() => {
      if (!crawler.getProgress().running) {
        crawler.run({ mode: 'fast' }).then((prog) => {
          if (settings.notifyOnUrgentOrNew && prog.newFound > 0 && Notification.isSupported()) {
            new Notification({
              title: '齐鲁编制雷达发现新招聘公告',
              body: `本次巡检新发现 ${prog.newFound} 条公告，其中 ${prog.activeFound} 条正在报名期，点击查看！`,
            }).show();
          }
        }).catch(() => {});
      }
    }, settings.autoCrawlIntervalHours * 3600 * 1000);
  }

  // 每 30 分钟静默检测规则库与软件本体更新，有新版本立即向右下角推送弹窗
  autoUpdateTimer = setInterval(() => {
    void silentCheckUpdatesAndPrompt();
  }, 30 * 60 * 1000);
}

async function silentCheckUpdatesAndPrompt(): Promise<void> {
  try {
    const [rulesRes, appRes] = await Promise.allSettled([
      updater.checkRulesUpdate(),
      updater.checkAppUpdate(),
    ]);
    const rulesUpdate = rulesRes.status === 'fulfilled' && rulesRes.value.hasUpdate ? rulesRes.value : null;
    const appUpdate = appRes.status === 'fulfilled' && appRes.value.hasUpdate ? appRes.value : null;
    if (rulesUpdate || appUpdate) {
      sendToRenderer('updater:available', { rulesUpdate, appUpdate });
    }
  } catch {
    // quiet on background check failure
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:get-meta', () => ({
    appVersion: app.getVersion(),
    rulesVersion: rulesManager.getVersion(),
    rulesUpdatedAt: rulesManager.getBundle().updatedAt,
    rulesChangelog: rulesManager.getBundle().changelog,
    userDataDir: app.getPath('userData'),
  }));

  ipcMain.handle('announcements:query', (_, filter: AnnouncementFilter) => {
    db.recalculateAllStatuses();
    return db.queryAnnouncements(filter);
  });

  ipcMain.handle('announcements:stats', () => db.getStats(rulesManager.getSources()));

  ipcMain.handle(
    'announcements:update-state',
    (
      _,
      id: string,
      patch: { isBookmarked?: boolean; isRead?: boolean; isApplied?: boolean; userNote?: string }
    ) => {
      db.updateUserState(id, patch);
      return true;
    }
  );

  ipcMain.handle(
    'announcements:export-excel',
    async (_, filter: AnnouncementFilter, onlyQualified = false) => {
      let list = db.queryAnnouncements(filter);
      const profile = db.getCandidateProfile();
      if (onlyQualified && hasConfiguredProfile(profile)) {
        list = list.filter((a) => evaluateAnnouncementFit(a, profile).fitLevel !== 'mismatch');
      }
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出山东在报编制岗位表',
        defaultPath: `齐鲁编制雷达-在报岗位-${new Date().toISOString().slice(0, 10)}.xlsx`,
        filters: [{ name: 'Excel 表格', extensions: ['xlsx'] }],
      });
      if (canceled || !filePath) return { canceled: true };
      db.exportToExcel(list, filePath, profile);
      shell.showItemInFolder(filePath);
      return { canceled: false, filePath, count: list.length };
    }
  );

  // 考生条件档案（本机单档案）
  ipcMain.handle('profile:get', () => db.getCandidateProfile());
  ipcMain.handle('profile:save', (_, patch: Partial<CandidateProfile>) => {
    return db.saveCandidateProfile(patch);
  });

  // 后台岗位表自动拆解与单条复核
  ipcMain.handle('enrich:start', async (_, limit?: number) => {
    void crawler.enrichPendingAnnouncements({ limit: limit ?? 150 });
    return crawler.getEnrichProgress();
  });
  ipcMain.handle('enrich:cancel', () => {
    crawler.cancelEnrich();
    return crawler.getEnrichProgress();
  });
  ipcMain.handle('enrich:progress', () => crawler.getEnrichProgress());
  ipcMain.handle('enrich:single', async (_, id: string) => {
    return crawler.enrichSingleAnnouncement(id);
  });
  ipcMain.handle('ai:review-eligibility', async (_, id: string) => {
    return crawler.reviewAnnouncementWithAI(id);
  });

  ipcMain.handle('crawl:start', async (_, opts: { mode: 'full' | 'fast' | 'single'; singleSourceId?: string; onlyCity?: string }) => {
    // 异步启动抓取立即返回，进度通过事件流推送
    void crawler.run(opts);
    return crawler.getProgress();
  });

  ipcMain.handle('crawl:cancel', () => {
    crawler.cancel();
    return crawler.getProgress();
  });

  ipcMain.handle('crawl:progress', () => crawler.getProgress());

  ipcMain.handle('rules:get-bundle', () => rulesManager.getBundle());
  ipcMain.handle('rules:get-health', () => db.getAllSourceHealth());

  ipcMain.handle('rules:upsert-source', (_, src: SourceConfig) => {
    return rulesManager.upsertSource(src);
  });

  ipcMain.handle('rules:delete-source', (_, sourceId: string) => {
    return rulesManager.deleteSource(sourceId);
  });

  ipcMain.handle('rules:export-local', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: '导出网址规则包（可发给亲属直接拖入导入）',
      defaultPath: `sd-rules-v${rulesManager.getVersion()}.json`,
      filters: [{ name: '规则配置文件', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { canceled: true };
    fs.writeFileSync(filePath, JSON.stringify(rulesManager.getBundle(), null, 2), 'utf-8');
    shell.showItemInFolder(filePath);
    return { canceled: false, filePath };
  });

  ipcMain.handle('rules:import-local', async (_, rawOrPath?: string) => {
    let rawJson = '';
    if (rawOrPath && rawOrPath.trim().startsWith('{')) {
      rawJson = rawOrPath;
    } else if (rawOrPath && fs.existsSync(rawOrPath)) {
      rawJson = fs.readFileSync(rawOrPath, 'utf-8');
    } else {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择新版网址规则配置文件 (.json)',
        filters: [{ name: '规则配置文件', extensions: ['json'] }],
        properties: ['openFile'],
      });
      if (canceled || !filePaths.length) return { canceled: true };
      rawJson = fs.readFileSync(filePaths[0], 'utf-8');
    }
    const updated = rulesManager.applyHotBundle(rawJson);
    return { canceled: false, version: updated.version, sourceCount: updated.sources.length };
  });

  ipcMain.handle('settings:get', () => db.getSettings());
  ipcMain.handle('settings:save', (_, patch: Partial<AppSettings>) => {
    const saved = db.saveSettings(patch);
    scheduleBackgroundTasks();
    return saved;
  });

  // 双层热更新 IPC
  ipcMain.handle('updater:check-all', async () => {
    const [rulesRes, appRes] = await Promise.allSettled([
      updater.checkRulesUpdate(),
      updater.checkAppUpdate(),
    ]);
    return {
      rulesUpdate: rulesRes.status === 'fulfilled' ? rulesRes.value : null,
      rulesError: rulesRes.status === 'rejected' ? String(rulesRes.reason) : null,
      appUpdate: appRes.status === 'fulfilled' ? appRes.value : null,
      appError: appRes.status === 'rejected' ? String(appRes.reason) : null,
    };
  });

  ipcMain.handle('updater:apply-rules', async (_, info: RulesUpdateInfo) => {
    const res = await updater.applyRulesUpdate(info);
    sendToRenderer('data:updated', {});
    return res;
  });

  ipcMain.handle('updater:install-app', async (_, info: AppUpdateInfo) => {
    const installerPath = await updater.downloadAppInstaller(info);
    // 保留当前已安装目录（如 D:\齐鲁编制雷达），升级向导默认回填原路径且仍允许用户自选更改
    const installArgs = app.isPackaged ? [`/D=${path.dirname(process.execPath)}`] : [];
    const child = spawn(installerPath, installArgs, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    setTimeout(() => {
      db.close();
      app.quit();
    }, 800);
    return { started: true, installerPath };
  });

  ipcMain.handle('updater:publish-rules', async (_, opts: PublishRulesOptions | string) => {
    const normalized: PublishRulesOptions =
      typeof opts === 'string' ? { changelog: opts, rolloutAll: true, forceUpdate: false } : opts;
    return updater.publishCurrentRules(normalized);
  });

  ipcMain.handle('updater:publish-app', async (_, opts: PublishAppOptions) => {
    return updater.publishAppUpdate(opts);
  });

  ipcMain.handle('shell:open-external', async (_, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
    return true;
  });
}

async function createMainWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 700,
    title: '齐鲁编制雷达 — 全山东在报编制与国企招聘总汇',
    show: !IS_SMOKE_TEST,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    const indexHtml = path.join(app.getAppPath(), 'dist-renderer', 'index.html');
    await mainWindow.loadFile(indexHtml);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (IS_SMOKE_TEST) {
    // loadFile 已等待页面就绪，等待 React 首屏渲染完成后校验并立即退出释放全部进程
    try {
      await new Promise((r) => setTimeout(r, 1200));
      const rootText = (await mainWindow.webContents.executeJavaScript(
        'document.body ? document.body.innerText.slice(0, 160) : ""'
      )) as string;
      const smokeLog = [
        `SMOKE_TEST_RENDER_OK: ${rootText.replace(/\s+/g, ' ')}`,
        `SMOKE_TEST_SOURCES: ${rulesManager.getSources().length}`,
        `SMOKE_TEST_RULES_VERSION: ${rulesManager.getVersion()}`,
      ].join('\n');
      console.log(smokeLog);
      const smokeOutArg = process.argv.find((a) => a.startsWith('--smoke-out='));
      if (smokeOutArg) {
        fs.writeFileSync(smokeOutArg.slice('--smoke-out='.length), smokeLog, 'utf-8');
      }
    } finally {
      db.close();
      app.exit(0);
    }
  }
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  if (!hasSingleLock || isQuitting) return;
  const userDataDir =
    IS_SMOKE_TEST || IS_LIVE_CRAWL_TEST || IS_STRESS_TEST
      ? fs.mkdtempSync(path.join(os.tmpdir(), 'qilu-radar-test-'))
      : app.getPath('userData');
  const dbPath = path.join(userDataDir, 'radar.db');
  const wasmPath = resolveResourcePath('sql-wasm.wasm');
  const builtinRulesPath = resolveResourcePath('rules-bundle.json');

  db = new RadarDatabase(dbPath, wasmPath);
  await db.init();

  rulesManager = new RulesManager(userDataDir, builtinRulesPath);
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
    app.getVersion(),
    rulesManager,
    () => db.getSettings(),
    (p) => sendToRenderer('updater:progress', p)
  );

  if (IS_STRESS_TEST) {
    // 跨全 7 层抽取 30 个真实山东站点并发扫雷（省+市+区县+高校+医院+国企+聚合），验证零未捕获异常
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
    const prog = await stressCrawler.run({ mode: 'full' });
    const all = db.queryAnnouncements({ tab: 'all' });
    const active = db.queryAnnouncements({ tab: 'active' });
    const outPath = path.join(app.getAppPath(), 'stress-report.txt');
    fs.writeFileSync(
      outPath,
      `STRESS_OK: sources=${prog.completedSources}/${prog.totalSources} ok=${prog.successSources} fail=${prog.failedSources} saved=${all.length} active=${active.length} uncaught=${uncaughtCount}\n`,
      'utf-8'
    );
    db.close();
    app.exit(uncaughtCount === 0 ? 0 : 2);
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
    const prog = await liveCrawler.run({ mode: 'full', skipBackgroundEnrich: true });
    // 顺手实测对抓到的在报公告自动拆解 Excel/Word/PDF 岗位表与正文门槛
    const enrichProg = await liveCrawler.enrichPendingAnnouncements({ limit: 15 });
    const all = db.queryAnnouncements({ tab: 'all' });
    const active = db.queryAnnouncements({ tab: 'active' });
    const health = db.getAllSourceHealth();
    const withReq = all.filter((a) => (a.requirements?.cardBadges?.length || 0) > 0).length;
    const withAtt = all.filter((a) => (a.attachments?.length || 0) > 0).length;
    const totalPositions = all.reduce((s, a) => s + (a.positions?.length || 0), 0);
    const outPath = path.join(app.getAppPath(), 'live-crawl-report.txt');
    const lines = [
      `LIVE_CRAWL_OK: success=${prog.successSources}/${prog.totalSources} totalSaved=${all.length} active=${active.length} withReq=${withReq} withAtt=${withAtt} parsedPositions=${totalPositions} enrichDone=${enrichProg.completed}/${enrichProg.total}`,
      ...all.slice(0, 15).map(
        (a) =>
          `  [${a.status}] [${a.city}${a.county ? '·' + a.county : ''}] [${a.primaryCategory}] ${a.title.slice(0, 36)} | 门槛=${(a.requirements?.cardBadges || []).join('/')} | 附件=${a.attachments?.length || 0} 岗位行=${a.positions?.length || 0}`
      ),
      '--- HEALTH ---',
      ...health.map(
        (h) => `  ${h.sourceId}: ${h.status} HTTP=${h.httpStatus} ${h.latencyMs}ms found=${h.foundCount} ${h.errorMessage || ''}`
      ),
    ];
    fs.writeFileSync(outPath, lines.join('\n'), 'utf-8');
    db.close();
    app.exit(0);
    return;
  }

  registerIpcHandlers();
  await createMainWindow();

  if (!IS_SMOKE_TEST) {
    scheduleBackgroundTasks();
    // 启动 3 秒后静默检查规则库与软件本体是否有新版，发现即弹窗问用户是否更新
    if (db.getSettings().autoCheckUpdateOnStart) {
      setTimeout(() => {
        void silentCheckUpdatesAndPrompt();
      }, 3000);
    }
    // 启动 5 秒后自动静默给本机已有在报公告补全门槛与附件岗位表（无缝升级旧版存量库）
    setTimeout(() => {
      if (!crawler.getProgress().running && !crawler.getEnrichProgress().running) {
        const pending = db.getAnnouncementsNeedingEnrichment(1);
        if (pending.length > 0) {
          void crawler.enrichPendingAnnouncements({ limit: 80 });
        }
      }
    }, 5000);
  }
}).catch((err) => {
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  try {
    const logPath = path.join(app.getPath('userData'), 'startup-error.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.writeFileSync(logPath, `[${new Date().toISOString()}]\n${msg}\n`, 'utf-8');
  } catch {
    // ignore
  }
  if (!IS_SMOKE_TEST && !IS_LIVE_CRAWL_TEST) {
    dialog.showErrorBox('齐鲁编制雷达启动失败', `启动初始化遇到异常，请联系维护者排查：\n\n${msg.slice(0, 400)}`);
  }
  app.exit(1);
});

app.on('before-quit', () => {
  isQuitting = true;
  if (autoCrawlTimer) clearInterval(autoCrawlTimer);
  if (autoUpdateTimer) clearInterval(autoUpdateTimer);
  try {
    if (crawler) crawler.cancel();
  } catch {
    // ignore
  }
  try {
    if (db) db.close();
  } catch {
    // ignore
  }
});

app.on('window-all-closed', () => {
  // 隐身 SPA 渲染辅助窗口销毁时绝不能误触发退出；仅当主界面窗口已全部关闭（且非后台命令行测试模式）时退出
  if (IS_STRESS_TEST || IS_LIVE_CRAWL_TEST) return;
  if (mainWindow && !mainWindow.isDestroyed()) return;
  isQuitting = true;
  app.quit();
});
