import crypto from 'node:crypto';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  STRICT_SEMVER_RE,
  STRICT_SHA256_RE,
  TRUSTED_UPDATE_PUBLIC_KEYS,
  sha256Hex,
} from '../../shared/update-crypto';
import { compareDotVersions } from '../rules-manager';
import { assertPathInsideRoot, isSafeArchiveRelPath } from '../security/net-guard';

/**
 * 底座运行环境兼容代号：
 * - v1.2.x 为 1；
 * - v2.0.0 升级 Electron 45 + SheetJS 0.20.3 + pdfjs-dist 独立子进程 + Ed25519 强验签壳，递增为 2；
 * - 此后日常改前端、采集、筛选、规则库均保持 2 不变，走轻量代码秒更。
 */
export const RUNTIME_COMPAT_VERSION = 2;

const MAX_PATCH_UNZIP_BYTES = 30 * 1024 * 1024;
const MAX_PATCH_FILE_COUNT = 1200;
const MAX_PATCH_SINGLE_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TRIAL_ATTEMPTS = 2;
const MAX_CONSECUTIVE_RELAUNCHES = 2;

export type BootPhase =
  | 'idle'
  | 'staged'
  | 'trial'
  | 'healthy'
  | 'failed'
  | 'rollback'
  | 'safe_mode';

export interface HotAppPatchEntry {
  encoding: 'utf8' | 'base64';
  content: string;
}

export interface HotAppPatchArchive {
  format: 'radar-hot-patch-v1' | 'radar-hot-patch-v2';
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
  sequence?: number;
  keyId?: string;
  /** 关键入口文件落盘哈希，每次启动加载前复核防本机篡改（B02） */
  fileHashes: Record<string, string>;
}

export interface HotAppState {
  compatVersion: number;
  bootPhase: BootPhase;
  activeVersion: string | null;
  lastGoodVersion: string | null;
  /** 独立保留的上一个健康热更版本，不随新版本转正立刻删除（B04） */
  previousGoodVersion: string | null;
  pendingVersion: string | null;
  trialVersion: string | null;
  trialAttempts: number;
  activeBootId: string | null;
  consecutiveRelaunches: number;
  badVersions: string[];
  trustedAppSequence: number;
  trustedRulesSequence: number;
  /** 各已暂存热更版本的 patch-meta.json 摘要钉扎，防本机改写 patch-meta.json 绕过校验 */
  patchMetaHashes?: Record<string, string>;
  lastError: string | null;
  updatedAt: string;
}

export interface HotAppBootTarget {
  bootId: string;
  bootPhase: BootPhase;
  isHotLoaded: boolean;
  version: string;
  codeRoot: string;
  entryJsPath: string;
  preloadPath: string;
  rendererIndexHtml: string;
  rulesBundlePath: string;
  isTrial: boolean;
  safeModeReason?: string;
}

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

