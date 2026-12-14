import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RulesBundle, SourceConfig } from '../shared/types';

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
  if (typeof b.version !== 'string' || !Array.isArray(b.sources) || b.sources.length === 0) {
    return false;
  }
  return b.sources.every(
    (s) => s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.url === 'string'
  );
}

/**
 * 规则库管理器：
 * 启动时对比“软件内置 rules-bundle.json”与“本地热更新目录 userData/rules-bundle.json”，
 * 自动采用版本号更高的一份；支持秒级热替换与维护者本地增删改。
 */
export class RulesManager {
  private bundle!: RulesBundle;
  private userBundlePath: string;
  private builtinBundlePath: string;

  constructor(userDataDir: string, builtinBundlePath: string) {
    this.userBundlePath = path.join(userDataDir, 'rules-bundle.json');
    this.builtinBundlePath = builtinBundlePath;
    this.loadBestBundle();
  }

  private loadBestBundle(): void {
    const builtin = JSON.parse(fs.readFileSync(this.builtinBundlePath, 'utf-8')) as RulesBundle;
    if (fs.existsSync(this.userBundlePath)) {
      try {
        const user = JSON.parse(fs.readFileSync(this.userBundlePath, 'utf-8')) as RulesBundle;
        if (validateRulesBundle(user) && compareDotVersions(user.version, builtin.version) >= 0) {
          this.bundle = user;
          return;
        }
      } catch {
        // corrupted user bundle -> fall back to builtin
      }
    }
    this.bundle = builtin;
  }

  getBundle(): RulesBundle {
    return this.bundle;
  }

  getSources(): SourceConfig[] {
    return this.bundle.sources;
  }

  getVersion(): string {
    return this.bundle.version;
  }

  /**
   * 热替换完整规则包（原子写入 + 内存秒级生效）
   */
  applyHotBundle(rawJson: string): RulesBundle {
    const parsed = JSON.parse(rawJson);
    if (!validateRulesBundle(parsed)) {
      throw new Error('规则包格式校验失败，请确认文件完整无损');
    }
    fs.mkdirSync(path.dirname(this.userBundlePath), { recursive: true });
    const tmp = `${this.userBundlePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(parsed, null, 2), 'utf-8');
    fs.renameSync(tmp, this.userBundlePath);
    this.bundle = parsed;
    return this.bundle;
  }

  /**
   * 维护者模式：在软件里直接新增/编辑/开关某个网站源
   */
  upsertSource(src: SourceConfig): RulesBundle {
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
