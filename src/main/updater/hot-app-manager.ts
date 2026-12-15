import crypto from 'node:crypto';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import zlib from 'node:zlib';
import { compareDotVersions } from '../rules-manager';

/**
 * 底座运行环境兼容代号：
 * - 日常改前端界面、抓取逻辑、筛选算法、解析规则、网址库均保持不变，走 ~0.3 MB 轻量代码秒更；
 * - 仅当升级 Electron 主版本或新增生产依赖（node_modules）时递增此版本号，自动触发完整安装包升级。
 */
export const RUNTIME_COMPAT_VERSION = 1;

export interface HotAppPatchEntry {
  encoding: 'utf8' | 'base64';
  content: string;
}

export interface HotAppPatchArchive {
  format: 'radar-hot-patch-v1';
  version: string;
  runtimeCompat: number;
  builtAt: string;
  rulesVersion: string;
  files: Record<string, HotAppPatchEntry>;
}

export interface HotAppPatchMeta {
  version: string;
  runtimeCompat: number;
  sha256: string;
  rulesVersion: string;
  stagedAt: string;
}

export interface HotAppState {
  activeVersion: string | null;
  lastGoodVersion: string | null;
  pendingVersion: string | null;
  trialVersion: string | null;
  trialAttempts: number;
  badVersions: string[];
  updatedAt: string;
}

export interface HotAppBootTarget {
  isHotLoaded: boolean;
  version: string;
  codeRoot: string;
  entryJsPath: string;
  preloadPath: string;
  rendererIndexHtml: string;
  rulesBundlePath: string;
  isTrial: boolean;
}

const MAX_TRIAL_ATTEMPTS = 2;

const REQUIRED_PATCH_FILES = [
  'dist-electron/main/app-main.js',
  'dist-electron/preload/index.js',
  'dist-renderer/index.html',
  'resources/rules-bundle.json',
];

const TEXT_EXTENSIONS = new Set([
  '.js',
  '.cjs',
  '.mjs',
  '.json',
  '.html',
  '.css',
  '.svg',
  '.txt',
  '.xml',
]);

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function defaultState(): HotAppState {
  return {
    activeVersion: null,
    lastGoodVersion: null,
    pendingVersion: null,
    trialVersion: null,
    trialAttempts: 0,
    badVersions: [],
    updatedAt: new Date().toISOString(),
  };
}

function isSafeRelativePosixPath(rel: string): boolean {
  if (!rel || typeof rel !== 'string') return false;
  if (rel.startsWith('/') || rel.startsWith('\\') || rel.includes('\\')) return false;
  if (/^[a-zA-Z]:/.test(rel)) return false;
  const parts = rel.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return false;
  return true;
}

function collectFilesRecursive(baseDir: string, relPrefix: string, excludeMap: boolean): string[] {
  if (!fs.existsSync(baseDir)) return [];
  const results: string[] = [];
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  for (const ent of entries) {
    const abs = path.join(baseDir, ent.name);
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      results.push(...collectFilesRecursive(abs, rel, excludeMap));
    } else if (ent.isFile()) {
      if (excludeMap && ent.name.endsWith('.map')) continue;
      results.push(rel);
    }
  }
  return results;
}

/**
 * 将编译产物打包成单个高压缩比 `.json.gz` 轻量热更包（通常约 0.25~0.45 MB）
 */
