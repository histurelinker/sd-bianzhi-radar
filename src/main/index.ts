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

const IS_SMOKE_TEST = process.argv.includes('--smoke-test');
const IS_LIVE_CRAWL_TEST = process.argv.includes('--live-crawl-test');
const IS_STRESS_TEST = process.argv.includes('--stress-crawl-test');
const HOT_TEST_DATA_ARG = process.argv.find((a) => a.startsWith('--hot-test-user-data='));

// 遵循 Windows GUI 单实例锁规范：在任何热更状态变更前就抢锁，防止二次拉起误计入启动尝试次数
let hasSingleLock = true;
if (!IS_SMOKE_TEST && !IS_LIVE_CRAWL_TEST && !IS_STRESS_TEST) {
  hasSingleLock = app.requestSingleInstanceLock();
  if (!hasSingleLock) {
    app.exit(0);
  }
}

function resolveShellResourcePath(fileName: string): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, fileName);
  }
  if (fileName === 'sql-wasm.wasm') {
    return path.join(app.getAppPath(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  }
  return path.join(app.getAppPath(), 'resources', fileName);
}

function appendBootstrapLog(userDataDir: string, message: string): void {
  try {
    const logPath = path.join(userDataDir, 'hot-app', 'bootstrap.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`, 'utf-8');
  } catch {
    // ignore
  }
}

if (hasSingleLock) {
  const shellAppPath = app.getAppPath();
  const builtinAppVersion = app.getVersion();
  const builtinRulesPath = resolveShellResourcePath('rules-bundle.json');
  const sqlWasmPath = resolveShellResourcePath('sql-wasm.wasm');

  const userDataDir = HOT_TEST_DATA_ARG
    ? HOT_TEST_DATA_ARG.slice('--hot-test-user-data='.length)
    : IS_SMOKE_TEST || IS_LIVE_CRAWL_TEST || IS_STRESS_TEST
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'qilu-radar-test-'))
    : app.getPath('userData');

  const hotAppManager = new HotAppManager(userDataDir, builtinAppVersion, RUNTIME_COMPAT_VERSION);
  installShellNodeModulePathHook(shellAppPath, hotAppManager.rootDir);

  const buildContext = (target: HotAppBootTarget): RuntimeLaunchContext => ({
    effectiveAppVersion: target.version,
    builtinAppVersion,
    runtimeCompat: RUNTIME_COMPAT_VERSION,
    isHotLoaded: target.isHotLoaded,
    appCodeRoot: target.codeRoot,
    preloadPath: target.preloadPath,
    rendererIndexHtml: target.rendererIndexHtml,
    builtinRulesPath: target.rulesBundlePath,
    sqlWasmPath,
    userDataDir,
    isSmokeTest: IS_SMOKE_TEST,
    isLiveCrawlTest: IS_LIVE_CRAWL_TEST,
    isStressTest: IS_STRESS_TEST,
    hotAppManager,
    confirmBootHealthy: () => {
      hotAppManager.confirmBootHealthy(target.version, target.isHotLoaded);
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

  let target = hotAppManager.resolveBootTarget(shellAppPath, builtinRulesPath);
  try {
    launchTarget(target);
  } catch (err) {
    const errMsg = err instanceof Error ? err.stack || err.message : String(err);
    appendBootstrapLog(userDataDir, `启动版本 v${target.version} (hot=${target.isHotLoaded}) 失败，自动回滚：${errMsg}`);
    if (target.isHotLoaded) {
      target = hotAppManager.markFailedAndGetFallback(target.version, shellAppPath, builtinRulesPath);
      try {
        launchTarget(target);
      } catch (err2) {
        const err2Msg = err2 instanceof Error ? err2.stack || err2.message : String(err2);
        appendBootstrapLog(userDataDir, `回退版本 v${target.version} 仍失败，强制回退内置版：${err2Msg}`);
        const builtinTarget: HotAppBootTarget = {
          isHotLoaded: false,
          version: builtinAppVersion,
          codeRoot: shellAppPath,
          entryJsPath: path.join(shellAppPath, 'dist-electron', 'main', 'app-main.js'),
          preloadPath: path.join(shellAppPath, 'dist-electron', 'preload', 'index.js'),
          rendererIndexHtml: path.join(shellAppPath, 'dist-renderer', 'index.html'),
          rulesBundlePath: builtinRulesPath,
          isTrial: false,
        };
        launchTarget(builtinTarget);
      }
    } else {
      throw err;
    }
  }
}