function defaultState(compat = RUNTIME_COMPAT_VERSION): HotAppState {
  return {
    compatVersion: compat,
    bootPhase: 'idle',
    activeVersion: null,
    lastGoodVersion: null,
    previousGoodVersion: null,
    pendingVersion: null,
    trialVersion: null,
    trialAttempts: 0,
    activeBootId: null,
    consecutiveRelaunches: 0,
    badVersions: [],
    trustedAppSequence: 0,
    trustedRulesSequence: 0,
    patchMetaHashes: {},
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

function collectFilesRecursive(
  baseDir: string,
  relPrefix: string,
  excludeMap: boolean,
  excludeRelPredicate?: (rel: string) => boolean
): string[] {
  if (!fs.existsSync(baseDir)) return [];
  const results: string[] = [];
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  for (const ent of entries) {
    const abs = path.join(baseDir, ent.name);
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      results.push(...collectFilesRecursive(abs, rel, excludeMap, excludeRelPredicate));
    } else if (ent.isFile()) {
      if (excludeMap && ent.name.endsWith('.map')) continue;
      if (excludeRelPredicate && excludeRelPredicate(rel)) continue;
      results.push(rel);
    }
  }
  return results;
}

/**
 * 将编译产物打包成高压缩比 `.json.gz` 轻量热更包
 * 注意：静态大目录（如 moe-majors.json）若随底座固定提供，按需控制体积；
 * 底座验签器（update-crypto.js）与壳启动器（index.js）由底座锁定，热更包仍可携带业务代码。
 */
export function buildHotPatchBuffer(
  projectRoot: string,
  version: string,
  runtimeCompat = RUNTIME_COMPAT_VERSION
): { buffer: Buffer; sha256: string; fileCount: number; rulesVersion: string } {
  if (!STRICT_SEMVER_RE.test(version)) {
    throw new Error(`热更包版本号必须为严格三段 semver：${version}`);
  }
  const files: Record<string, HotAppPatchEntry> = {};
  const groups: Array<{ dir: string; prefix: string }> = [
    { dir: path.join(projectRoot, 'dist-renderer'), prefix: 'dist-renderer' },
    { dir: path.join(projectRoot, 'dist-electron', 'main'), prefix: 'dist-electron/main' },
    { dir: path.join(projectRoot, 'dist-electron', 'preload'), prefix: 'dist-electron/preload' },
    { dir: path.join(projectRoot, 'dist-electron', 'shared'), prefix: 'dist-electron/shared' },
  ];

  for (const g of groups) {
    const relList = collectFilesRecursive(g.dir, g.prefix, true, (rel) => {
      // 壳入口 index.js 永远由 app.asar 底座锁定；update-crypto.js 保留打包以兼容既有 runtimeCompat=2 底座，
      // 但在新底座运行时通过 Module._resolveFilename 强制重定向到底座受信任副本，彻底阻断信任根篡改
      return rel === 'dist-electron/main/index.js';
    });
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
    format: 'radar-hot-patch-v2',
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
 * 让外置热更目录（userData/hot-app/versions/<ver>）里的 CJS 模块能够 require 底座 node_modules。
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
    _resolveFilename?: (
      request: string,
      parent: NodeModule | undefined,
      isMain: boolean,
      options?: unknown
    ) => string;
  };
  const normalizedHotRoot = path.resolve(hotRootDir).toLowerCase();
  const normalizedHotPrefix = normalizedHotRoot.endsWith(path.sep)
    ? normalizedHotRoot
    : normalizedHotRoot + path.sep;
  const shellUpdateCryptoPath = path.join(shellAppPath, 'dist-electron', 'shared', 'update-crypto.js');

  const origNodeModulePaths = modInternal._nodeModulePaths;
  if (typeof origNodeModulePaths === 'function') {
    modInternal._nodeModulePaths = function patchedNodeModulePaths(from: string): string[] {
      const list = origNodeModulePaths.call(this, from);
      const resolved = path.resolve(from).toLowerCase();
      if (
        (resolved === normalizedHotRoot || resolved.startsWith(normalizedHotPrefix)) &&
        !list.includes(shellNodeModules)
      ) {
        return [...list, shellNodeModules];
      }
      return list;
    };
  }

  // R1-A1：强制把热更目录内所有对 update-crypto 的 require 重定向到底座 app.asar 的不可变信任根
  const origResolveFilename = modInternal._resolveFilename;
  if (typeof origResolveFilename === 'function') {
    modInternal._resolveFilename = function patchedResolveFilename(
      request: string,
      parent: NodeModule | undefined,
      isMain: boolean,
      options?: unknown
    ): string {
      const parentFile = parent?.filename ? path.resolve(parent.filename).toLowerCase() : '';
      const fromHotDir =
        parentFile.length > 0 &&
        (parentFile === normalizedHotRoot || parentFile.startsWith(normalizedHotPrefix));
      if (
        fromHotDir &&
        typeof request === 'string' &&
        /(?:^|[\\/])update-crypto(?:\.js)?$/i.test(request) &&
        fs.existsSync(shellUpdateCryptoPath)
      ) {
        return shellUpdateCryptoPath;
      }
      return origResolveFilename.call(this, request, parent, isMain, options);
    };
  }
}

export class HotAppManager {
  readonly rootDir: string;
  readonly versionsDir: string;
  readonly statePath: string;
  private confirmedBootIds = new Set<string>();
  private failedBootIds = new Set<string>();
  private readonly trustedPublicKeys: Readonly<Record<string, string>>;

  constructor(
    private readonly userDataDir: string,
    readonly builtinAppVersion: string,
    readonly runtimeCompat = RUNTIME_COMPAT_VERSION,
    trustedPublicKeys: Readonly<Record<string, string>> = TRUSTED_UPDATE_PUBLIC_KEYS
  ) {
    this.trustedPublicKeys = trustedPublicKeys;
    this.rootDir = path.join(userDataDir, 'hot-app');
    this.versionsDir = path.join(this.rootDir, 'versions');
    this.statePath = path.join(this.rootDir, 'state.json');
    this.quarantineLegacyCompatIfNeeded();
  }

  /**
   * B01：首次从 v1.x (compatVersion=1/未签名) 覆盖升级到 v2.0.0 (compatVersion=2) 时，
   * 自动隔离并清理旧版未签名补丁与指针，防止历史未签名代码自动继承信任。
   */
  private quarantineLegacyCompatIfNeeded(): void {
    if (!fs.existsSync(this.statePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf-8')) as Partial<HotAppState>;
      const prevCompat = typeof raw.compatVersion === 'number' ? raw.compatVersion : 1;
      if (prevCompat < this.runtimeCompat) {
        if (fs.existsSync(this.versionsDir)) {
          const legacyBackup = path.join(this.rootDir, `versions-legacy-c${prevCompat}-${Date.now()}`);
          try {
            fs.renameSync(this.versionsDir, legacyBackup);
            // 立即清理旧兼容版本代码（仅个人数据库 radar.db 保留在 userData 根部）
            fs.rmSync(legacyBackup, { recursive: true, force: true });
          } catch {
            fs.rmSync(this.versionsDir, { recursive: true, force: true });
          }
        }
        this.writeState(defaultState(this.runtimeCompat));
      }
    } catch {
      this.writeState(defaultState(this.runtimeCompat));
    }
  }

  readState(): HotAppState {
    if (!fs.existsSync(this.statePath)) {
      return defaultState(this.runtimeCompat);
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf-8')) as Partial<HotAppState>;
      const validPhases: BootPhase[] = ['idle', 'staged', 'trial', 'healthy', 'failed', 'rollback', 'safe_mode'];
      return {
        compatVersion: typeof raw.compatVersion === 'number' ? raw.compatVersion : this.runtimeCompat,
        bootPhase: raw.bootPhase && validPhases.includes(raw.bootPhase) ? raw.bootPhase : 'idle',
        activeVersion: typeof raw.activeVersion === 'string' && STRICT_SEMVER_RE.test(raw.activeVersion) ? raw.activeVersion : null,
        lastGoodVersion: typeof raw.lastGoodVersion === 'string' && STRICT_SEMVER_RE.test(raw.lastGoodVersion) ? raw.lastGoodVersion : null,
        previousGoodVersion:
          typeof raw.previousGoodVersion === 'string' && STRICT_SEMVER_RE.test(raw.previousGoodVersion)
            ? raw.previousGoodVersion
            : null,
        pendingVersion: typeof raw.pendingVersion === 'string' && STRICT_SEMVER_RE.test(raw.pendingVersion) ? raw.pendingVersion : null,
        trialVersion: typeof raw.trialVersion === 'string' && STRICT_SEMVER_RE.test(raw.trialVersion) ? raw.trialVersion : null,
        trialAttempts: typeof raw.trialAttempts === 'number' && Number.isFinite(raw.trialAttempts) ? raw.trialAttempts : 0,
        activeBootId: typeof raw.activeBootId === 'string' ? raw.activeBootId : null,
        consecutiveRelaunches:
          typeof raw.consecutiveRelaunches === 'number' && Number.isFinite(raw.consecutiveRelaunches)
            ? raw.consecutiveRelaunches
            : 0,
        badVersions: Array.isArray(raw.badVersions)
          ? raw.badVersions.filter((v): v is string => typeof v === 'string' && STRICT_SEMVER_RE.test(v))
          : [],
        trustedAppSequence:
          typeof raw.trustedAppSequence === 'number' && Number.isInteger(raw.trustedAppSequence) && raw.trustedAppSequence >= 0
            ? raw.trustedAppSequence
            : 0,
        trustedRulesSequence:
          typeof raw.trustedRulesSequence === 'number' && Number.isInteger(raw.trustedRulesSequence) && raw.trustedRulesSequence >= 0
            ? raw.trustedRulesSequence
            : 0,
        patchMetaHashes:
          raw.patchMetaHashes && typeof raw.patchMetaHashes === 'object' && !Array.isArray(raw.patchMetaHashes)
            ? Object.fromEntries(
                Object.entries(raw.patchMetaHashes).filter(
                  ([k, v]) => STRICT_SEMVER_RE.test(k) && typeof v === 'string' && STRICT_SHA256_RE.test(v)
                )
              )
            : {},
        lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      };
    } catch {
      return defaultState(this.runtimeCompat);
    }
  }

  private writeState(state: HotAppState): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
    state.updatedAt = new Date().toISOString();
    const tmp = `${this.statePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(2).toString('hex')}`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, JSON.stringify(state, null, 2), 0, 'utf-8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        fs.renameSync(tmp, this.statePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code || '';
        const isTransient = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
        if (!isTransient || attempt === maxAttempts) {
          try {
            if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
          } catch {
            // ignore
          }
          throw err;
        }
        const sab = new SharedArrayBuffer(4);
        Atomics.wait(new Int32Array(sab), 0, 0, 40 * attempt);
      }
    }
  }

  getTrustedAppSequence(): number {
    return this.readState().trustedAppSequence;
  }

  getTrustedRulesSequence(): number {
    return this.readState().trustedRulesSequence;
  }

  recordTrustedSequence(kind: 'app' | 'rules', sequence: number): void {
    if (!Number.isInteger(sequence) || sequence <= 0) return;
    const state = this.readState();
    if (kind === 'app' && sequence > state.trustedAppSequence) {
      state.trustedAppSequence = sequence;
      this.writeState(state);
    } else if (kind === 'rules' && sequence > state.trustedRulesSequence) {
      state.trustedRulesSequence = sequence;
      this.writeState(state);
    }
  }

  getVersionDir(version: string): string {
    if (!STRICT_SEMVER_RE.test(version)) {
      throw new Error(`非法热更版本号（拦截目录穿越）：${version}`);
    }
    const candidate = path.join(this.versionsDir, version);
    return assertPathInsideRoot(this.versionsDir, candidate);
  }

  isBadVersion(version: string): boolean {
    if (!STRICT_SEMVER_RE.test(version)) return true;
    return this.readState().badVersions.includes(version);
  }

  getStagedPendingVersion(): string | null {
    const st = this.readState();
    if (!st.pendingVersion) return null;
    if (st.badVersions.includes(st.pendingVersion)) return null;
    if (!this.isVersionDirValid(st.pendingVersion)) return null;
    return st.pendingVersion;
  }

  /**
   * B02：启动校验热更目录——核验 keyId 吊销状态、patch-meta.json 钉扎摘要及全部已落盘文件 SHA-256（含渲染器与更新器）
   */
  isVersionDirValid(version: string): boolean {
    if (!STRICT_SEMVER_RE.test(version)) return false;
    let dir: string;
    try {
      dir = this.getVersionDir(version);
    } catch {
      return false;
    }
    const metaPath = path.join(dir, 'patch-meta.json');
    if (!fs.existsSync(metaPath)) return false;
    try {
      const rawMeta = fs.readFileSync(metaPath, 'utf-8');
      const state = this.readState();
      const pinnedMetaHash = state.patchMetaHashes?.[version];
      if (state.patchMetaHashes && (!pinnedMetaHash || sha256Hex(rawMeta).toLowerCase() !== pinnedMetaHash.toLowerCase())) {
        return false;
      }
      const meta = JSON.parse(rawMeta) as Partial<HotAppPatchMeta>;
      if (meta.version !== version) return false;
      if (meta.runtimeCompat !== this.runtimeCompat) return false;
      if (meta.keyId && !this.trustedPublicKeys[meta.keyId]) return false;
      if (!meta.sha256 || !STRICT_SHA256_RE.test(meta.sha256)) return false;
      if (!meta.fileHashes || typeof meta.fileHashes !== 'object') return false;

      // 必须包含全部关键入口文件
      for (const reqFile of REQUIRED_PATCH_FILES) {
        if (!meta.fileHashes[reqFile] || !STRICT_SHA256_RE.test(meta.fileHashes[reqFile])) {
          return false;
        }
      }
      // 逐一校验所有已记录文件的 SHA-256（覆盖全部渲染器 JS/CSS、主进程/预加载模块与规则库）
      const trackedSet = new Set<string>(['patch-meta.json']);
      for (const [relFile, expectedHash] of Object.entries(meta.fileHashes)) {
        if (!isSafeArchiveRelPath(relFile)) return false;
        if (relFile === 'dist-electron/main/index.js') {
          return false;
        }
        if (!expectedHash || !STRICT_SHA256_RE.test(expectedHash)) {
          return false;
        }
        const abs = assertPathInsideRoot(dir, path.join(dir, ...relFile.split('/')));
        if (!fs.existsSync(abs)) return false;
        const actualHash = sha256Hex(fs.readFileSync(abs));
        if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
          return false;
        }
        trackedSet.add(relFile.toLowerCase());
      }
      // R1-A5：全量扫描磁盘目录，拦截任何未登记在 fileHashes 中的游离/投毒文件
      const diskFiles = collectFilesRecursive(dir, '', true);
      for (const diskRel of diskFiles) {
        if (!trackedSet.has(diskRel.toLowerCase())) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 强校验并原子解包轻量热更包至 userData/hot-app/versions/<version>
   * 强制要求 64 位 SHA-256 与严格 semver，拦截路径穿越、Windows 保留名、重名碰撞、符号链接与解压炸弹。
   */
  stagePatchArchive(
    gzBuf: Buffer,
    expectedSha256: string,
    expectedVersion?: string,
    trustMeta?: { sequence?: number; keyId?: string }
  ): { version: string; rulesVersion: string; versionDir: string } {
    if (!expectedSha256 || !STRICT_SHA256_RE.test(expectedSha256)) {
      throw new Error('轻量更新包缺少有效的 64 位 SHA-256 校验值，已拒绝安装');
    }
    const actualSha = sha256Hex(gzBuf);
    if (actualSha.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw new Error(
        `轻量更新包完整性校验失败（期望 ${expectedSha256.slice(0, 8)}，实得 ${actualSha.slice(0, 8)}）`
      );
    }

    const rawJson = zlib
      .gunzipSync(gzBuf, { maxOutputLength: MAX_PATCH_UNZIP_BYTES })
      .toString('utf-8');
    const archive = JSON.parse(rawJson) as Partial<HotAppPatchArchive>;
    if (
      (archive.format !== 'radar-hot-patch-v1' && archive.format !== 'radar-hot-patch-v2') ||
      typeof archive.version !== 'string' ||
      !STRICT_SEMVER_RE.test(archive.version) ||
      !archive.files ||
      typeof archive.files !== 'object'
    ) {
      throw new Error('轻量更新包格式或版本号无效');
    }
    if (expectedVersion) {
      if (!STRICT_SEMVER_RE.test(expectedVersion) || archive.version !== expectedVersion) {
        throw new Error(`轻量更新包版本号不匹配（期望 ${expectedVersion}，实得 ${archive.version}）`);
      }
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

    const entries = Object.entries(archive.files);
    if (entries.length === 0 || entries.length > MAX_PATCH_FILE_COUNT) {
      throw new Error(`轻量更新包文件数量异常：${entries.length}`);
    }

    for (const reqFile of REQUIRED_PATCH_FILES) {
      if (!archive.files[reqFile]) {
        throw new Error(`轻量更新包缺少关键文件：${reqFile}`);
      }
    }

    fs.mkdirSync(this.versionsDir, { recursive: true });
    const tmpDir = fs.mkdtempSync(path.join(this.versionsDir, `.stage-${archive.version}-`));
    const finalDir = this.getVersionDir(archive.version);
    const seenLowerPaths = new Set<string>();
    const fileHashes: Record<string, string> = {};
    let totalExtractedBytes = 0;

    if (trustMeta?.keyId && !this.trustedPublicKeys[trustMeta.keyId]) {
      throw new Error(`轻量更新包签名公钥已吊销或不受信任：${trustMeta.keyId}`);
    }
    let metaJson = '';
    try {
      for (const [relPath, entry] of entries) {
        if (!isSafeArchiveRelPath(relPath)) {
          throw new Error(`轻量更新包包含非法路径或保留名：${relPath}`);
        }
        // 禁止热补丁覆盖底座壳入口 index.js（update-crypto.js 保留兼容 runtimeCompat=2，运行时由 _resolveFilename 强绑底座副本）
        if (relPath === 'dist-electron/main/index.js') {
          throw new Error(`安全策略拒绝热补丁包含底座受保护模块：${relPath}`);
        }
        const lower = relPath.toLowerCase();
        if (seenLowerPaths.has(lower)) {
          throw new Error(`轻量更新包存在大小写碰撞路径：${relPath}`);
        }
        seenLowerPaths.add(lower);

        const outAbs = assertPathInsideRoot(tmpDir, path.join(tmpDir, ...relPath.split('/')));
        const contentBuf =
          entry.encoding === 'base64'
            ? Buffer.from(entry.content, 'base64')
            : Buffer.from(entry.content, 'utf-8');
        if (contentBuf.length > MAX_PATCH_SINGLE_FILE_BYTES) {
          throw new Error(`轻量更新包单文件过大：${relPath}`);
        }
        totalExtractedBytes += contentBuf.length;
        if (totalExtractedBytes > MAX_PATCH_UNZIP_BYTES) {
          throw new Error('轻量更新包解压总体积超过安全上限');
        }

        fs.mkdirSync(path.dirname(outAbs), { recursive: true });
        fs.writeFileSync(outAbs, contentBuf);
        // 登记全部解包文件的 SHA-256，供每次启动全量完整性复核
        fileHashes[relPath] = sha256Hex(contentBuf);
      }

      const meta: HotAppPatchMeta = {
        version: archive.version,
        runtimeCompat: archive.runtimeCompat,
        sha256: actualSha,
        rulesVersion: archive.rulesVersion || '',
        stagedAt: new Date().toISOString(),
        sequence: trustMeta?.sequence,
        keyId: trustMeta?.keyId,
        fileHashes,
      };
      metaJson = JSON.stringify(meta, null, 2);
      fs.writeFileSync(path.join(tmpDir, 'patch-meta.json'), metaJson, 'utf-8');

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
    state.bootPhase = 'staged';
    state.patchMetaHashes = {
      ...(state.patchMetaHashes || {}),
      [archive.version]: sha256Hex(metaJson),
    };
    if (trustMeta?.sequence && trustMeta.sequence > state.trustedAppSequence) {
      state.trustedAppSequence = trustMeta.sequence;
    }
    this.writeState(state);

    return {
      version: archive.version,
      rulesVersion: archive.rulesVersion || '',
      versionDir: finalDir,
    };
  }

  private buildTargetFromVersion(
    version: string,
    isTrial: boolean,
    bootId: string,
    bootPhase: BootPhase
  ): HotAppBootTarget {
    const dir = this.getVersionDir(version);
    return {
      bootId,
      bootPhase,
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

  private buildBuiltinTarget(
    shellAppPath: string,
    builtinRulesPath: string,
    bootId: string,
    bootPhase: BootPhase,
    safeModeReason?: string
  ): HotAppBootTarget {
    return {
      bootId,
      bootPhase,
      isHotLoaded: false,
      version: this.builtinAppVersion,
      codeRoot: shellAppPath,
      entryJsPath: path.join(shellAppPath, 'dist-electron', 'main', 'app-main.js'),
      preloadPath: path.join(shellAppPath, 'dist-electron', 'preload', 'index.js'),
      rendererIndexHtml: path.join(shellAppPath, 'dist-renderer', 'index.html'),
      rulesBundlePath: builtinRulesPath,
      isTrial: false,
      safeModeReason,
    };
  }

  private isHotVersionEligible(ver: string | null, badVersions: string[]): ver is string {
    if (!ver || !STRICT_SEMVER_RE.test(ver)) return false;
    if (badVersions.includes(ver)) return false;
    if (compareDotVersions(ver, this.builtinAppVersion) <= 0) return false;
    return this.isVersionDirValid(ver);
  }

  /**
   * 6 态启动与自愈决策（B04）：
   * staged -> trial -> healthy | failed -> rollback -> safe_mode
   */
  resolveBootTarget(shellAppPath: string, builtinRulesPath: string): HotAppBootTarget {
    const bootId = `boot-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const state = this.readState();
    let dirty = false;

    // 1. 若刚安装了更新的完整安装包（builtin >= 热更指针），自动淘汰过期热更指针
    const clearIfObsolete = (field: 'activeVersion' | 'lastGoodVersion' | 'previousGoodVersion' | 'pendingVersion' | 'trialVersion') => {
      const val = state[field];
      if (val && compareDotVersions(val, this.builtinAppVersion) <= 0) {
        state[field] = null;
        dirty = true;
      }
    };
    clearIfObsolete('activeVersion');
    clearIfObsolete('lastGoodVersion');
    clearIfObsolete('previousGoodVersion');
    clearIfObsolete('pendingVersion');
    clearIfObsolete('trialVersion');

    // 2. 若上次处于未正常退出的 trial 态且尝试次数 >= MAX_TRIAL_ATTEMPTS，拉黑并进入 rollback
    if (state.trialVersion && state.bootPhase === 'trial') {
      if (state.trialAttempts >= MAX_TRIAL_ATTEMPTS || !this.isHotVersionEligible(state.trialVersion, state.badVersions)) {
        if (!state.badVersions.includes(state.trialVersion)) {
          state.badVersions.push(state.trialVersion);
        }
        if (state.pendingVersion === state.trialVersion) state.pendingVersion = null;
        if (state.activeVersion === state.trialVersion) state.activeVersion = null;
        state.trialVersion = null;
        state.trialAttempts = 0;
        state.bootPhase = 'rollback';
        dirty = true;
      } else {
        state.trialAttempts += 1;
        state.activeBootId = bootId;
        state.bootPhase = 'trial';
        this.writeState(state);
        return this.buildTargetFromVersion(state.trialVersion, true, bootId, 'trial');
      }
    }

    // 3. 若连续自动重启超上限，直接进入可操作的 safe_mode（防死循环）
    if (state.consecutiveRelaunches > MAX_CONSECUTIVE_RELAUNCHES) {
      state.bootPhase = 'safe_mode';
      state.activeBootId = bootId;
      state.consecutiveRelaunches = 0;
      this.writeState(state);
      return this.buildBuiltinTarget(
        shellAppPath,
        builtinRulesPath,
        bootId,
        'safe_mode',
        state.lastError || '检测到连续多次启动失败，已自动进入安全恢复模式'
      );
    }

    // 4. 若存在有效 pendingVersion，晋升为 trial
    if (this.isHotVersionEligible(state.pendingVersion, state.badVersions)) {
      const ver = state.pendingVersion;
      state.pendingVersion = null;
      state.trialVersion = ver;
      state.trialAttempts = 1;
      state.activeBootId = bootId;
      state.bootPhase = 'trial';
      this.writeState(state);
      return this.buildTargetFromVersion(ver, true, bootId, 'trial');
    } else if (state.pendingVersion) {
      state.pendingVersion = null;
      dirty = true;
    }

    // 5. 优先加载 activeVersion，否则回退 lastGoodVersion / previousGoodVersion / builtin
    const fallbackChain = [state.activeVersion, state.lastGoodVersion, state.previousGoodVersion];
    for (const candidate of fallbackChain) {
      if (this.isHotVersionEligible(candidate, state.badVersions)) {
        state.activeVersion = candidate;
        state.activeBootId = bootId;
        state.bootPhase = state.bootPhase === 'rollback' ? 'rollback' : 'healthy';
        this.writeState(state);
        return this.buildTargetFromVersion(candidate, false, bootId, state.bootPhase);
      }
    }

    if (dirty || state.activeBootId !== bootId) {
      state.activeVersion = null;
      state.activeBootId = bootId;
      state.bootPhase = state.bootPhase === 'rollback' ? 'rollback' : 'healthy';
      this.writeState(state);
    }
    return this.buildBuiltinTarget(shellAppPath, builtinRulesPath, bootId, state.bootPhase);
  }

  /**
   * 仅由 React 首屏渲染心跳（主窗口主框架 + 匹配 bootId）触发一次有效健康转正（B04）
   */
  confirmBootHealthy(version: string, isHotLoaded: boolean, bootId?: string): boolean {
    const key = bootId || `${version}:${isHotLoaded}`;
    if (this.confirmedBootIds.has(key) || this.failedBootIds.has(key)) {
      return false;
    }
    const state = this.readState();
    if (bootId && state.activeBootId && state.activeBootId !== bootId) {
      return false;
    }
    this.confirmedBootIds.add(key);

    if (isHotLoaded) {
      if (state.lastGoodVersion && state.lastGoodVersion !== version) {
        state.previousGoodVersion = state.lastGoodVersion;
      }
      state.activeVersion = version;
      state.lastGoodVersion = version;
      if (state.trialVersion === version) {
        state.trialVersion = null;
        state.trialAttempts = 0;
      }
      if (state.pendingVersion === version) {
        state.pendingVersion = null;
      }
    } else {
      state.trialVersion = null;
      state.trialAttempts = 0;
    }

    state.bootPhase = 'healthy';
    state.consecutiveRelaunches = 0;
    state.lastError = null;
    this.writeState(state);
    this.pruneObsoleteVersions(state);
    return true;
  }

  /**
   * 正常退出或系统关机时恰逢 trial 态，回退到 staged 不计作崩溃（B04）
   */
  markNormalShutdown(bootId?: string): void {
    const state = this.readState();
    if (bootId && state.activeBootId && state.activeBootId !== bootId) return;
    if (state.bootPhase === 'trial' && state.trialVersion) {
      state.pendingVersion = state.trialVersion;
      state.trialVersion = null;
      state.trialAttempts = 0;
      state.bootPhase = 'staged';
      this.writeState(state);
    }
  }

  /**
   * 本轮热更启动或首屏渲染失败：单次原子拉黑并返回安全回退目标，记录重启计数防无限重启
   */
  markFailedAndGetFallback(
    failedVersion: string,
    shellAppPath: string,
    builtinRulesPath: string,
    reason?: string,
    bootId?: string
  ): { target: HotAppBootTarget; shouldRelaunch: boolean } {
    const key = bootId || `${failedVersion}:fail`;
    if (this.confirmedBootIds.has(key) || this.failedBootIds.has(key)) {
      return {
        target: this.buildBuiltinTarget(shellAppPath, builtinRulesPath, bootId || 'fallback', 'rollback'),
        shouldRelaunch: false,
      };
    }
    this.failedBootIds.add(key);

    const state = this.readState();
    if (STRICT_SEMVER_RE.test(failedVersion) && !state.badVersions.includes(failedVersion)) {
      state.badVersions.push(failedVersion);
    }
    if (state.activeVersion === failedVersion) state.activeVersion = null;
    if (state.pendingVersion === failedVersion) state.pendingVersion = null;
    if (state.trialVersion === failedVersion) {
      state.trialVersion = null;
      state.trialAttempts = 0;
    }
    state.lastError = reason ? reason.slice(0, 500) : '启动或首屏渲染异常';
    state.consecutiveRelaunches += 1;
    const nextBootId = `boot-rb-${Date.now()}`;
    state.activeBootId = nextBootId;

    const canRelaunch = state.consecutiveRelaunches <= MAX_CONSECUTIVE_RELAUNCHES;
    // 超过连续重启熔断上限时，绝不再返回任何热更代码，强制退回内置底座 safe_mode
    if (canRelaunch) {
      const candidates = [state.lastGoodVersion, state.previousGoodVersion].filter((v) => v !== failedVersion);
      for (const c of candidates) {
        if (this.isHotVersionEligible(c, state.badVersions)) {
          state.activeVersion = c;
          state.bootPhase = 'rollback';
          this.writeState(state);
          return {
            target: this.buildTargetFromVersion(c, false, nextBootId, 'rollback'),
            shouldRelaunch: true,
          };
        }
      }
    }

    state.activeVersion = null;
    state.bootPhase = canRelaunch ? 'rollback' : 'safe_mode';
    this.writeState(state);
    return {
      target: this.buildBuiltinTarget(
        shellAppPath,
        builtinRulesPath,
        nextBootId,
        state.bootPhase,
        !canRelaunch ? state.lastError || undefined : undefined
      ),
      shouldRelaunch: canRelaunch,
    };
  }

  /**
   * 同步双回退仍失败时直接进入底座安全恢复模式，持久化拉黑失败版本并同步 activeBootId
   */
  enterSafeMode(
    failedVersion: string | null,
    shellAppPath: string,
    builtinRulesPath: string,
    reason?: string
  ): HotAppBootTarget {
    const state = this.readState();
    if (failedVersion && STRICT_SEMVER_RE.test(failedVersion) && !state.badVersions.includes(failedVersion)) {
      state.badVersions.push(failedVersion);
    }
    if (failedVersion && state.lastGoodVersion === failedVersion) state.lastGoodVersion = null;
    if (failedVersion && state.previousGoodVersion === failedVersion) state.previousGoodVersion = null;
    state.activeVersion = null;
    state.pendingVersion = null;
    state.trialVersion = null;
    state.trialAttempts = 0;
    state.bootPhase = 'safe_mode';
    state.lastError = reason ? reason.slice(0, 500) : '回退版本启动失败，已进入安全恢复模式';
    const safeBootId = `boot-safe-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    state.activeBootId = safeBootId;
    this.writeState(state);
    return this.buildBuiltinTarget(shellAppPath, builtinRulesPath, safeBootId, 'safe_mode', state.lastError);
  }

  /**
   * 清理过期热更目录，但始终保留 activeVersion、lastGoodVersion、previousGoodVersion、pendingVersion
   */
  private pruneObsoleteVersions(state: HotAppState): void {
    if (!fs.existsSync(this.versionsDir)) return;
    const keep = new Set<string>(
      [
        state.activeVersion,
        state.lastGoodVersion,
        state.previousGoodVersion,
        state.pendingVersion,
        state.trialVersion,
      ].filter((v): v is string => Boolean(v))
    );
    try {
      for (const ent of fs.readdirSync(this.versionsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        if (keep.has(ent.name)) continue;
        fs.rmSync(path.join(this.versionsDir, ent.name), { recursive: true, force: true });
      }
    } catch {
      // ignore prune error
    }
  }
}
