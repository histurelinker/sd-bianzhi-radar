import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import type { RuntimeLaunchContext } from './app-main';
import {
  HotAppBootTarget,
  HotAppManager,
  installShellNodeModulePathHook,
  RUNTIME_COMPAT_VERSION,
} from './updater/hot-app-manager';
import { TRUSTED_UPDATE_PUBLIC_KEYS, verifySignedManifest } from '../shared/update-crypto';

const ALLOW_PACKAGED_TEST_FLAGS = !app.isPackaged || process.env.QILU_ALLOW_TEST_FLAGS === '1';
const IS_SMOKE_TEST = process.argv.includes('--smoke-test');
const IS_LIVE_CRAWL_TEST = ALLOW_PACKAGED_TEST_FLAGS && process.argv.includes('--live-crawl-test');
const IS_STRESS_TEST = ALLOW_PACKAGED_TEST_FLAGS && process.argv.includes('--stress-crawl-test');
const IS_RELAUNCH_WAIT = process.argv.includes('--relaunch-wait');
const HOT_TEST_DATA_ARG = ALLOW_PACKAGED_TEST_FLAGS
  ? process.argv.find((a) => a.startsWith('--hot-test-user-data='))
  : undefined;

// 注册 Windows AUMID 保障通知图标、名称与点击唤醒可靠生效（M04）
if (process.platform === 'win32') {
  app.setAppUserModelId('com.histurelinker.sdbianzhiradar');
}

function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, ms);
}

// 遵循 Windows GUI 单实例锁规范：
// 热更重启带 --relaunch-wait 时，容忍旧进程退出释放锁的短暂窗口（150ms × 20 = 3s），防重启打不开（P1-5）
let hasSingleLock = true;
if (!IS_SMOKE_TEST && !IS_LIVE_CRAWL_TEST && !IS_STRESS_TEST) {
  hasSingleLock = app.requestSingleInstanceLock();
  if (!hasSingleLock && IS_RELAUNCH_WAIT) {
    for (let i = 0; i < 20; i += 1) {
      sleepSync(150);
      hasSingleLock = app.requestSingleInstanceLock();
      if (hasSingleLock) break;
    }
  }
  if (!hasSingleLock) {
    app.exit(0);
  }
}