export function buildHotPatchBuffer(
  projectRoot: string,
  version: string,
  runtimeCompat = RUNTIME_COMPAT_VERSION
): { buffer: Buffer; sha256: string; fileCount: number; rulesVersion: string } {
  const files: Record<string, HotAppPatchEntry> = {};
  const groups: Array<{ dir: string; prefix: string }> = [
    { dir: path.join(projectRoot, 'dist-renderer'), prefix: 'dist-renderer' },
    { dir: path.join(projectRoot, 'dist-electron', 'main'), prefix: 'dist-electron/main' },
    { dir: path.join(projectRoot, 'dist-electron', 'preload'), prefix: 'dist-electron/preload' },
    { dir: path.join(projectRoot, 'dist-electron', 'shared'), prefix: 'dist-electron/shared' },
  ];

  for (const g of groups) {
    const relList = collectFilesRecursive(g.dir, g.prefix, true);
    for (const rel of relList) {
      const abs = path.join(projectRoot, ...rel.split('/'));
      const ext = path.extname(rel).toLowerCase();
      if (TEXT_EXTENSIONS.has(ext)) {
        files[rel] = { encoding: 'utf8', content: fs.readFileSync(abs, 'utf-8') };
      } else {
        files[rel] = { encoding: 'base64', content: fs.readFileSync(abs).toString('base64') };
      }
    }
  }

  const rulesAbs = path.join(projectRoot, 'resources', 'rules-bundle.json');
  const rulesRaw = fs.readFileSync(rulesAbs, 'utf-8');
  const rulesParsed = JSON.parse(rulesRaw) as { version?: string };
  files['resources/rules-bundle.json'] = { encoding: 'utf8', content: rulesRaw };

  for (const reqFile of REQUIRED_PATCH_FILES) {
    if (!files[reqFile]) {
      throw new Error(`轻量热更包缺少关键入口文件：${reqFile}`);
    }
  }

  const archive: HotAppPatchArchive = {
    format: 'radar-hot-patch-v1',
    version,
    runtimeCompat,
    builtAt: new Date().toISOString(),
    rulesVersion: rulesParsed.version || '',
    files,
  };

  const rawJsonBuf = Buffer.from(JSON.stringify(archive), 'utf-8');
  const gzBuf = zlib.gzipSync(rawJsonBuf, { level: 9 });
  return {
    buffer: gzBuf,
    sha256: sha256Hex(gzBuf),
    fileCount: Object.keys(files).length,
    rulesVersion: archive.rulesVersion,
  };
}

let nodePathHookInstalled = false;

/**
 * 让外置热更目录（userData/hot-app/versions/<ver>）里的 JS 模块能够无缝 require
 * 壳程序 app.asar/node_modules 中的生产依赖（cheerio/xlsx/sql.js/pdf-parse 等）。
 */
export function installShellNodeModulePathHook(shellAppPath: string, hotRootDir: string): void {
  const shellNodeModules = path.join(shellAppPath, 'node_modules');
  const curNodePath = process.env.NODE_PATH || '';
  const sep = path.delimiter;
  const parts = curNodePath ? curNodePath.split(sep) : [];
  if (!parts.includes(shellNodeModules)) {
    process.env.NODE_PATH = [shellNodeModules, ...parts].join(sep);
    const modAny = Module as unknown as { _initPaths?: () => void };
    if (typeof modAny._initPaths === 'function') {
      modAny._initPaths();
    }
  }

  if (nodePathHookInstalled) return;
  nodePathHookInstalled = true;

  const modInternal = Module as unknown as {
    _nodeModulePaths?: (from: string) => string[];
  };
  const origNodeModulePaths = modInternal._nodeModulePaths;
  if (typeof origNodeModulePaths === 'function') {
    const normalizedHotRoot = path.resolve(hotRootDir).toLowerCase();
    modInternal._nodeModulePaths = function patchedNodeModulePaths(from: string): string[] {
      const list = origNodeModulePaths.call(this, from);
      const resolved = path.resolve(from).toLowerCase();
      if (resolved.startsWith(normalizedHotRoot) && !list.includes(shellNodeModules)) {
        return [...list, shellNodeModules];
      }
      return list;
    };
  }
}

export class HotAppManager {
  readonly rootDir: string;
  readonly versionsDir: string;
  readonly statePath: string;

  constructor(
    private readonly userDataDir: string,
    readonly builtinAppVersion: string,
    readonly runtimeCompat = RUNTIME_COMPAT_VERSION
  ) {
    this.rootDir = path.join(userDataDir, 'hot-app');
    this.versionsDir = path.join(this.rootDir, 'versions');
    this.statePath = path.join(this.rootDir, 'state.json');
  }

  readState(): HotAppState {
    if (!fs.existsSync(this.statePath)) {
      return defaultState();
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf-8')) as Partial<HotAppState>;
      return {
        activeVersion: typeof raw.activeVersion === 'string' ? raw.activeVersion : null,
        lastGoodVersion: typeof raw.lastGoodVersion === 'string' ? raw.lastGoodVersion : null,
        pendingVersion: typeof raw.pendingVersion === 'string' ? raw.pendingVersion : null,
        trialVersion: typeof raw.trialVersion === 'string' ? raw.trialVersion : null,
        trialAttempts: typeof raw.trialAttempts === 'number' && Number.isFinite(raw.trialAttempts) ? raw.trialAttempts : 0,
        badVersions: Array.isArray(raw.badVersions)
          ? raw.badVersions.filter((v): v is string => typeof v === 'string')
          : [],
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      };
    } catch {
      return defaultState();
    }
  }

