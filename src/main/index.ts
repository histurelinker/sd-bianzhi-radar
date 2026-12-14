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
  PublishAppOptions,
  PublishRulesOptions,
  RulesUpdateInfo,
  SourceConfig,
} from '../shared/types';
import { CrawlEngine } from './crawler/engine';
import { FetchResponse, registerElectronNetworkHooks } from './crawler/http-client';
import { RulesManager } from './rules-manager';
import { RadarDatabase } from './storage/db';
import { HotUpdater } from './updater/hot-updater';

const IS_SMOKE_TEST = process.argv.includes('--smoke-test');
const IS_LIVE_CRAWL_TEST = process.argv.includes('--live-crawl-test');

// 遵循 Windows GUI 单实例锁规范：仅在非测试模式下锁定单实例
if (!IS_SMOKE_TEST && !IS_LIVE_CRAWL_TEST) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  }
}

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
 * 注册 Electron Chromium 网络回退（兼容开启代理的特殊环境）与隐身 SPA 动态页面渲染器
 */
function setupElectronCrawlerHooks(): void {
  const netFallback = async (url: string, timeoutMs: number): Promise<FetchResponse> => {
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await net.fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept-Language': 'zh-CN,zh;q=0.9',
        },
        signal: controller.signal,
      });
      const body = await res.text();
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return {
        status: res.status,
        finalUrl: res.url || url,
        body,
        headers,
        latencyMs: Date.now() - t0,
      };
    } finally {
      clearTimeout(timer);
    }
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

  registerElectronNetworkHooks(netFallback, spaRenderer);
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

  // 每 4 小时静默检测规则库与软件本体更新，有新版本立即向界面推送提示框
  autoUpdateTimer = setInterval(() => {
    void silentCheckUpdatesAndPrompt();
  }, 4 * 3600 * 1000);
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

  ipcMain.handle('announcements:export-excel', async (_, filter: AnnouncementFilter) => {
    const list = db.queryAnnouncements(filter);
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: '导出山东在报编制岗位表',
      defaultPath: `齐鲁编制雷达-在报岗位-${new Date().toISOString().slice(0, 10)}.xlsx`,
      filters: [{ name: 'Excel 表格', extensions: ['xlsx'] }],
    });
    if (canceled || !filePath) return { canceled: true };
    db.exportToExcel(list, filePath);
    shell.showItemInFolder(filePath);
    return { canceled: false, filePath, count: list.length };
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
  const userDataDir =
    IS_SMOKE_TEST || IS_LIVE_CRAWL_TEST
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
    () => sendToRenderer('data:updated', {})
  );

  updater = new HotUpdater(
    app.getVersion(),
    rulesManager,
    () => db.getSettings(),
    (p) => sendToRenderer('updater:progress', p)
  );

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
    const prog = await liveCrawler.run({ mode: 'full' });
    const all = db.queryAnnouncements({ tab: 'all' });
    const active = db.queryAnnouncements({ tab: 'active' });
    const health = db.getAllSourceHealth();
    const outPath = path.join(app.getAppPath(), 'live-crawl-report.txt');
    const lines = [
      `LIVE_CRAWL_OK: success=${prog.successSources}/${prog.totalSources} totalSaved=${all.length} active=${active.length}`,
      ...all.slice(0, 12).map(
        (a) =>
          `  [${a.status}] [${a.city}${a.county ? '·' + a.county : ''}] [${a.primaryCategory}] ${a.title.slice(0, 40)} | 截止=${a.regEndAt || '无'} | ${a.sourceName}`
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

app.on('window-all-closed', () => {
  if (db) db.close();
  app.quit();
});