function resolveShellResourcePath(...segments: string[]): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, ...segments);
  }
  const joined = segments.join('/');
  if (joined === 'sql-wasm.wasm') {
    return path.join(app.getAppPath(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  }
  if (segments[0] === 'pdfjs') {
    return path.join(app.getAppPath(), 'node_modules', 'pdfjs-dist', ...segments.slice(1));
  }
  return path.join(app.getAppPath(), 'resources', ...segments);
}

function appendBootstrapLog(userDataDir: string, message: string): void {
  try {
    const logPath = path.join(userDataDir, 'hot-app', 'bootstrap.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    // 超过 2 MB 滚动截断
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 2 * 1024 * 1024) {
      const old = `${logPath}.1`;
      if (fs.existsSync(old)) fs.unlinkSync(old);
      fs.renameSync(logPath, old);
    }
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`, 'utf-8');
  } catch {
    // ignore
  }
}

if (hasSingleLock) {
  const shellAppPath = app.getAppPath();
  const resolveBuiltinAppVersion = (): string => {
    if (!app.isPackaged) {
      try {
        const pkgPath = path.join(shellAppPath, 'package.json');
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
          if (pkg.version && /^\d+\.\d+\.\d+/.test(pkg.version)) {
            return pkg.version;
          }
        }
      } catch {
        // fallback below
      }
    }
    return app.getVersion();
  };
  const builtinAppVersion = resolveBuiltinAppVersion();
  const builtinRulesPath = resolveShellResourcePath('rules-bundle.json');
  const sqlWasmPath = resolveShellResourcePath('sql-wasm.wasm');
  const workerScriptPath = resolveShellResourcePath('workers', 'attachment-worker.mjs');
  const ocrScriptPath = resolveShellResourcePath('scripts', 'win-ocr.ps1');
  const pdfjsResourcesDir = resolveShellResourcePath('pdfjs');
  const baseNodeModulesPath = path.join(shellAppPath, 'node_modules');

  const userDataDir = HOT_TEST_DATA_ARG
    ? HOT_TEST_DATA_ARG.slice('--hot-test-user-data='.length)
    : IS_SMOKE_TEST || IS_LIVE_CRAWL_TEST || IS_STRESS_TEST
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'qilu-radar-test-'))
    : app.getPath('userData');

  const hotAppManager = new HotAppManager(userDataDir, builtinAppVersion, RUNTIME_COMPAT_VERSION);
  installShellNodeModulePathHook(shellAppPath, hotAppManager.rootDir);

  const buildContext = (target: HotAppBootTarget): RuntimeLaunchContext => ({
    bootId: target.bootId,
    bootPhase: target.bootPhase,
    isTrial: target.isTrial,
    safeModeReason: target.safeModeReason,
    effectiveAppVersion: target.version,
    builtinAppVersion,
    runtimeCompat: RUNTIME_COMPAT_VERSION,
    isHotLoaded: target.isHotLoaded,
    appCodeRoot: target.codeRoot,
    shellAppPath,
    baseNodeModulesPath,
    workerScriptPath,
    ocrScriptPath,
    pdfjsResourcesDir,
    preloadPath: target.preloadPath,
    rendererIndexHtml: target.rendererIndexHtml,
    builtinRulesPath: target.rulesBundlePath,
    shellBuiltinRulesPath: builtinRulesPath,
    sqlWasmPath,
    userDataDir,
    isSmokeTest: IS_SMOKE_TEST,
    isLiveCrawlTest: IS_LIVE_CRAWL_TEST,
    isStressTest: IS_STRESS_TEST,
    hotAppManager,
    trustedUpdatePublicKeys: TRUSTED_UPDATE_PUBLIC_KEYS,
    verifySignedManifestBase: verifySignedManifest,
    confirmBootHealthy: (receivedBootId?: string) => {
      return hotAppManager.confirmBootHealthy(
        target.version,
        target.isHotLoaded,
        receivedBootId || target.bootId
      );
    },
    markNormalShutdown: () => {
      hotAppManager.markNormalShutdown(target.bootId);
    },
    reportAsyncBootFailureAndRollback: (reason: string) => {
      appendBootstrapLog(
        userDataDir,
        `异步启动/渲染失败 v${target.version} (hot=${target.isHotLoaded}, bootId=${target.bootId}): ${reason}`
      );
      const { shouldRelaunch } = hotAppManager.markFailedAndGetFallback(
        target.version,
        shellAppPath,
        builtinRulesPath,
        reason,
        target.bootId
      );
      return shouldRelaunch;
    },
  });

  const launchTarget = (target: HotAppBootTarget): void => {
    const ctx = buildContext(target);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const entryMod = (target.isHotLoaded ? require(target.entryJsPath) : require('./app-main')) as {
      startRadarApp?: (c: RuntimeLaunchContext) => void;
    };
    if (typeof entryMod?.startRadarApp !== 'function') {
      throw new Error(`入口模块缺少 startRadarApp: ${target.entryJsPath}`);
    }
    entryMod.startRadarApp(ctx);
  };

  let target: HotAppBootTarget;
  try {
    target = hotAppManager.resolveBootTarget(shellAppPath, builtinRulesPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    appendBootstrapLog(userDataDir, `resolveBootTarget 失败，切入底座安全模式：${msg}`);
    try {
      target = hotAppManager.enterSafeMode(null, shellAppPath, builtinRulesPath, `启动状态读取失败: ${msg}`);
    } catch {
      target = {
        version: builtinAppVersion,
        isHotLoaded: false,
        isTrial: false,
        bootId: `boot-safe-mem-${Date.now()}`,
        bootPhase: 'safe_mode',
        safeModeReason: `启动状态读取失败: ${msg}`,
        codeRoot: shellAppPath,
        entryJsPath: path.join(shellAppPath, 'dist-electron', 'main', 'app-main.js'),
        preloadPath: path.join(shellAppPath, 'dist-electron', 'preload', 'index.js'),
        rendererIndexHtml: path.join(shellAppPath, 'dist-renderer', 'index.html'),
        rulesBundlePath: builtinRulesPath,
      };
    }
  }
  try {
    launchTarget(target);
  } catch (err) {
    const errMsg = err instanceof Error ? err.stack || err.message : String(err);
    appendBootstrapLog(userDataDir, `启动版本 v${target.version} (hot=${target.isHotLoaded}) 同步失败，自动回滚：${errMsg}`);
    if (target.isHotLoaded) {
      const fb = hotAppManager.markFailedAndGetFallback(
        target.version,
        shellAppPath,
        builtinRulesPath,
        errMsg,
        target.bootId
      );
      target = fb.target;
      try {
        launchTarget(target);
      } catch (err2) {
        const err2Msg = err2 instanceof Error ? err2.stack || err2.message : String(err2);
        appendBootstrapLog(userDataDir, `回退版本 v${target.version} 仍失败，进入安全恢复模式：${err2Msg}`);
        const safeTarget = hotAppManager.enterSafeMode(
          target.isHotLoaded ? target.version : null,
          shellAppPath,
          builtinRulesPath,
          err2Msg.slice(0, 400)
        );
        launchTarget(safeTarget);
      }
    } else {
      throw err;
    }
  }
}