  private writeState(state: HotAppState): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
    state.updatedAt = new Date().toISOString();
    const tmp = `${this.statePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, this.statePath);
  }

  getVersionDir(version: string): string {
    return path.join(this.versionsDir, version);
  }

  isBadVersion(version: string): boolean {
    return this.readState().badVersions.includes(version);
  }

  getStagedPendingVersion(): string | null {
    const st = this.readState();
    if (!st.pendingVersion) return null;
    if (st.badVersions.includes(st.pendingVersion)) return null;
    if (!this.isVersionDirValid(st.pendingVersion)) return null;
    return st.pendingVersion;
  }

  isVersionDirValid(version: string): boolean {
    const dir = this.getVersionDir(version);
    const metaPath = path.join(dir, 'patch-meta.json');
    if (!fs.existsSync(metaPath)) return false;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Partial<HotAppPatchMeta>;
      if (meta.version !== version) return false;
      if (meta.runtimeCompat !== this.runtimeCompat) return false;
      for (const reqFile of REQUIRED_PATCH_FILES) {
        if (!fs.existsSync(path.join(dir, ...reqFile.split('/')))) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 校验并原子解包轻量热更包至 userData/hot-app/versions/<version>，标记为 pendingVersion
   */
  stagePatchArchive(
    gzBuf: Buffer,
    expectedSha256?: string,
    expectedVersion?: string
  ): { version: string; rulesVersion: string; versionDir: string } {
    const actualSha = sha256Hex(gzBuf);
    if (expectedSha256 && actualSha.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw new Error(
        `轻量更新包完整性校验失败（期望 ${expectedSha256.slice(0, 8)}，实得 ${actualSha.slice(0, 8)}）`
      );
    }

    const rawJson = zlib.gunzipSync(gzBuf).toString('utf-8');
    const archive = JSON.parse(rawJson) as Partial<HotAppPatchArchive>;
    if (archive.format !== 'radar-hot-patch-v1' || !archive.version || !archive.files) {
      throw new Error('轻量更新包格式无效');
    }
    if (expectedVersion && archive.version !== expectedVersion) {
      throw new Error(`轻量更新包版本号不匹配（期望 ${expectedVersion}，实得 ${archive.version}）`);
    }
    if (archive.runtimeCompat !== this.runtimeCompat) {
      throw new Error(
        `该更新需要新版软件底座（底座要求 v${archive.runtimeCompat}，当前 v${this.runtimeCompat}），请走完整安装包升级`
      );
    }
    if (compareDotVersions(archive.version, this.builtinAppVersion) <= 0) {
      throw new Error(`当前内置版本 (${this.builtinAppVersion}) 已不低于热更包版本 (${archive.version})`);
    }
    if (this.isBadVersion(archive.version)) {
      throw new Error(`版本 v${archive.version} 曾启动异常已被自动屏蔽`);
    }

    for (const reqFile of REQUIRED_PATCH_FILES) {
      if (!archive.files[reqFile]) {
        throw new Error(`轻量更新包缺少关键文件：${reqFile}`);
      }
    }

    fs.mkdirSync(this.versionsDir, { recursive: true });
    const tmpDir = path.join(this.versionsDir, `${archive.version}.tmp-${Date.now()}`);
    const finalDir = this.getVersionDir(archive.version);

    try {
      fs.mkdirSync(tmpDir, { recursive: true });
      const resolvedTmp = path.resolve(tmpDir);
      for (const [relPath, entry] of Object.entries(archive.files)) {
        if (!isSafeRelativePosixPath(relPath)) {
          throw new Error(`轻量更新包包含非法路径：${relPath}`);
        }
        const outAbs = path.resolve(tmpDir, ...relPath.split('/'));
        if (!outAbs.startsWith(resolvedTmp + path.sep)) {
          throw new Error(`轻量更新包路径越界：${relPath}`);
        }
        fs.mkdirSync(path.dirname(outAbs), { recursive: true });
        if (entry.encoding === 'base64') {
          fs.writeFileSync(outAbs, Buffer.from(entry.content, 'base64'));
        } else {
          fs.writeFileSync(outAbs, entry.content, 'utf-8');
        }
      }

      const meta: HotAppPatchMeta = {
        version: archive.version,
        runtimeCompat: archive.runtimeCompat,
        sha256: actualSha,
        rulesVersion: archive.rulesVersion || '',
        stagedAt: new Date().toISOString(),
      };
      fs.writeFileSync(path.join(tmpDir, 'patch-meta.json'), JSON.stringify(meta, null, 2), 'utf-8');

      if (fs.existsSync(finalDir)) {
        fs.rmSync(finalDir, { recursive: true, force: true });
      }
      fs.renameSync(tmpDir, finalDir);
    } catch (err) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
      throw err;
    }

    const state = this.readState();
    state.pendingVersion = archive.version;
    this.writeState(state);

    return {
      version: archive.version,
      rulesVersion: archive.rulesVersion || '',
      versionDir: finalDir,
    };
  }

  private buildTargetFromVersion(version: string, isTrial: boolean): HotAppBootTarget {
    const dir = this.getVersionDir(version);
    return {
      isHotLoaded: true,
      version,
      codeRoot: dir,
      entryJsPath: path.join(dir, 'dist-electron', 'main', 'app-main.js'),
      preloadPath: path.join(dir, 'dist-electron', 'preload', 'index.js'),
      rendererIndexHtml: path.join(dir, 'dist-renderer', 'index.html'),
      rulesBundlePath: path.join(dir, 'resources', 'rules-bundle.json'),
      isTrial,
    };
  }

  private buildBuiltinTarget(shellAppPath: string, builtinRulesPath: string): HotAppBootTarget {
    return {
      isHotLoaded: false,
      version: this.builtinAppVersion,
      codeRoot: shellAppPath,
      entryJsPath: path.join(shellAppPath, 'dist-electron', 'main', 'app-main.js'),
      preloadPath: path.join(shellAppPath, 'dist-electron', 'preload', 'index.js'),
      rendererIndexHtml: path.join(shellAppPath, 'dist-renderer', 'index.html'),
      rulesBundlePath: builtinRulesPath,
      isTrial: false,
    };
  }

  private isHotVersionEligible(ver: string | null, badVersions: string[]): ver is string {
    if (!ver) return false;
    if (badVersions.includes(ver)) return false;
    if (compareDotVersions(ver, this.builtinAppVersion) <= 0) return false;
    return this.isVersionDirValid(ver);
  }

  /**
   * 启动阶段决策：
   * 1) 若刚安装了更新的完整安装程序（builtin >= 热更版本），自动清理过期热更并启用内置版；
   * 2) 若存在已预下载好的 pendingVersion，晋升为 trialVersion 试运行；
   * 3) 若上次 trialVersion 连续 2 次启动均未确认健康（崩溃/白屏），自动拉黑并回滚到 lastGoodVersion 或内置版；
   * 4) 否则加载 activeVersion（或内置版）。
   */
  resolveBootTarget(shellAppPath: string, builtinRulesPath: string): HotAppBootTarget {
    const state = this.readState();
    let dirty = false;

    // 1. 完整安装包升级后自动淘汰旧热更指针
    if (state.activeVersion && compareDotVersions(state.activeVersion, this.builtinAppVersion) <= 0) {
      state.activeVersion = null;
      dirty = true;
    }
    if (state.lastGoodVersion && compareDotVersions(state.lastGoodVersion, this.builtinAppVersion) <= 0) {
      state.lastGoodVersion = null;
      dirty = true;
    }
    if (state.pendingVersion && compareDotVersions(state.pendingVersion, this.builtinAppVersion) <= 0) {
      state.pendingVersion = null;
      dirty = true;
    }
    if (state.trialVersion && compareDotVersions(state.trialVersion, this.builtinAppVersion) <= 0) {
      state.trialVersion = null;
      state.trialAttempts = 0;
      dirty = true;
    }

    // 2. 检查待生效的预下载版本
    if (this.isHotVersionEligible(state.pendingVersion, state.badVersions)) {
      state.trialVersion = state.pendingVersion;
      state.trialAttempts = 0;
      state.pendingVersion = null;
      dirty = true;
    } else if (state.pendingVersion) {
      state.pendingVersion = null;
      dirty = true;
    }

    // 3. 试运行版本健康熔断与回滚保护
    if (state.trialVersion) {
      if (!this.isHotVersionEligible(state.trialVersion, state.badVersions)) {
        state.trialVersion = null;
        state.trialAttempts = 0;
        dirty = true;
      } else if (state.trialAttempts >= MAX_TRIAL_ATTEMPTS) {
        // 连续启动失败，自动屏蔽该坏版本并回滚
        if (!state.badVersions.includes(state.trialVersion)) {
          state.badVersions.push(state.trialVersion);
        }
        state.trialVersion = null;
        state.trialAttempts = 0;
        if (this.isHotVersionEligible(state.lastGoodVersion, state.badVersions)) {
          state.activeVersion = state.lastGoodVersion;
        } else {
          state.activeVersion = null;
        }
        this.writeState(state);
        this.pruneObsoleteVersions(state);
        if (state.activeVersion) {
          return this.buildTargetFromVersion(state.activeVersion, false);
        }
        return this.buildBuiltinTarget(shellAppPath, builtinRulesPath);
      } else {
        state.trialAttempts += 1;
        this.writeState(state);
        return this.buildTargetFromVersion(state.trialVersion, true);
      }
    }

    // 4. 常规运行版本
    if (this.isHotVersionEligible(state.activeVersion, state.badVersions)) {
      if (dirty) this.writeState(state);
      return this.buildTargetFromVersion(state.activeVersion, false);
    }

    if (this.isHotVersionEligible(state.lastGoodVersion, state.badVersions)) {
      state.activeVersion = state.lastGoodVersion;
      this.writeState(state);
      return this.buildTargetFromVersion(state.lastGoodVersion, false);
    }

    if (dirty || state.activeVersion !== null) {
      state.activeVersion = null;
      this.writeState(state);
      this.pruneObsoleteVersions(state);
    }
    return this.buildBuiltinTarget(shellAppPath, builtinRulesPath);
  }

  /**
   * 同步加载热更入口直接抛错时，立刻拉黑该坏版本并返回安全回退目标（同进程不崩溃）
   */
  markFailedAndGetFallback(
    failedVersion: string,
    shellAppPath: string,
    builtinRulesPath: string
  ): HotAppBootTarget {
    const state = this.readState();
    if (!state.badVersions.includes(failedVersion)) {
      state.badVersions.push(failedVersion);
    }
    if (state.trialVersion === failedVersion) {
      state.trialVersion = null;
      state.trialAttempts = 0;
    }
    if (state.pendingVersion === failedVersion) {
      state.pendingVersion = null;
    }
    if (state.activeVersion === failedVersion) {
      state.activeVersion = null;
    }
    if (
      state.lastGoodVersion &&
      state.lastGoodVersion !== failedVersion &&
      this.isHotVersionEligible(state.lastGoodVersion, state.badVersions)
    ) {
      state.activeVersion = state.lastGoodVersion;
      this.writeState(state);
      return this.buildTargetFromVersion(state.lastGoodVersion, false);
    }
    this.writeState(state);
    return this.buildBuiltinTarget(shellAppPath, builtinRulesPath);
  }

  /**
   * 主窗口首次成功渲染后调用：确认当前版本健康，转正并清理历史冗余版本目录
   */
  confirmBootHealthy(runningVersion: string, isHotLoaded: boolean): void {
    const state = this.readState();
    let changed = false;

    if (isHotLoaded) {
      if (state.trialVersion === runningVersion) {
        state.activeVersion = runningVersion;
        state.lastGoodVersion = runningVersion;
        state.trialVersion = null;
        state.trialAttempts = 0;
        changed = true;
      } else if (state.activeVersion === runningVersion && state.lastGoodVersion !== runningVersion) {
        state.lastGoodVersion = runningVersion;
        changed = true;
      }
    }

    if (changed) {
      this.writeState(state);
    }
    this.pruneObsoleteVersions(state);
  }

  private pruneObsoleteVersions(state: HotAppState): void {
    if (!fs.existsSync(this.versionsDir)) return;
    const keep = new Set<string>();
    if (state.activeVersion) keep.add(state.activeVersion);
    if (state.lastGoodVersion) keep.add(state.lastGoodVersion);
    if (state.pendingVersion) keep.add(state.pendingVersion);
    if (state.trialVersion) keep.add(state.trialVersion);

    try {
      const entries = fs.readdirSync(this.versionsDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!keep.has(ent.name)) {
          try {
            fs.rmSync(path.join(this.versionsDir, ent.name), { recursive: true, force: true });
          } catch {
            // ignore busy folder cleanup failure
          }
        }
      }
    } catch {
      // ignore
    }
  }
}
