import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RulesBundle, SourceConfig } from '../shared/types';
import { TRUSTED_UPDATE_PUBLIC_KEYS } from '../shared/update-crypto';
import { applyHolidayCalendarOverride } from './parser/holidays';
import { parseSafeExternalUrl } from './security/net-guard';

export function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function compareDotVersions(a: string, b: string): number {
  const splitVer = (raw: string) => {
    const clean = String(raw || '').trim().replace(/^v/i, '');
    const dashIdx = clean.indexOf('-');
    const coreStr = dashIdx >= 0 ? clean.slice(0, dashIdx) : clean;
    const preStr = dashIdx >= 0 ? clean.slice(dashIdx + 1) : '';
    const core = coreStr.split('.').map((x) => {
      const n = Number(x);
      return Number.isFinite(n) ? n : 0;
    });
    return { core, preStr };
  };
  const va = splitVer(a);
  const vb = splitVer(b);
  const len = Math.max(va.core.length, vb.core.length);
  for (let i = 0; i < len; i++) {
    const na = va.core[i] || 0;
    const nb = vb.core[i] || 0;
    if (na !== nb) return na > nb ? 1 : -1;
  }
  // 同一主版本：正式版 > 预发布版（如 2026.12.20 > 2026.12.20-rc.1）
  if (!va.preStr && vb.preStr) return 1;
  if (va.preStr && !vb.preStr) return -1;
  if (va.preStr && vb.preStr) {
    return va.preStr.localeCompare(vb.preStr, 'en', { numeric: true });
  }
  return 0;
}

export function validateRulesBundle(obj: unknown): obj is RulesBundle {
  if (!obj || typeof obj !== 'object') return false;
  const b = obj as Partial<RulesBundle>;
  if (typeof b.version !== 'string' || !b.version.trim() || !Array.isArray(b.sources) || b.sources.length === 0) {
    return false;
  }
  if (b.wechatDirectory !== undefined && !Array.isArray(b.wechatDirectory)) {
    return false;
  }
  for (const s of b.sources) {
    if (!s || typeof s.id !== 'string' || !s.id.trim() || typeof s.name !== 'string' || typeof s.url !== 'string') {
      return false;
    }
    if (!parseSafeExternalUrl(s.url)) {
      return false;
    }
    if (s.extraUrls !== undefined) {
      if (!Array.isArray(s.extraUrls) || s.extraUrls.some((u) => typeof u !== 'string' || !parseSafeExternalUrl(u))) {
        return false;
      }
    }
    if (s.linkPattern) {
      try {
        // 验证正则语法合法
        new RegExp(s.linkPattern);
      } catch {
        return false;
      }
    }
    if (s.excludePattern) {
      try {
        new RegExp(s.excludePattern);
      } catch {
        return false;
      }
    }
  }
  if (Array.isArray(b.wechatDirectory)) {
    for (const w of b.wechatDirectory) {
      if (!w || typeof w.id !== 'string' || typeof w.accountName !== 'string' || typeof w.city !== 'string') {
        return false;
      }
    }
  }
  return true;
}

export type ActiveRulesTrack = 'builtin' | 'signed_remote' | 'maintainer_draft';

interface SignedRemoteRulesMeta {
  version: string;
  sha256: string;
  sequence: number;
  keyId: string;
  verifiedAt: string;
}

/**
 * 规则库管理器（v2.0.0 三轨安全隔离）：
 * 1) builtin：随底座安装包/已验签热更包携带的内置规则；
 * 2) signed_remote：经 Ed25519 清单验签 + SHA-256 核验后落盘的远程规则（userData/rules-signed-v2.json + meta）；
 * 3) maintainer_draft：维护者本地修改草稿（仅在 maintainerMode=true 时加载，绝不影响普通用户）。
 * 旧版 v1.x 未签名的 userData/rules-bundle.json 在 v2 首次启动时自动隔离归档，不自动继承信任。
 */
export class RulesManager {
  private bundle!: RulesBundle;
  private activeTrack: ActiveRulesTrack = 'builtin';
  private readonly signedEnvelopePath: string;
  private readonly signedBundlePath: string;
  private readonly signedMetaPath: string;
  private readonly draftBundlePath: string;
  private readonly legacyUnsignedPath: string;
  private readonly builtinBundlePath: string;
  private allowMaintainerDraft: boolean;
  private readonly trustedKeyIds: Readonly<Record<string, string>>;
  private readonly currentAppVersion?: string;

  constructor(
    userDataDir: string,
    builtinBundlePath: string,
    allowMaintainerDraft = false,
    opts?: { trustedPublicKeys?: Readonly<Record<string, string>>; currentAppVersion?: string }
  ) {
    this.signedEnvelopePath = path.join(userDataDir, 'rules-signed-v2.envelope.json');
    this.signedBundlePath = path.join(userDataDir, 'rules-signed-v2.json');
    this.signedMetaPath = path.join(userDataDir, 'rules-signed-v2.meta.json');
    this.draftBundlePath = path.join(userDataDir, 'rules-maintainer-draft.json');
    this.legacyUnsignedPath = path.join(userDataDir, 'rules-bundle.json');
    this.builtinBundlePath = builtinBundlePath;
    this.allowMaintainerDraft = allowMaintainerDraft;
    this.trustedKeyIds = opts?.trustedPublicKeys || TRUSTED_UPDATE_PUBLIC_KEYS;
    this.currentAppVersion = opts?.currentAppVersion;
    this.quarantineLegacyUnsignedRules();
    this.loadBestBundle();
  }

