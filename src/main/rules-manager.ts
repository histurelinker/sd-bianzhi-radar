import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RulesBundle, SourceConfig } from '../shared/types';
import { applyHolidayCalendarOverride } from './parser/holidays';
import { parseSafeExternalUrl } from './security/net-guard';

export function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function compareDotVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[.\-]/).map((x) => Number(x) || 0);
  const pb = b.replace(/^v/i, '').split(/[.\-]/).map((x) => Number(x) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va !== vb) return va > vb ? 1 : -1;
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
  private readonly signedBundlePath: string;
  private readonly signedMetaPath: string;
  private readonly draftBundlePath: string;
  private readonly legacyUnsignedPath: string;
  private readonly builtinBundlePath: string;
  private allowMaintainerDraft: boolean;

  constructor(userDataDir: string, builtinBundlePath: string, allowMaintainerDraft = false) {
    this.signedBundlePath = path.join(userDataDir, 'rules-signed-v2.json');
    this.signedMetaPath = path.join(userDataDir, 'rules-signed-v2.meta.json');
    this.draftBundlePath = path.join(userDataDir, 'rules-maintainer-draft.json');
    this.legacyUnsignedPath = path.join(userDataDir, 'rules-bundle.json');
    this.builtinBundlePath = builtinBundlePath;
    this.allowMaintainerDraft = allowMaintainerDraft;
    this.quarantineLegacyUnsignedRules();
    this.loadBestBundle();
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
    if (!fs.existsSync(this.signedBundlePath) || !fs.existsSync(this.signedMetaPath)) {
      return null;
    }
    try {
      const meta = JSON.parse(fs.readFileSync(this.signedMetaPath, 'utf-8')) as Partial<SignedRemoteRulesMeta>;
      if (!meta.sha256 || !meta.version || !meta.keyId) return null;
      const raw = fs.readFileSync(this.signedBundlePath, 'utf-8');
      if (sha256Buffer(raw).toLowerCase() !== meta.sha256.toLowerCase()) {
        return null;
      }
      const parsed = JSON.parse(raw);
      if (!validateRulesBundle(parsed) || parsed.version !== meta.version) {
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
   * 应用经 Ed25519 验签通过的远程规则包（写入 signed_remote 轨道并立生效）
   */
  applyVerifiedSignedBundle(
    rawJson: string,
    meta: { sha256: string; sequence: number; keyId: string }
  ): RulesBundle {
    const actualSha = sha256Buffer(rawJson);
    if (actualSha.toLowerCase() !== meta.sha256.toLowerCase()) {
      throw new Error('规则包 SHA-256 校验失败');
    }
    const parsed = JSON.parse(rawJson);
    if (!validateRulesBundle(parsed)) {
      throw new Error('规则包格式或正则/URL 校验失败');
    }
    fs.mkdirSync(path.dirname(this.signedBundlePath), { recursive: true });
    const tmpBundle = `${this.signedBundlePath}.tmp.${Date.now()}`;
    const tmpMeta = `${this.signedMetaPath}.tmp.${Date.now()}`;
    fs.writeFileSync(tmpBundle, rawJson, 'utf-8');
    fs.writeFileSync(
      tmpMeta,
      JSON.stringify(
        {
          version: parsed.version,
          sha256: actualSha,
          sequence: meta.sequence,
          keyId: meta.keyId,
          verifiedAt: new Date().toISOString(),
        } satisfies SignedRemoteRulesMeta,
        null,
        2
      ),
      'utf-8'
    );
    fs.renameSync(tmpBundle, this.signedBundlePath);
    fs.renameSync(tmpMeta, this.signedMetaPath);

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
    fs.mkdirSync(path.dirname(this.draftBundlePath), { recursive: true });
    const tmp = `${this.draftBundlePath}.tmp.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(parsed, null, 2), 'utf-8');
    fs.renameSync(tmp, this.draftBundlePath);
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
    if (current.startsWith(prefix + '.')) {
      const seq = Number(current.split('.')[3] || 0) + 1;
      return `${prefix}.${seq}`;
    }
    return `${prefix}.1`;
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