  private writeAtomicFileSync(targetPath: string, content: string): void {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(2).toString('hex')}`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, content, 'utf-8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        fs.renameSync(tmp, targetPath);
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

  private isKeyIdTrusted(keyId: string | undefined): boolean {
    return Boolean(typeof keyId === 'string' && keyId && this.trustedKeyIds[keyId]);
  }

  private isCompatibleWithApp(parsed: RulesBundle): boolean {
    if (!this.currentAppVersion || !parsed.minAppVersion) return true;
    return compareDotVersions(this.currentAppVersion, parsed.minAppVersion) >= 0;
  }

  /**
   * B01/B02：首次从 v1.x 升级到 v2.0.0 时，隔离旧版未签名的远程规则缓存
   */
  private quarantineLegacyUnsignedRules(): void {
    try {
      if (fs.existsSync(this.legacyUnsignedPath)) {
        const quarantined = path.join(
          path.dirname(this.legacyUnsignedPath),
          `rules-bundle.legacy-v1-unsigned.bak`
        );
        if (!fs.existsSync(quarantined)) {
          fs.renameSync(this.legacyUnsignedPath, quarantined);
        } else {
          fs.unlinkSync(this.legacyUnsignedPath);
        }
      }
    } catch {
      // ignore quarantine failure; legacy path is never read anyway
    }
  }

  private tryLoadSignedRemote(): RulesBundle | null {
    // 优先读取单文件原子信封（杜绝双文件 rename 撕裂）
    if (fs.existsSync(this.signedEnvelopePath)) {
      try {
        const env = JSON.parse(fs.readFileSync(this.signedEnvelopePath, 'utf-8')) as {
          meta?: Partial<SignedRemoteRulesMeta>;
          rawJson?: string;
        };
        const meta = env?.meta;
        const raw = env?.rawJson;
        if (
          meta?.sha256 &&
          meta?.version &&
          this.isKeyIdTrusted(meta.keyId) &&
          typeof raw === 'string' &&
          sha256Buffer(raw).toLowerCase() === meta.sha256.toLowerCase()
        ) {
          const parsed = JSON.parse(raw);
          if (validateRulesBundle(parsed) && parsed.version === meta.version && this.isCompatibleWithApp(parsed)) {
            return parsed;
          }
        }
      } catch {
        // fall through to legacy two-file check
      }
    }
    if (!fs.existsSync(this.signedBundlePath) || !fs.existsSync(this.signedMetaPath)) {
      return null;
    }
    try {
      const meta = JSON.parse(fs.readFileSync(this.signedMetaPath, 'utf-8')) as Partial<SignedRemoteRulesMeta>;
      if (!meta.sha256 || !meta.version || !this.isKeyIdTrusted(meta.keyId)) return null;
      const raw = fs.readFileSync(this.signedBundlePath, 'utf-8');
      if (sha256Buffer(raw).toLowerCase() !== meta.sha256.toLowerCase()) {
        return null;
      }
      const parsed = JSON.parse(raw);
      if (!validateRulesBundle(parsed) || parsed.version !== meta.version || !this.isCompatibleWithApp(parsed)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private tryLoadMaintainerDraft(): RulesBundle | null {
    if (!this.allowMaintainerDraft || !fs.existsSync(this.draftBundlePath)) {
      return null;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.draftBundlePath, 'utf-8'));
      return validateRulesBundle(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private loadBestBundle(): void {
    const builtin = JSON.parse(fs.readFileSync(this.builtinBundlePath, 'utf-8')) as RulesBundle;
    let best: RulesBundle = builtin;
    let track: ActiveRulesTrack = 'builtin';

    const signedRemote = this.tryLoadSignedRemote();
    if (signedRemote && compareDotVersions(signedRemote.version, best.version) > 0) {
      best = signedRemote;
      track = 'signed_remote';
    }

    const draft = this.tryLoadMaintainerDraft();
    if (draft && compareDotVersions(draft.version, best.version) >= 0) {
      best = draft;
      track = 'maintainer_draft';
    }

    this.bundle = best;
    this.activeTrack = track;
    applyHolidayCalendarOverride(this.bundle.holidays);
  }

  getBundle(): RulesBundle {
    return this.bundle;
  }

  getActiveTrack(): ActiveRulesTrack {
    return this.activeTrack;
  }

  getSources(): SourceConfig[] {
    return this.bundle.sources;
  }

  getVersion(): string {
    return this.bundle.version;
  }

  /**
   * 运行时切换维护者模式时同步刷新生效轨道（无需重启软件）
   */
  setMaintainerMode(enabled: boolean): RulesBundle {
    if (this.allowMaintainerDraft === enabled) return this.bundle;
    this.allowMaintainerDraft = enabled;
    this.loadBestBundle();
    return this.bundle;
  }

  /**
   * 应用经 Ed25519 验签通过的远程规则包（单文件原子信封写入 signed_remote 轨道并立生效）
   */
  applyVerifiedSignedBundle(
    rawJson: string,
    meta: { sha256: string; sequence: number; keyId: string }
  ): RulesBundle {
    if (!this.isKeyIdTrusted(meta.keyId)) {
      throw new Error(`规则包签名公钥已被吊销或不受信任：${meta.keyId}`);
    }
    const actualSha = sha256Buffer(rawJson);
    if (actualSha.toLowerCase() !== meta.sha256.toLowerCase()) {
      throw new Error('规则包 SHA-256 校验失败');
    }
    const parsed = JSON.parse(rawJson);
    if (!validateRulesBundle(parsed)) {
      throw new Error('规则包格式或正则/URL 校验失败');
    }
    if (!this.isCompatibleWithApp(parsed)) {
      throw new Error(`该规则库最低需要软件版本 v${parsed.minAppVersion}，请先升级软件本体`);
    }
    const metaPayload: SignedRemoteRulesMeta = {
      version: parsed.version,
      sha256: actualSha,
      sequence: meta.sequence,
      keyId: meta.keyId,
      verifiedAt: new Date().toISOString(),
    };
    // 单文件原子信封，杜绝双文件 rename 撕裂
    this.writeAtomicFileSync(
      this.signedEnvelopePath,
      JSON.stringify({ meta: metaPayload, rawJson }, null, 2)
    );
    // 清理旧双文件避免混淆
    try {
      if (fs.existsSync(this.signedBundlePath)) fs.unlinkSync(this.signedBundlePath);
      if (fs.existsSync(this.signedMetaPath)) fs.unlinkSync(this.signedMetaPath);
    } catch {
      // ignore cleanup
    }

    this.bundle = parsed;
    this.activeTrack = 'signed_remote';
    applyHolidayCalendarOverride(this.bundle.holidays);
    return this.bundle;
  }

  /**
   * 兼容维护者本地手动导入/草稿编辑（写入独立 maintainer_draft 轨道，绝不污染 signed_remote）
   */
  applyHotBundle(rawJson: string): RulesBundle {
    const parsed = JSON.parse(rawJson);
    if (!validateRulesBundle(parsed)) {
      throw new Error('规则包格式校验失败，请确认文件完整无损且 URL/正则合法');
    }
    // 若手动导入/草稿版本低于当前已生效版本，自动顺延到更高版本，避免重启后静默丢失
    if (this.bundle && compareDotVersions(parsed.version, this.bundle.version) < 0) {
      parsed.version = this.bumpLocalVersion(this.bundle.version);
    }
    this.writeAtomicFileSync(this.draftBundlePath, JSON.stringify(parsed, null, 2));
    this.bundle = parsed;
    this.activeTrack = 'maintainer_draft';
    applyHolidayCalendarOverride(this.bundle.holidays);
    return this.bundle;
  }

  /**
   * 维护者模式：在本地草稿中新增/编辑/开关站点源
   */
  upsertSource(src: SourceConfig): RulesBundle {
    if (!parseSafeExternalUrl(src.url)) {
      throw new Error(`站点 URL 不合法：${src.url}`);
    }
    const nextSources = [...this.bundle.sources];
    const idx = nextSources.findIndex((s) => s.id === src.id);
    if (idx >= 0) nextSources[idx] = src;
    else nextSources.unshift(src);
    return this.saveLocalEdit(nextSources, `维护者更新站点：${src.name}`);
  }

  deleteSource(sourceId: string): RulesBundle {
    const nextSources = this.bundle.sources.filter((s) => s.id !== sourceId);
    return this.saveLocalEdit(nextSources, `维护者移除站点：${sourceId}`);
  }

  private bumpLocalVersion(current: string): string {
    const today = new Date();
    const prefix = `${today.getFullYear()}.${String(today.getMonth() + 1).padStart(2, '0')}.${String(today.getDate()).padStart(2, '0')}`;
    let candidate = `${prefix}.1`;
    if (current.startsWith(prefix + '.')) {
      const seq = Number(current.split('.')[3] || 0) + 1;
      candidate = `${prefix}.${seq}`;
    }
    // 防止本机时钟落后于现有版本导致生成版本号倒退，重启后被丢弃
    if (compareDotVersions(candidate, current) <= 0) {
      const core = current.replace(/^v/i, '').split('-')[0].split('.').map((x) => Number(x) || 0);
      while (core.length < 4) core.push(0);
      core[core.length - 1] += 1;
      candidate = core.join('.');
    }
    return candidate;
  }

  saveLocalEdit(sources: SourceConfig[], changelog: string, explicitVersion?: string): RulesBundle {
    const updated: RulesBundle = {
      ...this.bundle,
      version: explicitVersion || this.bumpLocalVersion(this.bundle.version),
      updatedAt: new Date().toISOString(),
      changelog,
      sources,
    };
    return this.applyHotBundle(JSON.stringify(updated, null, 2));
  }
}
