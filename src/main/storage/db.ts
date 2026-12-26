import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import * as XLSX from 'xlsx';
import { parseSafeExternalUrl } from '../security/net-guard';
import {
  APPLICATION_STAGE_META,
  buildLegacyPositionKey,
  buildPositionKey,
  CURRENT_CLEANUP_VERSION,
  CURRENT_GEO_VERSION,
  CURRENT_PARSER_VERSION,
  CURRENT_SEARCH_INDEX_VERSION,
  DB_USER_VERSION,
  ELIGIBILITY_META,
  isTimestampLocalToday,
  parseLocalDateTimeMs,
} from '../../shared/constants';
import {
  Announcement,
  AnnouncementFilter,
  AnnouncementRequirements,
  ApplicationStage,
  ApplicationTrackerRecord,
  AttachmentInfo,
  CalendarEventItem,
  CandidateProfile,
  DashboardStats,
  ExamSchedule,
  GlobalFitStats,
  PositionRow,
  SavedPositionRecord,
  SourceConfig,
  SourceHealth,
  TrialProfilePreset,
  UiPreferences,
} from '../../shared/types';
import { evaluateAnnouncementFit, hasConfiguredProfile } from '../../shared/matcher';
import { CATEGORY_META, STATUS_META } from '../../shared/shandong-regions';
import { classifyNoticeStage } from '../parser/classifier';
import { computeRegistrationStatus } from '../parser/deadline';
import { formatDateYmd } from '../parser/holidays';
import { sanitizeStoredPositions } from '../parser/attachments';

export { CURRENT_PARSER_VERSION, isTimestampLocalToday };

function escapeLike(s: string): string {
  return String(s || '').replace(/[\\%_]/g, '\\$&');
}

/**
 * 规范化 URL 来源（protocol + hostname + port），用于 AI 密钥与接口地址强绑定校验（P0-03）
 */
export function normalizeUrlOrigin(raw?: string | null): string {
  const s = (raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.origin.toLowerCase();
  } catch {
    return '';
  }
}

export function isSameUrlOrigin(a?: string | null, b?: string | null): boolean {
  const oa = normalizeUrlOrigin(a);
  const ob = normalizeUrlOrigin(b);
  return Boolean(oa && ob && oa === ob);
}

/**
 * 试算会话统一公告脱敏投影：彻底剥离本人全部私人状态（含 isRead，P0-01）
 */
export function sanitizeAnnouncementForTrial(ann: Announcement): Announcement {
  return {
    ...ann,
    isBookmarked: false,
    isApplied: false,
    isRead: false,
    userNote: '',
    trackerStage: null,
    manualSchedule: null,
    savedPositionCount: 0,
    aiReview: null,
  };
}

export interface SecretCryptoAdapter {
  isAvailable: () => boolean;
  encrypt: (plain: string) => string; // base64
  decrypt: (encoded: string) => string;
}

const FALLBACK_NOOP_CRYPTO: SecretCryptoAdapter = {
  isAvailable: () => false,
  encrypt: (p) => `plain:${Buffer.from(p, 'utf-8').toString('base64')}`,
  decrypt: (e) => {
    if (e.startsWith('plain:')) return Buffer.from(e.slice(6), 'base64').toString('utf-8');
    return '';
  },
};

export const DEFAULT_SETTINGS = {
  favoriteCities: ['济南', '青岛'],
  bypassProxyForDomestic: true,
  concurrency: 12,
  autoCheckUpdateOnStart: true,
  autoCrawlIntervalHours: 4,
  notifyOnUrgentOrNew: true,
  minimizeToTrayOnClose: true,
  launchAtStartup: false,
  trayFirstHintShown: false,
  enableLocalOcr: true,
  maintainerMode: false,
  updateRepo: 'histurelinker/sd-bianzhi-radar',
  customMirrorBase: '',
  githubPublishToken: '',
  projectRoot: '',
  aiEnabled: false,
  aiBaseUrl: 'https://api.deepseek.com/v1',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  profileOnboardingDone: false,
  uiPreferences: {} as UiPreferences,
};

export const DEFAULT_CANDIDATE_PROFILE: CandidateProfile = {
  enabled: false,
  education: '',
  professionalTitle: '',
  fullTime: true,
  hasDegree: true,
  majors: [],
  birthYearMonth: '',
  gradStatus: '',
  gradYear: null,
  politicalStatus: '',
  workYears: null,
  certificates: [],
  explicitMissingCerts: [],
  hukouCity: '',
  hukouCounty: '',
  originCity: '',
  gender: '',
  excludeKeywords: [],
  universityTier: '',
  firstDegreeFullTime: true,
  specialIdentities: [],
  priorEducations: [],
};

function maskSecret(val: string): string {
  const s = (val || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function sha256Buf(buf: Uint8Array | Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function buildAnnouncementSearchText(a: {
  title?: string;
  organization?: string;
  summary?: string;
  city?: string;
  county?: string;
  sourceName?: string;
  ocrText?: string;
  positions?: PositionRow[];
  requirements?: AnnouncementRequirements;
}): string {
  const parts: string[] = [
    a.title || '',
    a.organization || '',
    a.summary || '',
    a.city || '',
    a.county || '',
    a.sourceName || '',
    a.ocrText || '',
  ];
  if (a.requirements) {
    if (a.requirements.educationText) parts.push(a.requirements.educationText);
    if (a.requirements.titleText) parts.push(a.requirements.titleText);
    if (a.requirements.ageText) parts.push(a.requirements.ageText);
    if (a.requirements.gradText) parts.push(a.requirements.gradText);
    if (a.requirements.majorsMentioned?.length) parts.push(a.requirements.majorsMentioned.join(' '));
    if (a.requirements.certsRequired?.length) parts.push(a.requirements.certsRequired.join(' '));
    if (a.requirements.hukouRequired?.length) parts.push(a.requirements.hukouRequired.join(' '));
    if (a.requirements.cardBadges?.length) parts.push(a.requirements.cardBadges.join(' '));
  }
  if (Array.isArray(a.positions) && a.positions.length > 0) {
    for (const p of a.positions.slice(0, 1200)) {
      parts.push(
        [
          p.positionCode,
          p.unit,
          p.postName,
          p.education,
          p.degree,
          p.professionalTitle,
          p.major,
          p.age,
          p.gradStatus,
          p.political,
          p.workExp,
          p.gender,
          p.other,
        ]
          .filter(Boolean)
          .join(' ')
      );
    }
  }
  return parts.join('\n').replace(/\s+/g, ' ').trim().slice(0, 180000);
}

function normalizeCandidateProfile(raw: Partial<CandidateProfile> | null | undefined): CandidateProfile {
  const merged: CandidateProfile = { ...DEFAULT_CANDIDATE_PROFILE, ...(raw || {}) };
  // 关键修正（Codex M06）：旧版 cpc 明确标注“中共党员（含预备）”，严禁盲迁为正式党员 cpc_full
  if (merged.politicalStatus === 'cpc') {
    merged.politicalStatus = 'cpc_unconfirmed';
  }
  if (!Array.isArray(merged.majors)) merged.majors = [];
  if (!Array.isArray(merged.certificates)) merged.certificates = [];
  if (!Array.isArray(merged.explicitMissingCerts)) merged.explicitMissingCerts = [];
  if (!Array.isArray(merged.excludeKeywords)) merged.excludeKeywords = [];
  if (!Array.isArray(merged.specialIdentities)) merged.specialIdentities = [];
  if (!Array.isArray(merged.priorEducations)) merged.priorEducations = [];
  return merged;
}

export class RadarDatabase {
  private SQL!: SqlJsStatic;
  private db!: Database;
  private closed = false;
  private acceptingWrites = true;
  private inTransactionDepth = 0;

  // B05 单写入串行队列状态
  private mutationRevision = 0;
  /** 仅公告内容/岗位表/档案变化时递增，避免普通已读与界面布局偏好清空全库匹配缓存（P1-06） */
  private contentMatchRevision = 0;
  private persistedRevision = 0;
  private inFlightSave: Promise<void> | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private firstDirtyAt: number | null = null;
  private consecutiveSaveFailures = 0;
  private persistWaiters: Array<{ rev: number; resolve: () => void; reject: (err: Error) => void }> = [];
  private readonly debounceMs = 1200;
  private readonly maxWaitMs = 5000;

  // B06 自愈与恢复状态
  public recoveryMode = false;
  public recoveryMessage = '';
  public recoveredFromBackup: string | null = null;

  private cachedSettings = { ...DEFAULT_SETTINGS };
  private cachedProfile: CandidateProfile = { ...DEFAULT_CANDIDATE_PROFILE };
  private onSaveError?: (err: Error) => void;
  private secretCrypto: SecretCryptoAdapter = FALLBACK_NOOP_CRYPTO;

  // M02 轻量主列表匹配缓存（按 profileHash+contentRev+dayKey 双槽位缓存，防止试算/本人切换互相击穿）
  private listEvalBuckets = new Map<string, Map<string, ReturnType<typeof evaluateAnnouncementFit>>>();

  constructor(
    private readonly dbPath: string,
    private readonly wasmPath?: string,
    opts?: {
      secretCrypto?: SecretCryptoAdapter;
      onSaveError?: (err: Error) => void;
    }
  ) {
    if (opts?.secretCrypto) this.secretCrypto = opts.secretCrypto;
    if (opts?.onSaveError) this.onSaveError = opts.onSaveError;
  }

  getMutationRevision(): number {
    return this.mutationRevision;
  }

  getPersistedRevision(): number {
    return this.persistedRevision;
  }

  getDbPath(): string {
    return this.dbPath;
  }

  private getBackupPath(slot: 1 | 2): string {
    return `${this.dbPath}.bak.${slot}`;
  }

  private checkDbIntegrity(dbInstance: Database): boolean {
    try {
      const stmt = dbInstance.prepare('PRAGMA integrity_check');
      const rows: string[] = [];
      while (stmt.step()) {
        const obj = stmt.getAsObject();
        const firstVal = Object.values(obj)[0];
        if (firstVal !== undefined) rows.push(String(firstVal));
      }
      stmt.free();
      return rows.length === 1 && rows[0].toLowerCase() === 'ok';
    } catch {
      return false;
    }
  }

  private readUserVersion(dbInstance: Database): number {
    try {
      const stmt = dbInstance.prepare('PRAGMA user_version');
      let v = 0;
      if (stmt.step()) {
        const obj = stmt.getAsObject();
        v = Number(Object.values(obj)[0] || 0);
      }
      stmt.free();
      return v;
    } catch {
      return 0;
    }
  }

  private isTransientFsError(err: unknown): boolean {
    const code = (err as { code?: string })?.code;
    return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' || code === 'EMFILE';
  }

  /**
   * 尝试安全打开指定路径的 SQLite 文件并验证 integrity_check
   */
  private tryOpenVerifiedDb(filePath: string): { db: Database; buf: Buffer } | null {
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    if (buf.length === 0) return null;
    const candidate = new this.SQL.Database(buf);
    if (!this.checkDbIntegrity(candidate)) {
      candidate.close();
      return null;
    }
    return { db: candidate, buf };
  }

  async init(): Promise<void> {
    this.SQL = await initSqlJs({
      locateFile: (file: string) => {
        if (this.wasmPath && fs.existsSync(this.wasmPath)) return this.wasmPath;
        const candidate1 = path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file);
        if (fs.existsSync(candidate1)) return candidate1;
        return path.join(__dirname, '..', '..', '..', 'node_modules', 'sql.js', 'dist', file);
      },
    });

    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });

    let loadedBuf: Buffer | null = null;
    const primaryExists = fs.existsSync(this.dbPath);

    if (primaryExists) {
      try {
        const res = this.tryOpenVerifiedDb(this.dbPath);
        if (res) {
          this.db = res.db;
          loadedBuf = res.buf;
        }
      } catch (err) {
        if (this.isTransientFsError(err)) {
          // B06：文件被杀软/他进程占用或权限不足，绝不误判为物理损坏
          throw new Error(`数据库文件暂时无法访问（可能正被杀毒软件占用）：${(err as Error).message}`);
        }
      }

      if (!this.db) {
        // 主库确实物理损坏，先保留损坏现场再尝试从 .bak.1 / .bak.2 恢复
        try {
          const corruptCopy = `${this.dbPath}.corrupt.${Date.now()}`;
          fs.copyFileSync(this.dbPath, corruptCopy);
        } catch {
          // ignore
        }
        for (const slot of [1, 2] as const) {
          const bakPath = this.getBackupPath(slot);
          try {
            const res = this.tryOpenVerifiedDb(bakPath);
            if (res) {
              this.db = res.db;
              loadedBuf = res.buf;
              this.recoveredFromBackup = bakPath;
              break;
            }
          } catch {
            // try next backup
          }
        }
        if (!this.db) {
          // B06 铁律：主库与全部备份均损坏时，绝不静默建空库覆盖用户文件！
          this.recoveryMode = true;
          this.recoveryMessage =
            '检测到本地数据文件及自动备份均已损坏，为防止覆盖原始记录已进入只读恢复模式。请导出诊断报告或从个人备份 JSON 恢复。';
          this.db = new this.SQL.Database();
          this.acceptingWrites = false;
          this.ensureBaseTablesOnly();
          return;
        }
      }
    } else {
      this.db = new this.SQL.Database();
    }

    const oldUserVer = this.readUserVersion(this.db);
    const needsMigration = oldUserVer < DB_USER_VERSION;

    // B06：首次从 v1 升入 v2 前，建立不可覆盖的迁移前只读快照 pre-v2.bak
    if (needsMigration && primaryExists && loadedBuf && loadedBuf.length > 0) {
      const preV2Bak = `${this.dbPath}.pre-v2.bak`;
      if (!fs.existsSync(preV2Bak)) {
        try {
          fs.writeFileSync(preV2Bak, loadedBuf, { mode: 0o600 });
        } catch {
          // ignore
        }
      }
    }

    const startupMutated = this.runSchemaAndMigrations(oldUserVer);

    // 验证迁移或启动状态修正后的候选库完整无损，再原子替换正式库
    if (needsMigration || startupMutated || this.recoveredFromBackup || !primaryExists) {
      const candidateBuf = Buffer.from(this.db.export());
      const verifyDb = new this.SQL.Database(candidateBuf);
      const ok = this.checkDbIntegrity(verifyDb);
      verifyDb.close();
      if (!ok) {
        throw new Error('数据库结构迁移自检失败，已中止写入以保护原数据');
      }
      this.writeBufferAtomicallySync(candidateBuf);
      this.persistedRevision = this.mutationRevision;
    }

    // B06：仅在健康且内容哈希相对上次备份有实质变化时滚动双备份，防止重复重启洗掉健康副本
    this.rotateRollingBackupIfChanged();
    this.getSettings();
    this.getCandidateProfile();
  }

  private ensureBaseTablesOnly(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS announcements (
        id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT UNIQUE NOT NULL,
        source_id TEXT NOT NULL,
        source_name TEXT NOT NULL,
        source_layer TEXT NOT NULL,
        city TEXT NOT NULL,
        county TEXT NOT NULL DEFAULT '',
        organization TEXT NOT NULL DEFAULT '',
        publish_date TEXT NOT NULL DEFAULT '',
        reg_start_at TEXT,
        reg_end_at TEXT,
        reg_raw_text TEXT NOT NULL DEFAULT '',
        is_rolling INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        categories_json TEXT NOT NULL,
        primary_category TEXT NOT NULL,
        headcount INTEGER,
        summary TEXT NOT NULL DEFAULT '',
        is_extended INTEGER NOT NULL DEFAULT 0,
        supplements_json TEXT NOT NULL DEFAULT '[]',
        alt_sources_json TEXT NOT NULL DEFAULT '[]',
        is_bookmarked INTEGER NOT NULL DEFAULT 0,
        is_read INTEGER NOT NULL DEFAULT 0,
        is_applied INTEGER NOT NULL DEFAULT 0,
        user_note TEXT NOT NULL DEFAULT '',
        first_seen_at TEXT NOT NULL,
        last_checked_at TEXT NOT NULL,
        ai_enhanced INTEGER NOT NULL DEFAULT 0,
        requirements_json TEXT NOT NULL DEFAULT '{}',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        positions_json TEXT NOT NULL DEFAULT '[]',
        enrichment_version INTEGER NOT NULL DEFAULT 0,
        ai_review_json TEXT NOT NULL DEFAULT '',
        parse_state TEXT NOT NULL DEFAULT 'pending',
        content_hash TEXT NOT NULL DEFAULT '',
        is_hidden INTEGER NOT NULL DEFAULT 0,
        hide_reason TEXT NOT NULL DEFAULT '',
        exam_schedule_json TEXT NOT NULL DEFAULT '{}',
        search_text TEXT NOT NULL DEFAULT '',
        ocr_text TEXT NOT NULL DEFAULT '',
        ocr_hash TEXT NOT NULL DEFAULT '',
        ocr_status TEXT NOT NULL DEFAULT 'none',
        geo_version INTEGER NOT NULL DEFAULT 0,
        search_index_version INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS source_health (
        source_id TEXT PRIMARY KEY,
        last_run_at TEXT,
        last_ok_at TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        http_status INTEGER,
        latency_ms INTEGER,
        found_count INTEGER NOT NULL DEFAULT 0,
        active_count INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        consecutive_failures INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS kv_store (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS application_tracker (
        announcement_id TEXT PRIMARY KEY,
        stage TEXT NOT NULL DEFAULT 'watching',
        manual_schedule_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS saved_positions (
        id TEXT PRIMARY KEY,
        announcement_id TEXT NOT NULL,
        position_key TEXT NOT NULL,
        position_code TEXT NOT NULL DEFAULT '',
        unit TEXT NOT NULL DEFAULT '',
        post_name TEXT NOT NULL DEFAULT '',
        headcount INTEGER,
        major TEXT NOT NULL DEFAULT '',
        education TEXT NOT NULL DEFAULT '',
        source_name TEXT NOT NULL DEFAULT '',
        snapshot_json TEXT NOT NULL DEFAULT '{}',
        note TEXT NOT NULL DEFAULT '',
        stale_warning INTEGER NOT NULL DEFAULT 0,
        saved_at TEXT NOT NULL,
        UNIQUE(announcement_id, position_key)
      );
      CREATE TABLE IF NOT EXISTS reminder_log (
        reminder_key TEXT PRIMARY KEY,
        announcement_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        fired_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT ''
      );
    `);
  }

  private runSchemaAndMigrations(oldUserVer: number): boolean {
    return this.runInTransaction(() => {
      this.ensureBaseTablesOnly();

      // 增量补全老库 announcements 缺列
      const existingCols = new Set(
        this.execAll('PRAGMA table_info(announcements)').map((r) => String(r.name))
      );
      const addCols: Array<[string, string]> = [
        ['requirements_json', "TEXT NOT NULL DEFAULT '{}'"],
        ['attachments_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['positions_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['enrichment_version', 'INTEGER NOT NULL DEFAULT 0'],
        ['ai_review_json', "TEXT NOT NULL DEFAULT ''"],
        ['parse_state', "TEXT NOT NULL DEFAULT 'pending'"],
        ['content_hash', "TEXT NOT NULL DEFAULT ''"],
        ['is_hidden', 'INTEGER NOT NULL DEFAULT 0'],
        ['hide_reason', "TEXT NOT NULL DEFAULT ''"],
        ['is_rolling', 'INTEGER NOT NULL DEFAULT 0'],
        ['exam_schedule_json', "TEXT NOT NULL DEFAULT '{}'"],
        ['search_text', "TEXT NOT NULL DEFAULT ''"],
        ['ocr_text', "TEXT NOT NULL DEFAULT ''"],
        ['ocr_hash', "TEXT NOT NULL DEFAULT ''"],
        ['ocr_status', "TEXT NOT NULL DEFAULT 'none'"],
        ['geo_version', 'INTEGER NOT NULL DEFAULT 0'],
        ['search_index_version', 'INTEGER NOT NULL DEFAULT 0'],
      ];
      for (const [col, def] of addCols) {
        if (!existingCols.has(col)) {
          this.db.run(`ALTER TABLE announcements ADD COLUMN ${col} ${def}`);
        }
      }

      // 补齐复合索引（复用已有 idx_ann_fp，绝不建重复指纹索引 M02）
      this.db.run(`
        CREATE INDEX IF NOT EXISTS idx_ann_fp ON announcements(fingerprint);
        CREATE INDEX IF NOT EXISTS idx_ann_city ON announcements(city);
        CREATE INDEX IF NOT EXISTS idx_ann_status ON announcements(status);
        CREATE INDEX IF NOT EXISTS idx_ann_vis_status_city_pub ON announcements(is_hidden, status, city, publish_date DESC);
        CREATE INDEX IF NOT EXISTS idx_ann_enrich_state ON announcements(is_hidden, enrichment_version, parse_state);
        CREATE INDEX IF NOT EXISTS idx_ann_saved ON announcements(is_bookmarked, is_applied);
        CREATE INDEX IF NOT EXISTS idx_saved_pos_ann ON saved_positions(announcement_id);
      `);

      // v1 -> v2 无损数据迁移：
      if (oldUserVer < 2) {
        const nowIso = new Date().toISOString();
        // 1) 回填 is_rolling
        this.db.run("UPDATE announcements SET is_rolling = 1 WHERE status = 'rolling' AND is_rolling = 0");

        // 2) 无损迁入旧收藏/已报名至 application_tracker（不丢失任何历史个人标记）
        const legacySaved = this.execAll(
          'SELECT id, is_bookmarked, is_applied, last_checked_at FROM announcements WHERE is_bookmarked = 1 OR is_applied = 1'
        );
        for (const r of legacySaved) {
          const id = String(r.id);
          const stage: ApplicationStage = r.is_applied ? 'applied_review' : 'watching';
          this.db.run(
            `INSERT OR IGNORE INTO application_tracker (announcement_id, stage, manual_schedule_json, updated_at)
             VALUES (?, ?, '{}', ?)`,
            [id, stage, String(r.last_checked_at || nowIso)]
          );
        }

        // 3) 迁移旧明文密钥到加密存储键并清理 settings 中明文（M01）
        this.migratePlaintextSecretsInTx();

        // 4) 迁移旧 cpc（含预备）为 cpc_unconfirmed（不盲判为正式党员）
        const profRows = this.execAll("SELECT value FROM kv_store WHERE key = 'candidate_profile' LIMIT 1");
        if (profRows.length) {
          try {
            const parsed = JSON.parse(String(profRows[0].value)) as Partial<CandidateProfile>;
            if (parsed.politicalStatus === 'cpc') {
              parsed.politicalStatus = 'cpc_unconfirmed';
              this.db.run(
                "INSERT INTO kv_store (key, value) VALUES ('candidate_profile', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                [JSON.stringify(parsed)]
              );
            }
          } catch {
            // ignore
          }
        }

        this.db.run(
          `INSERT OR REPLACE INTO schema_migrations (version, applied_at, note)
           VALUES (2, ?, 'v2.0.0: tracker, saved_positions, reminders, search_text, encrypted secrets, cpc_unconfirmed')`,
          [nowIso]
        );
        this.db.run(`PRAGMA user_version = ${DB_USER_VERSION}`);
      }

      // 版本化一次性噪音清洗与 search_text 回填（不再每次启动全表反序列化！）
      let mutated = oldUserVer < DB_USER_VERSION;
      const cleanupVer = Number(this.getKvRaw('cleanup_schema_version') || 0);
      if (cleanupVer < CURRENT_CLEANUP_VERSION) {
        this.cleanupLegacyNoiseAndRebuildSearchIndexInTx();
        this.setKvRaw('cleanup_schema_version', String(CURRENT_CLEANUP_VERSION));
        mutated = true;
      }

      if (this.recalculateAllStatusesInTx()) {
        mutated = true;
      }
      return mutated;
    });
  }

  private migratePlaintextSecretsInTx(): void {
    const rows = this.execAll("SELECT value FROM kv_store WHERE key = 'settings' LIMIT 1");
    if (!rows.length) return;
    try {
      const parsed = JSON.parse(String(rows[0].value)) as Record<string, unknown>;
      let changed = false;
      if (typeof parsed.aiApiKey === 'string' && parsed.aiApiKey.trim()) {
        this.setKvRaw('secret_ai_api_key_enc', this.secretCrypto.encrypt(parsed.aiApiKey.trim()));
        parsed.aiApiKey = '';
        changed = true;
      }
      if (typeof parsed.githubPublishToken === 'string' && parsed.githubPublishToken.trim()) {
        this.setKvRaw('secret_github_token_enc', this.secretCrypto.encrypt(parsed.githubPublishToken.trim()));
        parsed.githubPublishToken = '';
        changed = true;
      }
      // 清除历史上硬编码的个人路径（仅对非维护者清空）
      if (!parsed.maintainerMode && parsed.projectRoot === 'E:\\开发项目\\sd-bianzhi-radar') {
        parsed.projectRoot = '';
        changed = true;
      }
      if (changed) {
        this.setKvRaw('settings', JSON.stringify(parsed));
      }
    } catch {
      // ignore
    }
  }

  cleanupLegacyNoise(): number {
    if (this.closed || !this.db || !this.acceptingWrites) return 0;
    const count = this.runInTransaction(() => this.cleanupLegacyNoiseAndRebuildSearchIndexInTx());
    if (count > 0) this.markMutated('normal');
    return count;
  }

  private cleanupLegacyNoiseAndRebuildSearchIndexInTx(): number {
    const rows = this.execAll(
      `SELECT id, title, organization, summary, city, county, source_name, url,
              publish_date, first_seen_at, is_bookmarked, is_applied,
              is_hidden, hide_reason, positions_json, attachments_json, requirements_json, ocr_text,
              search_index_version
       FROM announcements`
    );

    const outOfProvinceHosts = ['www.pingyuan.gov.cn', 'www.yuncheng.gov.cn', 'www.lyhospital.com'];
    let newlyHiddenCount = 0;

    for (const r of rows) {
      const id = String(r.id);
      const title = String(r.title || '');
      const url = String(r.url || '');
      const alreadyHidden = Boolean(r.is_hidden);
      const userProtected = Boolean(r.is_bookmarked) || Boolean(r.is_applied);

      // 修复非法 publish_date（如 2026-12-60）
      const rawPub = String(r.publish_date || '');
      const pubMatch = rawPub.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (pubMatch) {
        const y = Number(pubMatch[1]);
        const mo = Number(pubMatch[2]);
        const d = Number(pubMatch[3]);
        const check = new Date(y, mo - 1, d);
        if (check.getFullYear() !== y || check.getMonth() + 1 !== mo || check.getDate() !== d) {
          const fallbackDate = String(r.first_seen_at || '').slice(0, 10) || formatDateYmd(new Date());
          this.db.run('UPDATE announcements SET publish_date = ? WHERE id = ?', [fallbackDate, id]);
        }
      }

      // 1) 自动软隐藏历史上从 3 处外省错误源抓入的污染公告（O01）或非招聘/考后噪声（保留用户已收藏/已报记录）
      let isOutOfProvinceLegacy = false;
      try {
        const host = new URL(url).hostname.toLowerCase();
        if (outOfProvinceHosts.includes(host)) isOutOfProvinceLegacy = true;
      } catch {
        // ignore
      }

      if (!alreadyHidden && !userProtected) {
        if (isOutOfProvinceLegacy) {
          this.db.run('UPDATE announcements SET is_hidden = 1, hide_reason = ? WHERE id = ?', [
            '历史错配外省官网公告（已自动清理）',
            id,
          ]);
          newlyHiddenCount += 1;
        } else {
          const stage = classifyNoticeStage(title);
          if (stage === 'post_exam_noise' || stage === 'irrelevant' || stage === 'cancel_adjust') {
            const reason =
              stage === 'post_exam_noise'
                ? '考后流程公告（成绩/面试/拟聘公示）'
                : stage === 'cancel_adjust'
                ? '岗位核减/取消变更通知'
                : '非招聘公告（新闻/采购/活动/导航）';
            this.db.run('UPDATE announcements SET is_hidden = 1, hide_reason = ? WHERE id = ?', [reason, id]);
            newlyHiddenCount += 1;
          }
        }
      }

      // 2) 清洗存量脏岗位行并重建纯净 search_text
      let positions: PositionRow[] = [];
      try {
        const parsedPos = JSON.parse(String(r.positions_json || '[]'));
        if (Array.isArray(parsedPos)) {
          const cleaned = sanitizeStoredPositions(parsedPos);
          positions = cleaned.map((p) => ({
            ...p,
            positionKey: p.positionKey || buildPositionKey(p),
          }));
          if (cleaned.length !== parsedPos.length || parsedPos.some((p: PositionRow) => !p.positionKey)) {
            this.db.run('UPDATE announcements SET positions_json = ? WHERE id = ?', [
              JSON.stringify(positions),
              id,
            ]);
          }
        }
      } catch {
        positions = [];
      }

      let requirements: AnnouncementRequirements | undefined;
      try {
        const rawReq = JSON.parse(String(r.requirements_json || '{}'));
        if (rawReq && Object.keys(rawReq).length > 0) requirements = rawReq;
      } catch {
        // ignore
      }

      const searchText = buildAnnouncementSearchText({
        title,
        organization: String(r.organization || ''),
        summary: String(r.summary || ''),
        city: String(r.city || ''),
        county: String(r.county || ''),
        sourceName: String(r.source_name || ''),
        ocrText: String(r.ocr_text || ''),
        positions,
        requirements,
      });

      this.db.run(
        'UPDATE announcements SET search_text = ?, search_index_version = ? WHERE id = ?',
        [searchText, CURRENT_SEARCH_INDEX_VERSION, id]
      );
    }
    return newlyHiddenCount;
  }

  private copyFileAtomicallySync(srcPath: string, dstPath: string): void {
    const tmp = `${dstPath}.tmp.${process.pid}.${Date.now()}`;
    fs.copyFileSync(srcPath, tmp);
    try {
      fs.renameSync(tmp, dstPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private rotateRollingBackupIfChanged(): void {
    if (!fs.existsSync(this.dbPath) || this.recoveryMode) return;
    try {
      const curBuf = fs.readFileSync(this.dbPath);
      if (curBuf.length === 0) return;
      const curHash = sha256Buf(curBuf);
      const bak1 = this.getBackupPath(1);
      const bak2 = this.getBackupPath(2);

      if (fs.existsSync(bak1)) {
        const bak1Hash = sha256Buf(fs.readFileSync(bak1));
        if (bak1Hash === curHash) return; // 内容无变化，严禁重复轮换洗掉旧健康备份
        this.copyFileAtomicallySync(bak1, bak2);
      }
      this.copyFileAtomicallySync(this.dbPath, bak1);
    } catch {
      // ignore backup rotation error
    }
  }

  private runInTransaction<T>(fn: () => T): T {
    if (this.inTransactionDepth > 0) {
      return fn();
    }
    this.inTransactionDepth += 1;
    this.db.run('BEGIN IMMEDIATE');
    try {
      const res = fn();
      this.db.run('COMMIT');
      return res;
    } catch (err) {
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      this.inTransactionDepth -= 1;
    }
  }

  private writeBufferAtomicallySync(buf: Buffer): void {
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const tmp = `${this.dbPath}.tmp.${process.pid}.${Date.now()}`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, buf, 0, buf.length, 0);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const delays = [150, 300, 600];
    const sleepArr = new Int32Array(new SharedArrayBuffer(4));
    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        fs.renameSync(tmp, this.dbPath);
        return;
      } catch (err) {
        lastErr = err;
        if (attempt < delays.length && this.isTransientFsError(err)) {
          try {
            Atomics.wait(sleepArr, 0, 0, delays[attempt]);
          } catch {
            // ignore
          }
          continue;
        }
        break;
      }
    }
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  private async writeBufferAtomicallyAsync(buf: Buffer, rev: number): Promise<void> {
    await fs.promises.mkdir(path.dirname(this.dbPath), { recursive: true });
    const tmp = `${this.dbPath}.tmp.${process.pid}.${rev}.${Date.now()}`;
    const fh = await fs.promises.open(tmp, 'w');
    try {
      await fh.writeFile(buf);
      await fh.sync();
    } finally {
      await fh.close();
    }

    const delays = [150, 400, 900];
    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        await fs.promises.rename(tmp, this.dbPath);
        return;
      } catch (err) {
        lastErr = err;
        if (attempt < delays.length && this.isTransientFsError(err)) {
          await new Promise((r) => setTimeout(r, delays[attempt]));
          continue;
        }
        break;
      }
    }
    try {
      if (fs.existsSync(tmp)) await fs.promises.unlink(tmp);
    } catch {
      // ignore
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  /**
   * 标记内存修改并进入 B05 单写入串行队列（绝不并发写盘覆盖新快照）
   * @param invalidateMatchCache 普通已读/UI布局等非内容改动传 false，保留全库匹配缓存
   */
  private markMutated(priority: 'normal' | 'high' = 'normal', invalidateMatchCache = true): number {
    if (!this.acceptingWrites || this.closed || this.recoveryMode) {
      return this.mutationRevision;
    }
    this.mutationRevision += 1;
    if (invalidateMatchCache) {
      this.contentMatchRevision += 1;
      this.listEvalBuckets.clear();
    }
    const rev = this.mutationRevision;

    if (priority === 'high') {
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      this.firstDirtyAt = null;
      void this.pumpSerialSaveQueue();
      return rev;
    }

    const now = Date.now();
    if (this.firstDirtyAt === null) {
      this.firstDirtyAt = now;
    }
    const elapsed = now - this.firstDirtyAt;
    if (elapsed >= this.maxWaitMs) {
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      this.firstDirtyAt = null;
      void this.pumpSerialSaveQueue();
    } else {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      const delay = Math.min(this.debounceMs, Math.max(50, this.maxWaitMs - elapsed));
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.firstDirtyAt = null;
        void this.pumpSerialSaveQueue();
      }, delay);
    }
    return rev;
  }

  private pumpSerialSaveQueue(): Promise<void> {
    if (this.inFlightSave) return this.inFlightSave;
    if (this.closed || !this.db || this.recoveryMode) return Promise.resolve();
    if (this.mutationRevision <= this.persistedRevision) return Promise.resolve();
    if (this.inTransactionDepth > 0) return Promise.resolve();

    const run = (async () => {
      while (!this.closed && this.db && !this.recoveryMode && this.mutationRevision > this.persistedRevision) {
        if (this.inTransactionDepth > 0) break;
        const snapshotRev = this.mutationRevision;
        try {
          const snapshotBuf = Buffer.from(this.db.export());
          await this.writeBufferAtomicallyAsync(snapshotBuf, snapshotRev);
          this.consecutiveSaveFailures = 0;
          if (snapshotRev > this.persistedRevision) {
            this.persistedRevision = snapshotRev;
          }
          // 通知所有等待 <= persistedRevision 的调用方
          const remaining: typeof this.persistWaiters = [];
          for (const w of this.persistWaiters) {
            if (this.persistedRevision >= w.rev) w.resolve();
            else remaining.push(w);
          }
          this.persistWaiters = remaining;
        } catch (err) {
          this.consecutiveSaveFailures += 1;
          const e = err instanceof Error ? err : new Error(String(err));
          this.onSaveError?.(e);
          const remaining: typeof this.persistWaiters = [];
          for (const w of this.persistWaiters) {
            if (w.rev <= snapshotRev) w.reject(e);
            else remaining.push(w);
          }
          this.persistWaiters = remaining;
          break;
        }
      }
    })();

    this.inFlightSave = run;
    void run
      .catch(() => {
        // already handled and routed to persistWaiters / onSaveError
      })
      .finally(() => {
        if (this.inFlightSave === run) {
          this.inFlightSave = null;
        }
        if (!this.closed && this.mutationRevision > this.persistedRevision && !this.debounceTimer) {
          // 连续落盘失败时采用指数退避（1s → 2s → 4s ... 上限 60s），杜绝磁盘满时 500ms 无限死循环风暴
          const retryDelay =
            this.consecutiveSaveFailures > 0
              ? Math.min(60000, 1000 * Math.pow(2, Math.min(this.consecutiveSaveFailures - 1, 6)))
              : 500;
          this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            void this.pumpSerialSaveQueue();
          }, retryDelay);
        }
      });
    return run;
  }

  public isWritable(): boolean {
    return !this.closed && Boolean(this.db) && this.acceptingWrites && !this.recoveryMode;
  }

  public getContentMatchRevision(): number {
    return this.contentMatchRevision;
  }

  /**
   * 个人数据保存后等待真实落盘确认（B05：确认落盘前 UI 不得显示“已自动保存”）
   */
  async waitForPersisted(targetRev = this.mutationRevision): Promise<number> {
    if (this.recoveryMode) {
      throw new Error('数据库当前处于只读恢复模式，无法写入更改');
    }
    if (this.closed) {
      throw new Error('数据库已关闭，无法写入更改');
    }
    if (this.persistedRevision >= targetRev) return this.persistedRevision;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.firstDirtyAt = null;
    const p = new Promise<void>((resolve, reject) => {
      this.persistWaiters.push({ rev: targetRev, resolve, reject });
    });
    void this.pumpSerialSaveQueue();
    await p;
    return this.persistedRevision;
  }

  /**
   * 兼容旧调用方（改为非阻塞入队，高优请用 waitForPersisted）
   */
  saveToDisk(forceSync = false): void {
    if (this.closed || !this.db || this.recoveryMode) return;
    if (forceSync) {
      this.flushSyncNow();
      return;
    }
    if (this.mutationRevision > this.persistedRevision) {
      void this.pumpSerialSaveQueue();
    }
  }

  private flushSyncNow(): void {
    if (this.closed || !this.db || this.recoveryMode || this.inTransactionDepth > 0) return;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.firstDirtyAt = null;
    if (this.mutationRevision > this.persistedRevision) {
      const targetRev = this.mutationRevision;
      const buf = Buffer.from(this.db.export());
      this.writeBufferAtomicallySync(buf);
      this.persistedRevision = targetRev;
      for (const w of this.persistWaiters) {
        if (this.persistedRevision >= w.rev) w.resolve();
      }
      this.persistWaiters = this.persistWaiters.filter((w) => this.persistedRevision < w.rev);
    }
  }

  /**
   * B05 优雅关机专用：停收新写 → 等当前异步写盘结束 → 同步兜底终版落盘 → 关闭数据库
   */
  async flushAndCloseAsync(): Promise<void> {
    this.acceptingWrites = false;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.inFlightSave) {
      try {
        await this.inFlightSave;
      } catch {
        // ignore; final sync flush below will retry
      }
    }
    try {
      this.flushSyncNow();
    } catch (err) {
      this.onSaveError?.(err instanceof Error ? err : new Error(String(err)));
    }
    if (this.persistWaiters.length > 0) {
      const closeErr = new Error('数据库正在关闭，未能完成最终落盘确认');
      const pending = this.persistWaiters.splice(0, this.persistWaiters.length);
      for (const w of pending) {
        if (this.persistedRevision >= w.rev) w.resolve();
        else w.reject(closeErr);
      }
    }
    this.closed = true;
    try {
      this.db?.close();
    } catch {
      // ignore
    }
  }

  close(): void {
    if (this.closed) return;
    this.acceptingWrites = false;
    try {
      this.flushSyncNow();
    } catch (err) {
      this.onSaveError?.(err instanceof Error ? err : new Error(String(err)));
    }
    if (this.persistWaiters.length > 0) {
      const closeErr = new Error('数据库已关闭，未能完成最终落盘确认');
      const pending = this.persistWaiters.splice(0, this.persistWaiters.length);
      for (const w of pending) {
        if (this.persistedRevision >= w.rev) w.resolve();
        else w.reject(closeErr);
      }
    }
    this.closed = true;
    try {
      this.db?.close();
    } catch {
      // ignore
    }
  }

  private execAll(sql: string, params: (string | number | null)[] = []): Record<string, unknown>[] {
    if (this.closed || !this.db) return [];
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const rows: Record<string, unknown>[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
  }

  private getKvRaw(key: string): string | null {
    const rows = this.execAll('SELECT value FROM kv_store WHERE key = ? LIMIT 1', [key]);
    return rows.length ? String(rows[0].value) : null;
  }

  private setKvRaw(key: string, value: string): void {
    this.db.run(
      'INSERT INTO kv_store (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      [key, value]
    );
  }

  private rowToAnnouncement(
    r: Record<string, unknown>,
    opts?: { lightweight?: boolean; trackerMap?: Map<string, ApplicationTrackerRecord>; savedPosCounts?: Map<string, number> }
  ): Announcement {
    const id = String(r.id);
    const parseJson = <T>(val: unknown, fallback: T): T => {
      try {
        if (!val || typeof val !== 'string') return fallback;
        return JSON.parse(val) as T;
      } catch {
        return fallback;
      }
    };
    const rawReq = parseJson<Record<string, unknown>>(r.requirements_json, {});
    const requirements =
      rawReq && Object.keys(rawReq).length > 0 ? (rawReq as unknown as AnnouncementRequirements) : undefined;
    const rawSched = parseJson<Record<string, unknown>>(r.exam_schedule_json, {});
    const examSchedule =
      rawSched && Object.keys(rawSched).length > 0 ? (rawSched as unknown as ExamSchedule) : undefined;
    const rawAi = parseJson<Record<string, unknown>>(r.ai_review_json, {});
    const aiReview = rawAi && Object.keys(rawAi).length > 0 ? (rawAi as unknown as Announcement['aiReview']) : null;

    const fullPositions = parseJson<PositionRow[]>(r.positions_json, []);
    const tracker = opts?.trackerMap?.get(id);
    const savedPosCount = opts?.savedPosCounts?.get(id) ?? 0;

    return {
      id,
      fingerprint: String(r.fingerprint),
      title: String(r.title),
      url: String(r.url),
      sourceId: String(r.source_id),
      sourceName: String(r.source_name),
      sourceLayer: String(r.source_layer) as Announcement['sourceLayer'],
      city: String(r.city),
      county: String(r.county || ''),
      organization: String(r.organization || ''),
      publishDate: String(r.publish_date || ''),
      regStartAt: r.reg_start_at ? String(r.reg_start_at) : null,
      regEndAt: r.reg_end_at ? String(r.reg_end_at) : null,
      regRawText: String(r.reg_raw_text || ''),
      isRolling: Boolean(r.is_rolling) || String(r.status) === 'rolling',
      status: String(r.status) as Announcement['status'],
      categories: parseJson(r.categories_json, ['public_official']),
      primaryCategory: String(r.primary_category) as Announcement['primaryCategory'],
      headcount: r.headcount !== null && r.headcount !== undefined ? Number(r.headcount) : null,
      summary: String(r.summary || ''),
      isExtended: Boolean(r.is_extended),
      supplements: parseJson(r.supplements_json, []),
      altSources: parseJson(r.alt_sources_json, []),
      requirements,
      attachments: parseJson<AttachmentInfo[]>(r.attachments_json, []),
      positions: opts?.lightweight ? undefined : fullPositions,
      positionCount: fullPositions.length,
      enrichmentVersion: Number(r.enrichment_version || 0),
      parseState: (r.parse_state ? String(r.parse_state) : 'pending') as Announcement['parseState'],
      contentHash: String(r.content_hash || ''),
      isHidden: Boolean(r.is_hidden),
      hideReason: String(r.hide_reason || ''),
      aiReview,
      examSchedule,
      ocrText: opts?.lightweight ? undefined : String(r.ocr_text || ''),
      ocrStatus: (r.ocr_status ? String(r.ocr_status) : 'none') as Announcement['ocrStatus'],
      isBookmarked: Boolean(r.is_bookmarked),
      isRead: Boolean(r.is_read),
      isApplied: Boolean(r.is_applied),
      trackerStage: tracker?.stage ?? null,
      manualSchedule: tracker?.manualSchedule ?? null,
      savedPositionCount: savedPosCount,
      userNote: String(r.user_note || ''),
      firstSeenAt: String(r.first_seen_at),
      lastCheckedAt: String(r.last_checked_at),
      aiEnhanced: Boolean(r.ai_enhanced),
    };
  }

  upsertAnnouncement(a: Announcement): void {
    if (this.closed || !this.db || !this.acceptingWrites) return;
    const positionsWithKeys = (a.positions || []).map((p) => ({
      ...p,
      positionKey: p.positionKey || buildPositionKey(p),
    }));
    const searchText = buildAnnouncementSearchText({
      ...a,
      positions: positionsWithKeys,
    });

    this.db.run(
      `INSERT INTO announcements (
        id, fingerprint, title, url, source_id, source_name, source_layer,
        city, county, organization, publish_date, reg_start_at, reg_end_at,
        reg_raw_text, is_rolling, status, categories_json, primary_category, headcount,
        summary, is_extended, supplements_json, alt_sources_json,
        is_bookmarked, is_read, is_applied, user_note,
        first_seen_at, last_checked_at, ai_enhanced,
        requirements_json, attachments_json, positions_json, enrichment_version, ai_review_json,
        parse_state, content_hash, is_hidden, hide_reason,
        exam_schedule_json, search_text, ocr_text, ocr_status, geo_version, search_index_version
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(id) DO UPDATE SET
        fingerprint=excluded.fingerprint,
        title=excluded.title,
        url=excluded.url,
        source_id=excluded.source_id,
        source_name=excluded.source_name,
        source_layer=excluded.source_layer,
        city=excluded.city,
        county=excluded.county,
        organization=excluded.organization,
        publish_date=excluded.publish_date,
        reg_start_at=excluded.reg_start_at,
        reg_end_at=excluded.reg_end_at,
        reg_raw_text=excluded.reg_raw_text,
        is_rolling=excluded.is_rolling,
        status=excluded.status,
        categories_json=excluded.categories_json,
        primary_category=excluded.primary_category,
        headcount=excluded.headcount,
        summary=excluded.summary,
        is_extended=excluded.is_extended,
        supplements_json=excluded.supplements_json,
        alt_sources_json=excluded.alt_sources_json,
        last_checked_at=excluded.last_checked_at,
        ai_enhanced=excluded.ai_enhanced,
        requirements_json=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash) OR excluded.requirements_json != '{}'
          THEN excluded.requirements_json
          ELSE announcements.requirements_json
        END,
        attachments_json=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash)
            OR excluded.enrichment_version >= announcements.enrichment_version
            OR excluded.attachments_json != '[]'
          THEN excluded.attachments_json
          ELSE announcements.attachments_json
        END,
        positions_json=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash)
            OR excluded.enrichment_version > announcements.enrichment_version
            OR excluded.positions_json != '[]'
          THEN excluded.positions_json
          ELSE announcements.positions_json
        END,
        enrichment_version=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash)
          THEN excluded.enrichment_version
          ELSE MAX(announcements.enrichment_version, excluded.enrichment_version)
        END,
        parse_state=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash)
          THEN excluded.parse_state
          WHEN excluded.enrichment_version >= announcements.enrichment_version
          THEN excluded.parse_state
          ELSE announcements.parse_state
        END,
        content_hash=CASE WHEN excluded.content_hash != '' THEN excluded.content_hash ELSE announcements.content_hash END,
        is_hidden=excluded.is_hidden,
        hide_reason=excluded.hide_reason,
        exam_schedule_json=CASE WHEN excluded.exam_schedule_json != '{}' THEN excluded.exam_schedule_json ELSE announcements.exam_schedule_json END,
        search_text=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash)
            OR excluded.enrichment_version > announcements.enrichment_version
            OR excluded.positions_json != '[]'
            OR announcements.positions_json = '[]'
            OR announcements.search_text = ''
          THEN excluded.search_text
          ELSE announcements.search_text
        END,
        ocr_text=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash) THEN ''
          WHEN excluded.ocr_text != '' THEN excluded.ocr_text
          ELSE announcements.ocr_text
        END,
        ocr_hash=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash) THEN ''
          ELSE announcements.ocr_hash
        END,
        ocr_status=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash) THEN 'none'
          WHEN excluded.ocr_status != 'none' THEN excluded.ocr_status
          ELSE announcements.ocr_status
        END,
        geo_version=MAX(announcements.geo_version, excluded.geo_version),
        search_index_version=MAX(announcements.search_index_version, excluded.search_index_version),
        ai_review_json=CASE
          WHEN (announcements.content_hash != '' AND excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash) THEN ''
          WHEN excluded.ai_review_json != '' THEN excluded.ai_review_json
          ELSE announcements.ai_review_json
        END`,
      [
        a.id, a.fingerprint, a.title, a.url, a.sourceId, a.sourceName, a.sourceLayer,
        a.city, a.county, a.organization, a.publishDate, a.regStartAt, a.regEndAt,
        a.regRawText, a.isRolling ? 1 : 0, a.status, JSON.stringify(a.categories), a.primaryCategory, a.headcount,
        a.summary, a.isExtended ? 1 : 0, JSON.stringify(a.supplements || []), JSON.stringify(a.altSources || []),
        a.isBookmarked ? 1 : 0, a.isRead ? 1 : 0, a.isApplied ? 1 : 0, a.userNote || '',
        a.firstSeenAt, a.lastCheckedAt, a.aiEnhanced ? 1 : 0,
        a.requirements ? JSON.stringify(a.requirements) : '{}',
        JSON.stringify(a.attachments || []),
        JSON.stringify(positionsWithKeys),
        a.enrichmentVersion ?? 0,
        a.aiReview ? JSON.stringify(a.aiReview) : '',
        a.parseState || 'pending',
        a.contentHash || '',
        a.isHidden ? 1 : 0,
        a.hideReason || '',
        a.examSchedule ? JSON.stringify(a.examSchedule) : '{}',
        searchText,
        a.ocrText || '',
        a.ocrStatus || 'none',
        CURRENT_GEO_VERSION,
        CURRENT_SEARCH_INDEX_VERSION,
      ]
    );
    this.markMutated('normal');
  }

  getAnnouncementById(id: string): Announcement | null {
    const rows = this.execAll('SELECT * FROM announcements WHERE id = ? LIMIT 1', [id]);
    if (!rows.length) return null;
    const trackerMap = this.getTrackerMap();
    const savedCounts = this.getSavedPositionCountMap();
    return this.rowToAnnouncement(rows[0], { trackerMap, savedPosCounts: savedCounts });
  }

  getAnnouncementByUrl(url: string): Announcement | null {
    const rows = this.execAll('SELECT * FROM announcements WHERE url = ? LIMIT 1', [url]);
    if (!rows.length) return null;
    return this.rowToAnnouncement(rows[0]);
  }

  getAnnouncementByFingerprint(fp: string): Announcement | null {
    const rows = this.execAll('SELECT * FROM announcements WHERE fingerprint = ? LIMIT 1', [fp]);
    if (!rows.length) return null;
    return this.rowToAnnouncement(rows[0]);
  }

  /**
   * 跨地市核心标题指纹匹配（合并“省直转发源”与“济南医院官网”等同一公告）
   */
  getAnnouncementByCoreTitleFingerprint(coreFp: string): Announcement | null {
    if (!coreFp || coreFp.length < 10) return null;
    const rows = this.execAll("SELECT * FROM announcements WHERE fingerprint LIKE ? ESCAPE '\\' LIMIT 1", [
      `%::${escapeLike(coreFp)}`,
    ]);
    if (!rows.length) return null;
    return this.rowToAnnouncement(rows[0]);
  }

  /**
   * 构造已知 URL 增量索引（包含主 URL 与所有 alt_sources 备用转发链接，防止每轮重复抓取同一转发帖）
   */
  getKnownUrlIndex(): Map<string, { id: string; status: Announcement['status']; lastCheckedAt: string }> {
    const map = new Map<string, { id: string; status: Announcement['status']; lastCheckedAt: string }>();
    const rows = this.execAll('SELECT id, url, alt_sources_json, status, last_checked_at FROM announcements');
    for (const r of rows) {
      const entry = {
        id: String(r.id),
        status: String(r.status) as Announcement['status'],
        lastCheckedAt: String(r.last_checked_at || ''),
      };
      const primaryUrl = String(r.url || '');
      if (primaryUrl) map.set(primaryUrl, entry);
      try {
        const alts = JSON.parse(String(r.alt_sources_json || '[]'));
        if (Array.isArray(alts)) {
          for (const alt of alts) {
            if (alt && typeof alt.url === 'string' && alt.url) {
              if (!map.has(alt.url)) map.set(alt.url, entry);
            }
          }
        }
      } catch {
        // ignore malformed alt_sources
      }
    }
    return map;
  }

  /**
   * 轻量查询（不含大字段 positions_json），供补充/核减公告关联使用（含 is_hidden=1 核减公告！修复 P0-8）
   */
  getLightweightAnnouncementsForLinking(): Array<{
    id: string;
    title: string;
    url: string;
    city: string;
    organization: string;
    publishDate: string;
    regStartAt: string | null;
    regEndAt: string | null;
    isRolling: boolean;
    status: Announcement['status'];
    isExtended: boolean;
    supplements: Announcement['supplements'];
    isHidden: boolean;
    hideReason: string;
    sourceId: string;
  }> {
    return this.execAll(
      `SELECT id, title, url, city, organization, publish_date, reg_start_at, reg_end_at,
              is_rolling, status, is_extended, supplements_json, is_hidden, hide_reason, source_id
       FROM announcements`
    ).map((r) => ({
      id: String(r.id),
      title: String(r.title),
      url: String(r.url),
      city: String(r.city),
      organization: String(r.organization || ''),
      publishDate: String(r.publish_date || ''),
      regStartAt: r.reg_start_at ? String(r.reg_start_at) : null,
      regEndAt: r.reg_end_at ? String(r.reg_end_at) : null,
      isRolling: Boolean(r.is_rolling),
      status: String(r.status) as Announcement['status'],
      isExtended: Boolean(r.is_extended),
      supplements: (() => {
        try {
          return JSON.parse(String(r.supplements_json || '[]'));
        } catch {
          return [];
        }
      })(),
      isHidden: Boolean(r.is_hidden),
      hideReason: String(r.hide_reason || ''),
      sourceId: String(r.source_id),
    }));
  }

  updateSupplementsAndDeadline(
    id: string,
    patch: {
      supplements: Announcement['supplements'];
      isExtended?: boolean;
      regEndAt?: string | null;
      status?: Announcement['status'];
    }
  ): void {
    if (this.closed || !this.db || !this.acceptingWrites) return;
    const fields = ['supplements_json = ?'];
    const params: (string | number | null)[] = [JSON.stringify(patch.supplements || [])];
    if (patch.isExtended !== undefined) {
      fields.push('is_extended = ?');
      params.push(patch.isExtended ? 1 : 0);
    }
    if (patch.regEndAt !== undefined) {
      fields.push('reg_end_at = ?');
      params.push(patch.regEndAt);
    }
    if (patch.status !== undefined) {
      fields.push('status = ?');
      params.push(patch.status);
    }
    params.push(id);
    this.db.run(`UPDATE announcements SET ${fields.join(', ')} WHERE id = ?`, params);
    this.markMutated('normal', false);
  }

  updateEnrichment(
    id: string,
    patch: {
      requirements?: AnnouncementRequirements;
      attachments?: AttachmentInfo[];
      positions?: PositionRow[];
      examSchedule?: ExamSchedule;
      ocrText?: string;
      ocrHash?: string;
      ocrStatus?: Announcement['ocrStatus'];
      regStartAt?: string | null;
      regEndAt?: string | null;
      regRawText?: string;
      isRolling?: boolean;
      status?: Announcement['status'];
      city?: string;
      county?: string;
      enrichmentVersion?: number;
      parseState?: Announcement['parseState'];
      contentHash?: string;
      clearAiReview?: boolean;
      aiEnhanced?: boolean;
    }
  ): void {
    if (this.closed || !this.db || !this.acceptingWrites) return;
    const existing = this.getAnnouncementById(id);
    if (!existing) return;

    const fields: string[] = [];
    const params: (string | number | null)[] = [];
    let positionsWithKeys = existing.positions || [];

    if (patch.enrichmentVersion !== undefined) {
      fields.push('enrichment_version = ?');
      params.push(patch.enrichmentVersion);
    }
    if (patch.parseState !== undefined) {
      fields.push('parse_state = ?');
      params.push(patch.parseState);
    }
    if (patch.contentHash !== undefined) {
      fields.push('content_hash = ?');
      params.push(patch.contentHash);
    }
    if (patch.requirements !== undefined) {
      fields.push('requirements_json = ?');
      params.push(JSON.stringify(patch.requirements));
    }
    if (patch.attachments !== undefined) {
      fields.push('attachments_json = ?');
      params.push(JSON.stringify(patch.attachments));
    }
    if (patch.positions !== undefined) {
      positionsWithKeys = patch.positions.map((p) => ({
        ...p,
        positionKey: p.positionKey || buildPositionKey(p),
      }));
      fields.push('positions_json = ?');
      params.push(JSON.stringify(positionsWithKeys));
      // 同步检查已收藏单岗是否因官方换表漂移（H10）
      this.reconcileSavedPositionsForAnnouncement(id, positionsWithKeys);
    }
    if (patch.examSchedule !== undefined) {
      fields.push('exam_schedule_json = ?');
      params.push(JSON.stringify(patch.examSchedule));
    }
    if (patch.ocrText !== undefined) {
      fields.push('ocr_text = ?');
      params.push(patch.ocrText);
    }
    if (patch.ocrHash !== undefined) {
      fields.push('ocr_hash = ?');
      params.push(patch.ocrHash);
    }
    if (patch.ocrStatus !== undefined) {
      fields.push('ocr_status = ?');
      params.push(patch.ocrStatus);
    }
    if (patch.regStartAt !== undefined) {
      fields.push('reg_start_at = ?');
      params.push(patch.regStartAt);
    }
    if (patch.regEndAt !== undefined) {
      fields.push('reg_end_at = ?');
      params.push(patch.regEndAt);
    }
    if (patch.regRawText !== undefined) {
      fields.push('reg_raw_text = ?');
      params.push(patch.regRawText);
    }
    if (patch.isRolling !== undefined) {
      fields.push('is_rolling = ?');
      params.push(patch.isRolling ? 1 : 0);
    }
    if (patch.status !== undefined) {
      fields.push('status = ?');
      params.push(patch.status);
    }
    if (patch.city !== undefined) {
      fields.push('city = ?');
      params.push(patch.city);
      fields.push('geo_version = ?');
      params.push(CURRENT_GEO_VERSION);
    }
    if (patch.county !== undefined) {
      fields.push('county = ?');
      params.push(patch.county);
    }
    if (patch.clearAiReview) {
      fields.push("ai_review_json = ''");
    }
    if (patch.aiEnhanced !== undefined) {
      fields.push('ai_enhanced = ?');
      params.push(patch.aiEnhanced ? 1 : 0);
    }

    // 同步更新 search_text（M03）
    const nextSearchText = buildAnnouncementSearchText({
      title: existing.title,
      organization: existing.organization,
      summary: existing.summary,
      city: patch.city ?? existing.city,
      county: patch.county ?? existing.county,
      sourceName: existing.sourceName,
      ocrText: patch.ocrText ?? existing.ocrText,
      positions: positionsWithKeys,
      requirements: patch.requirements ?? existing.requirements,
    });
    fields.push('search_text = ?', 'search_index_version = ?');
    params.push(nextSearchText, CURRENT_SEARCH_INDEX_VERSION);

    params.push(id);
    this.db.run(`UPDATE announcements SET ${fields.join(', ')} WHERE id = ?`, params);
    this.markMutated('normal');
  }

  updateAiReview(id: string, review: Announcement['aiReview']): void {
    if (this.closed || !this.db || !this.acceptingWrites) return;
    this.db.run('UPDATE announcements SET ai_review_json = ? WHERE id = ?', [
      review ? JSON.stringify(review) : '',
      id,
    ]);
    this.markMutated('high', false);
  }

  getAnnouncementsNeedingEnrichment(limit = 120): Announcement[] {
    const rows = this.execAll(
      `SELECT * FROM announcements
       WHERE is_hidden = 0
         AND status IN ('urgent','open','upcoming','rolling','needs_verify')
         AND (enrichment_version < ? OR geo_version < ? OR parse_state IN ('pending', 'partial'))
       ORDER BY CASE status
         WHEN 'urgent' THEN 0
         WHEN 'open' THEN 1
         WHEN 'upcoming' THEN 2
         WHEN 'rolling' THEN 3
         ELSE 4
       END, publish_date DESC
       LIMIT ?`,
      [CURRENT_PARSER_VERSION, CURRENT_GEO_VERSION, limit]
    );
    return rows.map((r) => this.rowToAnnouncement(r));
  }

  /**
   * 更新本人（主档案）单条公告状态（高优入串行写队列，返回 mutationRevision 供调用方等待落盘）
   */
  updateUserState(
    id: string,
    patch: { isBookmarked?: boolean; isRead?: boolean; isApplied?: boolean; userNote?: string }
  ): number {
    if (this.closed || !this.db || !this.acceptingWrites) return this.mutationRevision;
    const fields: string[] = [];
    const params: (string | number | null)[] = [];
    if (patch.isBookmarked !== undefined) {
      fields.push('is_bookmarked = ?');
      params.push(patch.isBookmarked ? 1 : 0);
    }
    if (patch.isRead !== undefined) {
      fields.push('is_read = ?');
      params.push(patch.isRead ? 1 : 0);
    }
    if (patch.isApplied !== undefined) {
      fields.push('is_applied = ?');
      params.push(patch.isApplied ? 1 : 0);
    }
    if (patch.userNote !== undefined) {
      fields.push('user_note = ?');
      params.push(patch.userNote);
    }
    if (!fields.length) return this.mutationRevision;
    params.push(id);
    this.db.run(`UPDATE announcements SET ${fields.join(', ')} WHERE id = ?`, params);

    // 与 application_tracker 保持双向一致：
    // 1) 标记已报名时仅当尚未进入高阶进度才设为 applied_review（绝不回退 wait_payment/paid_exam/interview）
    // 2) 开启收藏时自动建 watching；取消收藏时若仅为自动生成的空白 watching 且无星标岗位，一并移除防粘滞
    const APPLIED_STAGES = new Set(['applied_review', 'wait_payment', 'paid_exam', 'written_done', 'interview']);
    if (patch.isApplied === true) {
      const cur = this.getApplicationTracker(id);
      if (!cur || !APPLIED_STAGES.has(cur.stage)) {
        this.upsertApplicationTrackerInternal(id, { stage: 'applied_review' });
      }
    } else if (patch.isApplied === false) {
      const cur = this.getApplicationTracker(id);
      if (cur && APPLIED_STAGES.has(cur.stage)) {
        const annRows = this.execAll('SELECT is_bookmarked FROM announcements WHERE id = ? LIMIT 1', [id]);
        const isBookmarkedNow = Boolean(annRows[0]?.is_bookmarked);
        const savedPosCnt = Number(
          this.execAll('SELECT COUNT(*) AS c FROM saved_positions WHERE announcement_id = ?', [id])[0]?.c || 0
        );
        const ms = cur.manualSchedule || {};
        const hasManualFields = Boolean(
          (ms.payEndAt && ms.payEndAt.trim()) ||
            (ms.admitCardStartAt && ms.admitCardStartAt.trim()) ||
            (ms.writtenExamAt && ms.writtenExamAt.trim()) ||
            (ms.interviewAt && ms.interviewAt.trim()) ||
            (ms.customNote && ms.customNote.trim()) ||
            (ms.accountHint && ms.accountHint.trim()) ||
            (Array.isArray(ms.manualOverrides) && ms.manualOverrides.length > 0)
        );
        if (isBookmarkedNow || savedPosCnt > 0 || hasManualFields) {
          this.upsertApplicationTrackerInternal(id, { stage: 'watching' });
        } else {
          this.db.run('DELETE FROM application_tracker WHERE announcement_id = ?', [id]);
        }
      }
    } else if (patch.isBookmarked === true) {
      const cur = this.getApplicationTracker(id);
      if (!cur) this.upsertApplicationTrackerInternal(id, { stage: 'watching' });
    } else if (patch.isBookmarked === false) {
      const cur = this.getApplicationTracker(id);
      if (cur && cur.stage === 'watching') {
        const annRows = this.execAll('SELECT is_applied FROM announcements WHERE id = ? LIMIT 1', [id]);
        const isAppliedNow = Boolean(annRows[0]?.is_applied);
        const savedPosCnt = Number(
          this.execAll('SELECT COUNT(*) AS c FROM saved_positions WHERE announcement_id = ?', [id])[0]?.c || 0
        );
        const ms = cur.manualSchedule || {};
        const hasManualFields = Boolean(
          (ms.payEndAt && ms.payEndAt.trim()) ||
            (ms.admitCardStartAt && ms.admitCardStartAt.trim()) ||
            (ms.writtenExamAt && ms.writtenExamAt.trim()) ||
            (ms.interviewAt && ms.interviewAt.trim()) ||
            (ms.customNote && ms.customNote.trim()) ||
            (ms.accountHint && ms.accountHint.trim()) ||
            (Array.isArray(ms.manualOverrides) && ms.manualOverrides.length > 0)
        );
        if (!isAppliedNow && savedPosCnt === 0 && !hasManualFields) {
          this.db.run('DELETE FROM application_tracker WHERE announcement_id = ?', [id]);
        }
      }
    }

    return this.markMutated(patch.isRead !== undefined && fields.length === 1 ? 'normal' : 'high', false);
  }

  markAllVisibleRead(): number {
    if (this.closed || !this.db || !this.acceptingWrites) return this.mutationRevision;
    this.db.run(
      "UPDATE announcements SET is_read = 1 WHERE is_hidden = 0 AND is_read = 0 AND status IN ('urgent','open','upcoming','rolling','needs_verify')"
    );
    return this.markMutated('normal', false);
  }

  // ===================== 报考进度状态机与单行岗位收藏（H10） =====================

  private getTrackerMap(): Map<string, ApplicationTrackerRecord> {
    const map = new Map<string, ApplicationTrackerRecord>();
    for (const r of this.execAll('SELECT * FROM application_tracker')) {
      let sched: ExamSchedule = {};
      try {
        sched = JSON.parse(String(r.manual_schedule_json || '{}'));
      } catch {
        sched = {};
      }
      map.set(String(r.announcement_id), {
        announcementId: String(r.announcement_id),
        stage: String(r.stage) as ApplicationStage,
        manualSchedule: sched,
        updatedAt: String(r.updated_at || ''),
      });
    }
    return map;
  }

  private getSavedPositionCountMap(): Map<string, number> {
    const map = new Map<string, number>();
    for (const r of this.execAll('SELECT announcement_id, COUNT(*) AS cnt FROM saved_positions GROUP BY announcement_id')) {
      map.set(String(r.announcement_id), Number(r.cnt || 0));
    }
    return map;
  }

  getApplicationTracker(announcementId: string): ApplicationTrackerRecord | null {
    const rows = this.execAll('SELECT * FROM application_tracker WHERE announcement_id = ? LIMIT 1', [
      announcementId,
    ]);
    if (!rows.length) return null;
    const r = rows[0];
    let sched: ExamSchedule = {};
    try {
      sched = JSON.parse(String(r.manual_schedule_json || '{}'));
    } catch {
      sched = {};
    }
    return {
      announcementId: String(r.announcement_id),
      stage: String(r.stage) as ApplicationStage,
      manualSchedule: sched,
      updatedAt: String(r.updated_at || ''),
    };
  }

  listApplicationTrackers(): ApplicationTrackerRecord[] {
    return Array.from(this.getTrackerMap().values()).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
  }

  private upsertApplicationTrackerInternal(
    announcementId: string,
    patch: { stage?: ApplicationStage | null; manualSchedule?: ExamSchedule }
  ): ApplicationTrackerRecord | null {
    const cur = this.getApplicationTracker(announcementId);
    if (patch.stage === null && !patch.manualSchedule) {
      this.db.run('DELETE FROM application_tracker WHERE announcement_id = ?', [announcementId]);
      this.db.run('UPDATE announcements SET is_applied = 0 WHERE id = ?', [announcementId]);
      return null;
    }

    const nextStage: ApplicationStage = patch.stage ?? cur?.stage ?? 'watching';
    const prevSched = cur?.manualSchedule || {};
    const nextSched: ExamSchedule = patch.manualSchedule
      ? {
          ...prevSched,
          ...patch.manualSchedule,
          scheduleRevision: (prevSched.scheduleRevision || 0) + 1,
        }
      : prevSched;
    const nowIso = new Date().toISOString();

    this.db.run(
      `INSERT INTO application_tracker (announcement_id, stage, manual_schedule_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(announcement_id) DO UPDATE SET
         stage=excluded.stage,
         manual_schedule_json=excluded.manual_schedule_json,
         updated_at=excluded.updated_at`,
      [announcementId, nextStage, JSON.stringify(nextSched), nowIso]
    );

    const isAppliedStage = ['applied_review', 'wait_payment', 'paid_exam', 'written_done', 'interview'].includes(
      nextStage
    );
    this.db.run('UPDATE announcements SET is_applied = ? WHERE id = ?', [isAppliedStage ? 1 : 0, announcementId]);

    return { announcementId, stage: nextStage, manualSchedule: nextSched, updatedAt: nowIso };
  }

  upsertApplicationTracker(
    announcementId: string,
    patch: { stage?: ApplicationStage | null; manualSchedule?: ExamSchedule }
  ): { record: ApplicationTrackerRecord | null; rev: number } {
    if (this.closed || !this.db || !this.acceptingWrites) {
      return { record: null, rev: this.mutationRevision };
    }
    const record = this.upsertApplicationTrackerInternal(announcementId, patch);
    const rev = this.markMutated('high', false);
    return { record, rev };
  }

  toggleSavedPosition(
    announcementId: string,
    position: PositionRow,
    note = ''
  ): { saved: boolean; record?: SavedPositionRecord; rev: number } {
    if (this.closed || !this.db || !this.acceptingWrites) {
      return { saved: false, rev: this.mutationRevision };
    }
    const posKey = position.positionKey || buildPositionKey(position);
    const legacyKey = buildLegacyPositionKey(position);
    const existing = this.execAll(
      'SELECT id FROM saved_positions WHERE announcement_id = ? AND (position_key = ? OR position_key = ?) LIMIT 1',
      [announcementId, posKey, legacyKey]
    );
    if (existing.length > 0) {
      this.db.run('DELETE FROM saved_positions WHERE id = ?', [String(existing[0].id)]);
      const rev = this.markMutated('high', false);
      return { saved: false, rev };
    }

    const nowIso = new Date().toISOString();
    const id = `sp_${crypto.randomBytes(6).toString('hex')}`;
    const snap: PositionRow = { ...position, positionKey: posKey };
    this.db.run(
      `INSERT INTO saved_positions (
        id, announcement_id, position_key, position_code, unit, post_name, headcount,
        major, education, source_name, snapshot_json, note, stale_warning, saved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        id,
        announcementId,
        posKey,
        snap.positionCode || '',
        snap.unit || '',
        snap.postName || '',
        snap.headcount ?? null,
        snap.major || '',
        snap.education || '',
        snap.sourceName || '',
        JSON.stringify(snap),
        note || '',
        nowIso,
      ]
    );
    // 自动把所属公告纳入关注，避免用户找不到已收藏的具体岗位
    this.db.run('UPDATE announcements SET is_bookmarked = 1 WHERE id = ?', [announcementId]);
    if (!this.getApplicationTracker(announcementId)) {
      this.upsertApplicationTrackerInternal(announcementId, { stage: 'watching' });
    }
    const rev = this.markMutated('high', false);
    return {
      saved: true,
      rev,
      record: {
        id,
        announcementId,
        positionKey: posKey,
        positionCode: snap.positionCode || '',
        unit: snap.unit || '',
        postName: snap.postName || '',
        headcount: snap.headcount ?? null,
        major: snap.major || '',
        education: snap.education || '',
        sourceName: snap.sourceName || '',
        snapshot: snap,
        note,
        staleWarning: false,
        savedAt: nowIso,
      },
    };
  }

  updateSavedPositionNote(savedPosId: string, note: string): number {
    if (this.closed || !this.db || !this.acceptingWrites) return this.mutationRevision;
    this.db.run('UPDATE saved_positions SET note = ? WHERE id = ?', [note, savedPosId]);
    return this.markMutated('high', false);
  }

  listSavedPositions(announcementId?: string): SavedPositionRecord[] {
    const sql = announcementId
      ? `SELECT sp.*, a.title AS ann_title, a.city AS ann_city, a.reg_end_at AS ann_reg_end_at
         FROM saved_positions sp
         LEFT JOIN announcements a ON a.id = sp.announcement_id
         WHERE sp.announcement_id = ?
         ORDER BY sp.saved_at DESC`
      : `SELECT sp.*, a.title AS ann_title, a.city AS ann_city, a.reg_end_at AS ann_reg_end_at
         FROM saved_positions sp
         LEFT JOIN announcements a ON a.id = sp.announcement_id
         ORDER BY sp.saved_at DESC`;
    const rows = this.execAll(sql, announcementId ? [announcementId] : []);
    return rows.map((r) => {
      let snapshot: PositionRow;
      try {
        snapshot = JSON.parse(String(r.snapshot_json || '{}'));
      } catch {
        snapshot = {
          rowIndex: 0,
          positionKey: String(r.position_key),
          sourceName: String(r.source_name || ''),
          unit: String(r.unit || ''),
          postName: String(r.post_name || ''),
          headcount: r.headcount !== null && r.headcount !== undefined ? Number(r.headcount) : null,
          education: String(r.education || ''),
          major: String(r.major || ''),
          age: '',
          gradStatus: '',
          political: '',
          workExp: '',
          other: '',
          rawText: '',
        };
      }
      return {
        id: String(r.id),
        announcementId: String(r.announcement_id),
        announcementTitle: r.ann_title ? String(r.ann_title) : '',
        announcementCity: r.ann_city ? String(r.ann_city) : '',
        announcementRegEndAt: r.ann_reg_end_at ? String(r.ann_reg_end_at) : null,
        positionKey: String(r.position_key),
        positionCode: String(r.position_code || ''),
        unit: String(r.unit || ''),
        postName: String(r.post_name || ''),
        headcount: r.headcount !== null && r.headcount !== undefined ? Number(r.headcount) : null,
        major: String(r.major || ''),
        education: String(r.education || ''),
        sourceName: String(r.source_name || ''),
        snapshot,
        note: String(r.note || ''),
        staleWarning: Boolean(r.stale_warning),
        savedAt: String(r.saved_at || ''),
      };
    });
  }

  /**
   * 官方换附件重新拆表后，核对已收藏的单行岗位：匹配则刷新快照、消失则保留快照并标 stale_warning（H10）
   */
  private reconcileSavedPositionsForAnnouncement(announcementId: string, latestPositions: PositionRow[]): void {
    const saved = this.execAll('SELECT id, position_key FROM saved_positions WHERE announcement_id = ?', [
      announcementId,
    ]);
    if (!saved.length) return;
    const byKey = new Map<string, PositionRow>();
    const byLegacyKey = new Map<string, PositionRow>();
    for (const p of latestPositions) {
      const pk = p.positionKey || buildPositionKey(p);
      byKey.set(pk, p);
      const lk = buildLegacyPositionKey(p);
      if (!byLegacyKey.has(lk)) byLegacyKey.set(lk, p);
    }
    for (const row of saved) {
      const key = String(row.position_key);
      const found = byKey.get(key) || byLegacyKey.get(key);
      if (found) {
        this.db.run(
          'UPDATE saved_positions SET snapshot_json = ?, headcount = ?, major = ?, education = ?, stale_warning = 0 WHERE id = ?',
          [JSON.stringify(found), found.headcount ?? null, found.major || '', found.education || '', String(row.id)]
        );
      } else {
        this.db.run('UPDATE saved_positions SET stale_warning = 1 WHERE id = ?', [String(row.id)]);
      }
    }
  }

  /**
   * 汇总所有关注/拟报/已报名公告的报考日程，自动检测同日笔试/面试撞期（H10）
   */
  getCalendarEvents(): CalendarEventItem[] {
    const trackerMap = this.getTrackerMap();
    const rows = this.execAll(
      `SELECT id, title, city, reg_end_at, exam_schedule_json, is_bookmarked, is_applied
       FROM announcements
       WHERE is_bookmarked = 1 OR is_applied = 1 OR id IN (SELECT announcement_id FROM application_tracker)`
    );

    const events: CalendarEventItem[] = [];
    for (const r of rows) {
      const id = String(r.id);
      const title = String(r.title || '');
      const city = String(r.city || '');
      const tracker = trackerMap.get(id);
      const stage = tracker?.stage ?? null;
      if (stage === 'dropped' || stage === 'rejected') continue;

      let autoSched: ExamSchedule = {};
      try {
        autoSched = JSON.parse(String(r.exam_schedule_json || '{}'));
      } catch {
        autoSched = {};
      }
      const manual = tracker?.manualSchedule || {};
      const clearedOverrides = new Set(Array.isArray(manual.manualOverrides) ? manual.manualOverrides : []);
      const pick = (k: keyof ExamSchedule): { val: string | null; isManual: boolean } => {
        const mv = manual[k];
        if (typeof mv === 'string' && mv.trim()) return { val: mv.trim(), isManual: true };
        // 若用户在日程编辑器里主动清空了某项自动识别日期（记录在 manualOverrides），尊重清空不再回退自动值
        if (clearedOverrides.has(String(k)) && (mv === '' || mv === null || mv === undefined)) {
          return { val: null, isManual: true };
        }
        const av = autoSched[k];
        if (typeof av === 'string' && av.trim()) return { val: av.trim(), isManual: false };
        return { val: null, isManual: false };
      };

      const pushEvt = (
        eventType: CalendarEventItem['eventType'],
        label: string,
        dt: string | null,
        isManual: boolean
      ) => {
        if (!dt) return;
        const m = dt.match(/^(\d{4}-\d{2}-\d{2})/);
        if (!m) return;
        events.push({
          id: `${id}:${eventType}:${m[1]}`,
          announcementId: id,
          title,
          city,
          eventType,
          label,
          dateTime: dt,
          dateYmd: m[1],
          stage,
          isBookmarked: Boolean(r.is_bookmarked),
          isManual,
        });
      };

      const regEnd = r.reg_end_at ? String(r.reg_end_at) : null;
      pushEvt('reg_end', '报名截止', regEnd, false);
      const pay = pick('payEndAt');
      pushEvt('pay_end', '缴费截止', pay.val, pay.isManual);
      const admit = pick('admitCardStartAt');
      pushEvt('admit_card', '打印准考证', admit.val, admit.isManual);
      const written = pick('writtenExamAt');
      pushEvt('written_exam', '笔试日期', written.val, written.isManual);
      const interview = pick('interviewAt');
      pushEvt('interview', '面试日期', interview.val, interview.isManual);
    }

    // 标红同日 ≥2 场笔试/面试撞期
    const examDayCount = new Map<string, number>();
    for (const e of events) {
      if (e.eventType === 'written_exam' || e.eventType === 'interview') {
        examDayCount.set(e.dateYmd, (examDayCount.get(e.dateYmd) || 0) + 1);
      }
    }
    for (const e of events) {
      if ((e.eventType === 'written_exam' || e.eventType === 'interview') && (examDayCount.get(e.dateYmd) || 0) >= 2) {
        e.hasConflict = true;
      }
    }

    events.sort((a, b) => a.dateTime.localeCompare(b.dateTime));
    return events;
  }

  // ===================== 提醒去重表 =====================

  hasReminderFired(reminderKey: string): boolean {
    return this.execAll('SELECT 1 FROM reminder_log WHERE reminder_key = ? LIMIT 1', [reminderKey]).length > 0;
  }

  recordReminderFired(reminderKey: string, announcementId: string, eventType: string): void {
    if (this.closed || !this.db || !this.acceptingWrites) return;
    this.db.run(
      'INSERT OR IGNORE INTO reminder_log (reminder_key, announcement_id, event_type, fired_at) VALUES (?, ?, ?, ?)',
      [reminderKey, announcementId, eventType, new Date().toISOString()]
    );
    this.markMutated('normal', false);
  }

  // ===================== 亲友临时试算画像（D4 / H09） =====================

  listTrialProfiles(): TrialProfilePreset[] {
    const raw = this.getKvRaw('trial_profiles');
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw) as TrialProfilePreset[];
      if (!Array.isArray(arr)) return [];
      return arr.map((t) => ({
        ...t,
        profile: normalizeCandidateProfile(t.profile),
      }));
    } catch {
      return [];
    }
  }

  getTrialProfileById(id: string): TrialProfilePreset | null {
    return this.listTrialProfiles().find((t) => t.id === id) || null;
  }

  saveTrialProfile(preset: { id?: string; label: string; profile: CandidateProfile }): {
    preset: TrialProfilePreset;
    list: TrialProfilePreset[];
    rev: number;
  } {
    const list = this.listTrialProfiles();
    const nowIso = new Date().toISOString();
    const cleanProfile = normalizeCandidateProfile({ ...preset.profile, enabled: true });
    let saved: TrialProfilePreset;
    const existingIdx = preset.id ? list.findIndex((t) => t.id === preset.id) : -1;
    if (existingIdx >= 0) {
      saved = {
        ...list[existingIdx],
        label: preset.label.trim() || list[existingIdx].label,
        profile: cleanProfile,
        updatedAt: nowIso,
      };
      list[existingIdx] = saved;
    } else {
      saved = {
        id: `trial_${crypto.randomBytes(5).toString('hex')}`,
        label: preset.label.trim() || `亲友试算 ${list.length + 1}`,
        profile: cleanProfile,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      list.unshift(saved);
    }
    const capped = list.slice(0, 12);
    if (!this.closed && this.db && this.acceptingWrites) {
      this.setKvRaw('trial_profiles', JSON.stringify(capped));
    }
    const rev = this.markMutated('high', false);
    return { preset: saved, list: capped, rev };
  }

  deleteTrialProfile(id: string): { list: TrialProfilePreset[]; rev: number } {
    const next = this.listTrialProfiles().filter((t) => t.id !== id);
    if (!this.closed && this.db && this.acceptingWrites) {
      this.setKvRaw('trial_profiles', JSON.stringify(next));
    }
    const rev = this.markMutated('high', false);
    return { list: next, rev };
  }

  // ===================== 状态重算、轻量列表投影与全局统计 =====================

  private recalculateAllStatusesInTx(now: Date = new Date()): boolean {
    const rows = this.execAll(
      'SELECT id, reg_start_at, reg_end_at, is_rolling, status, publish_date, reg_raw_text FROM announcements'
    );
    const ninetyDaysMs = 90 * 24 * 3600 * 1000;
    const rollingMaxAgeMs = 365 * 24 * 3600 * 1000;
    let changed = false;

    for (const r of rows) {
      const oldStatus = String(r.status);
      const regStartAt = r.reg_start_at ? String(r.reg_start_at) : null;
      const regEndAt = r.reg_end_at ? String(r.reg_end_at) : null;
      const publishDate = String(r.publish_date || '');
      const rawText = String(r.reg_raw_text || '');
      const isRolling = Boolean(r.is_rolling) || oldStatus === 'rolling';

      let next = computeRegistrationStatus(regStartAt, regEndAt, isRolling, now);

      // 无硬截止日且非长期有效时，超 90 天保持 expired
      if (!regEndAt && !isRolling && next === 'needs_verify') {
        const pubMs = publishDate ? parseLocalDateTimeMs(publishDate) : null;
        const over90Days = pubMs !== null && now.getTime() - pubMs > ninetyDaysMs;
        if (oldStatus === 'expired' || over90Days || rawText.includes('已超90天')) {
          next = 'expired';
        }
      }
      // 纯无硬截止日长期帖超 365 天降级为 needs_verify 提醒复核（P0-5）
      if (!regEndAt && isRolling && next === 'rolling') {
        const pubMs = publishDate ? parseLocalDateTimeMs(publishDate) : null;
        if (pubMs !== null && now.getTime() - pubMs > rollingMaxAgeMs) {
          next = 'needs_verify';
        }
      }

      if (next !== oldStatus) {
        this.db.run('UPDATE announcements SET status = ? WHERE id = ?', [next, String(r.id)]);
        changed = true;
      }
    }
    return changed;
  }

  recalculateAllStatuses(now: Date = new Date()): void {
    if (this.closed || !this.db || !this.acceptingWrites) return;
    const changed = this.runInTransaction(() => this.recalculateAllStatusesInTx(now));
    if (changed) this.markMutated('normal');
  }

  private getEffectiveProfileForFilter(
    filter: AnnouncementFilter,
    profileOverride?: CandidateProfile
  ): CandidateProfile {
    if (profileOverride) return profileOverride;
    if (filter.sessionMode === 'trial') {
      if (!filter.trialProfileId) {
        throw new Error('当前处于亲友试算模式，但未指定有效的试算档案，已拒绝回退到本人档案');
      }
      const preset = this.getTrialProfileById(filter.trialProfileId);
      if (!preset) {
        throw new Error('该亲友试算档案已不存在或被删除，请重新选择或切回本人档案');
      }
      return preset.profile;
    }
    return this.getCandidateProfile();
  }

  private getEvalBucket(profile: CandidateProfile, dayKey: string): Map<string, ReturnType<typeof evaluateAnnouncementFit>> {
    const profileHash = crypto
      .createHash('md5')
      .update(JSON.stringify(profile))
      .digest('hex')
      .slice(0, 12);
    const cacheGroupKey = `${profileHash}:${this.contentMatchRevision}:${dayKey}`;
    let bucket = this.listEvalBuckets.get(cacheGroupKey);
    if (!bucket) {
      // 最多保留 3 个画像桶（本人 + 最近试算档案），防止主模式与试算模式交替查询互相击穿
      if (this.listEvalBuckets.size >= 3) {
        const oldestKey = this.listEvalBuckets.keys().next().value;
        if (oldestKey) this.listEvalBuckets.delete(oldestKey);
      }
      bucket = new Map();
      this.listEvalBuckets.set(cacheGroupKey, bucket);
    }
    return bucket;
  }

  private evaluateWithBucket(
    ann: Announcement,
    profile: CandidateProfile,
    bucket: Map<string, ReturnType<typeof evaluateAnnouncementFit>>
  ) {
    const hit = bucket.get(ann.id);
    if (hit) return hit;
    const ev = evaluateAnnouncementFit(ann, profile);
    if (bucket.size > 15000) bucket.clear();
    bucket.set(ann.id, ev);
    return ev;
  }

  queryAnnouncements(filter: AnnouncementFilter = {}, profileOverride?: CandidateProfile): Announcement[] {
    const where: string[] = [];
    const params: (string | number | null)[] = [];
    const isTrial = filter.sessionMode === 'trial';

    // P0-01：试算模式严禁查询本人收藏/已报/跟踪集合
    if (isTrial && filter.tab === 'saved') {
      return [];
    }

    if (filter.tab !== 'saved') {
      where.push('is_hidden = 0');
    }

    if (filter.city) {
      where.push('city = ?');
      params.push(filter.city);
    }
    if (filter.county) {
      where.push('county = ?');
      params.push(filter.county);
    }
    if (filter.onlyUnread && !isTrial) {
      where.push('is_read = 0');
    }

    switch (filter.tab || 'active') {
      case 'active':
        where.push("status IN ('urgent','open','upcoming','rolling','needs_verify')");
        break;
      case 'urgent':
        where.push("status = 'urgent'");
        break;
      case 'upcoming':
        where.push("status = 'upcoming'");
        break;
      case 'rolling':
        where.push("status = 'rolling'");
        break;
      case 'needs_verify':
        where.push("status = 'needs_verify'");
        break;
      case 'saved':
        where.push('(is_bookmarked = 1 OR is_applied = 1 OR id IN (SELECT announcement_id FROM application_tracker))');
        break;
      case 'expired':
        where.push("status = 'expired'");
        break;
      case 'all':
        break;
    }

    // 多关键词空格分词 AND 匹配，转义 LIKE 通配符 % / _ 避免误命中
    const tokens = (filter.search || '')
      .trim()
      .split(/\s+/)
      .filter((t) => t.length > 0)
      .slice(0, 6);
    for (const tk of tokens) {
      const kw = `%${escapeLike(tk)}%`;
      where.push("(search_text LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR organization LIKE ? ESCAPE '\\')");
      params.push(kw, kw, kw);
    }

    const sql = `SELECT * FROM announcements ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    const trackerMap = isTrial ? new Map<string, ApplicationTrackerRecord>() : this.getTrackerMap();
    const savedPosCounts = isTrial ? new Map<string, number>() : this.getSavedPositionCountMap();

    const activeProfile = this.getEffectiveProfileForFilter(filter, profileOverride);
    const profileActive = hasConfiguredProfile(activeProfile);
    const now = new Date();
    const dayKey = formatDateYmd(now);
    const evalBucket = profileActive ? this.getEvalBucket(activeProfile, dayKey) : null;

    let list = this.execAll(sql, params).map((r) => {
      const rowId = String(r.id);
      const canSkipFullParse =
        Boolean(filter.lightweight) && tokens.length === 0 && (!evalBucket || evalBucket.has(rowId));
      let full = this.rowToAnnouncement(r, { lightweight: canSkipFullParse, trackerMap, savedPosCounts });
      // H09 / P0-01：试算模式下强制剥离主档案全部私人数据
      if (isTrial) {
        full = sanitizeAnnouncementForTrial(full);
      }

      // 计算表内搜索命中行数
      if (tokens.length > 0 && full.positions && full.positions.length > 0) {
        const lowerTokens = tokens.map((t) => t.toLowerCase());
        let hitCount = 0;
        for (const p of full.positions) {
          const hay = [p.unit, p.postName, p.major, p.education, p.professionalTitle, p.age, p.other]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (lowerTokens.every((t) => hay.includes(t))) hitCount += 1;
        }
        full.searchHitPositions = hitCount;
      }

      if (evalBucket) {
        const ev = this.evaluateWithBucket(full, activeProfile, evalBucket);
        const { positionResults: _omit, ...summary } = ev;
        full.listMatchSummary = summary;
      }

      if (filter.lightweight) {
        full.positions = undefined;
        full.ocrText = undefined;
      }
      return full;
    });

    if (filter.onlyTodayNew) {
      list = list.filter((a) => isTimestampLocalToday(a.firstSeenAt, now));
    }

    if (filter.categories && filter.categories.length > 0) {
      const set = new Set(filter.categories);
      list = list.filter((a) => a.categories.some((c) => set.has(c)) || set.has(a.primaryCategory));
    }

    const statusOrder: Record<string, number> = {
      urgent: 0,
      open: 1,
      upcoming: 2,
      needs_verify: 3,
      rolling: 4,
      expired: 5,
    };
    const tierOrder: Record<string, number> = {
      precise: 0,
      qualified: 1,
      pending: 2,
      low_fit: 3,
      mismatch: 4,
      unset: 5,
    };

    const sortBy = filter.sortBy || (profileActive ? 'smart' : 'urgency');
    list.sort((a, b) => {
      if (sortBy === 'smart' && profileActive) {
        const ta = tierOrder[a.listMatchSummary?.displayTier || 'unset'] ?? 5;
        const tb = tierOrder[b.listMatchSummary?.displayTier || 'unset'] ?? 5;
        if (ta !== tb) return ta - tb;
        const sa = a.listMatchSummary?.relevanceScore ?? 0;
        const sb = b.listMatchSummary?.relevanceScore ?? 0;
        if (sa !== sb) return sb - sa;
      }
      if (sortBy === 'newest') {
        const cmp = (b.publishDate || b.firstSeenAt).localeCompare(a.publishDate || a.firstSeenAt);
        if (cmp !== 0) return cmp;
      }
      if (sortBy === 'headcount') {
        const cmp = (b.headcount || 0) - (a.headcount || 0);
        if (cmp !== 0) return cmp;
      }
      // urgency 严格弱序比较器（修复 P0-1 缺失 regEndAt 破坏传递性问题）
      const oa = statusOrder[a.status] ?? 9;
      const ob = statusOrder[b.status] ?? 9;
      if (oa !== ob) return oa - ob;
      const ea = parseLocalDateTimeMs(a.regEndAt);
      const eb = parseLocalDateTimeMs(b.regEndAt);
      if (ea !== null && eb !== null && ea !== eb) return ea - eb;
      if (ea !== null && eb === null) return -1;
      if (ea === null && eb !== null) return 1;
      const pubCmp = (b.publishDate || '').localeCompare(a.publishDate || '');
      if (pubCmp !== 0) return pubCmp;
      return a.id.localeCompare(b.id);
    });

    if (typeof filter.offset === 'number' && filter.offset > 0) {
      list = list.slice(filter.offset);
    }
    if (typeof filter.limit === 'number' && filter.limit > 0) {
      list = list.slice(0, filter.limit);
    }
    return list;
  }

  /**
   * 全局在报匹配统计（供「我的」页面独立使用，支持亲友试算档案严格隔离 P0-01）
   */
  getGlobalFitStats(profileOverride?: CandidateProfile): GlobalFitStats {
    const profile = profileOverride || this.getCandidateProfile();
    const active = this.queryAnnouncements(
      { tab: 'active', lightweight: true, sessionMode: profileOverride ? 'trial' : 'main' },
      profile
    );
    const stats: GlobalFitStats = {
      totalActive: active.length,
      confirmedCount: 0,
      likelyCheckCount: 0,
      pendingCount: 0,
      lowFitCount: 0,
      ineligibleCount: 0,
      filteredTotalCount: 0,
    };
    if (!hasConfiguredProfile(profile)) return stats;
    for (const item of active) {
      const es = item.listMatchSummary?.eligibilityStatus;
      const dt = item.listMatchSummary?.displayTier;
      if (es === 'confirmed_eligible') stats.confirmedCount += 1;
      else if (es === 'likely_eligible_check') stats.likelyCheckCount += 1;
      else if (es === 'needs_manual_review' || dt === 'pending') stats.pendingCount += 1;
      else if (es === 'low_fit' || dt === 'low_fit') stats.lowFitCount += 1;
      else if (es === 'ineligible' || dt === 'mismatch') stats.ineligibleCount += 1;
    }
    stats.filteredTotalCount = stats.lowFitCount + stats.ineligibleCount;
    return stats;
  }

  getStats(sources: SourceConfig[]): DashboardStats {
    const rows = this.execAll(
      'SELECT id, status, first_seen_at, is_bookmarked, is_applied, is_read, is_hidden FROM announcements'
    );
    const now = new Date();
    const trackerMap = this.getTrackerMap();
    let urgentCount = 0;
    let openCount = 0;
    let upcomingCount = 0;
    let rollingCount = 0;
    let needsVerifyCount = 0;
    let expiredCount = 0;
    let todayNewCount = 0;
    let unreadActiveCount = 0;
    let bookmarkedCount = 0;
    let savedTabCount = 0;
    let appliedCount = 0;

    for (const r of rows) {
      const id = String(r.id);
      const hidden = Boolean(r.is_hidden);
      const isBookmarked = Boolean(r.is_bookmarked);
      const isApplied = Boolean(r.is_applied);
      if (isBookmarked) bookmarkedCount++;
      if (isApplied) appliedCount++;
      if (isBookmarked || isApplied || trackerMap.has(id)) savedTabCount++;
      if (hidden) continue;

      const st = String(r.status);
      if (st === 'urgent') urgentCount++;
      else if (st === 'open') openCount++;
      else if (st === 'upcoming') upcomingCount++;
      else if (st === 'rolling') rollingCount++;
      else if (st === 'needs_verify') needsVerifyCount++;
      else if (st === 'expired') expiredCount++;

      if (st !== 'expired') {
        if (isTimestampLocalToday(String(r.first_seen_at || ''), now)) todayNewCount++;
        if (!r.is_read) unreadActiveCount++;
      }
    }

    const trackedCount = trackerMap.size;
    let activeTrackedCount = 0;
    for (const tr of trackerMap.values()) {
      if (tr.stage !== 'rejected' && tr.stage !== 'dropped') activeTrackedCount++;
    }
    const savedPositionCount = Number(
      this.execAll('SELECT COUNT(*) AS c FROM saved_positions')[0]?.c || 0
    );

    const allHealthRows = this.getAllSourceHealth();
    const activeSourceIds = sources.length > 0 ? new Set(sources.map((s) => s.id)) : null;
    const healthRows = activeSourceIds
      ? allHealthRows.filter((h) => activeSourceIds.has(h.sourceId))
      : allHealthRows;
    // O01 修正：仅真正抓到链接的 ok 计入健康，warn（空抓 0 条）与 error 分开统计，且剔除规则库已下线的孤儿健康行
    const healthySources = healthRows.filter((h) => h.status === 'ok').length;
    const warnSources = healthRows.filter((h) => h.status === 'warn').length;
    const errorSources = healthRows.filter((h) => h.status === 'error').length;

    let latestHealthRunAt: string | null = null;
    for (const h of allHealthRows) {
      if (h.lastRunAt && (!latestHealthRunAt || h.lastRunAt > latestHealthRunAt)) {
        latestHealthRunAt = h.lastRunAt;
      }
    }
    const lastMeta = this.getLastCrawlMeta();
    const lastCrawlAt =
      lastMeta?.finishedAt && (!latestHealthRunAt || lastMeta.finishedAt >= latestHealthRunAt)
        ? lastMeta.finishedAt
        : latestHealthRunAt;

    return {
      totalActive: urgentCount + openCount + upcomingCount + rollingCount + needsVerifyCount,
      urgentCount,
      openCount,
      upcomingCount,
      rollingCount,
      needsVerifyCount,
      todayNewCount,
      unreadActiveCount,
      bookmarkedCount,
      savedTabCount,
      appliedCount,
      trackedCount,
      activeTrackedCount,
      savedPositionCount,
      expiredCount,
      totalSources: sources.length,
      enabledSources: sources.filter((s) => s.enabled).length,
      healthySources,
      warnSources,
      errorSources,
      lastCrawlAt,
      lastCrawlMode: lastMeta?.mode ?? null,
      lastCrawlSuccessSources: lastMeta?.successSources ?? null,
      lastCrawlTotalSources: lastMeta?.totalSources ?? null,
      lastCrawlNewFound: lastMeta?.newFound ?? null,
    };
  }

  // ===================== 最近一次刷新记录 =====================

  getLastCrawlMeta(): {
    finishedAt: string;
    mode: 'fast' | 'full' | 'single';
    completedSources: number;
    successSources: number;
    totalSources: number;
    newFound: number;
  } | null {
    const raw = this.getKvRaw('last_crawl_meta');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as {
        finishedAt?: string;
        mode?: 'fast' | 'full' | 'single';
        completedSources?: number;
        successSources?: number;
        totalSources?: number;
        newFound?: number;
      };
      if (!parsed || typeof parsed.finishedAt !== 'string' || !parsed.finishedAt) return null;
      return {
        finishedAt: parsed.finishedAt,
        mode: parsed.mode === 'fast' || parsed.mode === 'full' || parsed.mode === 'single' ? parsed.mode : 'fast',
        completedSources: Number(parsed.completedSources || 0),
        successSources: Number(parsed.successSources || 0),
        totalSources: Number(parsed.totalSources || 0),
        newFound: Number(parsed.newFound || 0),
      };
    } catch {
      return null;
    }
  }

  saveLastCrawlMeta(meta: {
    finishedAt: string;
    mode: 'fast' | 'full' | 'single';
    completedSources: number;
    successSources: number;
    totalSources: number;
    newFound: number;
  }): number {
    if (this.closed || !this.db || !this.acceptingWrites) return this.mutationRevision;
    this.setKvRaw('last_crawl_meta', JSON.stringify(meta));
    return this.markMutated('normal', false);
  }

  // ===================== 站点健康 =====================

  upsertSourceHealth(h: SourceHealth): void {
    if (this.closed || !this.db || !this.acceptingWrites) return;
    this.db.run(
      `INSERT INTO source_health (
        source_id, last_run_at, last_ok_at, status, http_status, latency_ms,
        found_count, active_count, error_message, consecutive_failures
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_id) DO UPDATE SET
        last_run_at=excluded.last_run_at,
        last_ok_at=excluded.last_ok_at,
        status=excluded.status,
        http_status=excluded.http_status,
        latency_ms=excluded.latency_ms,
        found_count=excluded.found_count,
        active_count=excluded.active_count,
        error_message=excluded.error_message,
        consecutive_failures=excluded.consecutive_failures`,
      [
        h.sourceId, h.lastRunAt, h.lastOkAt, h.status, h.httpStatus, h.latencyMs,
        h.foundCount, h.activeCount, h.errorMessage, h.consecutiveFailures,
      ]
    );
    this.markMutated('normal', false);
  }

  deleteSourceHealth(sourceId: string): void {
    if (this.closed || !this.db || !this.acceptingWrites) return;
    this.db.run('DELETE FROM source_health WHERE source_id = ?', [sourceId]);
    this.markMutated('normal', false);
  }

  getSourceHealth(sourceId: string): SourceHealth | null {
    const rows = this.execAll('SELECT * FROM source_health WHERE source_id = ? LIMIT 1', [sourceId]);
    if (!rows.length) return null;
    const r = rows[0];
    return {
      sourceId: String(r.source_id),
      lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
      lastOkAt: r.last_ok_at ? String(r.last_ok_at) : null,
      status: String(r.status) as SourceHealth['status'],
      httpStatus: r.http_status !== null ? Number(r.http_status) : null,
      latencyMs: r.latency_ms !== null ? Number(r.latency_ms) : null,
      foundCount: Number(r.found_count || 0),
      activeCount: Number(r.active_count || 0),
      errorMessage: r.error_message ? String(r.error_message) : null,
      consecutiveFailures: Number(r.consecutive_failures || 0),
    };
  }

  getAllSourceHealth(): SourceHealth[] {
    return this.execAll('SELECT * FROM source_health').map((r) => ({
      sourceId: String(r.source_id),
      lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
      lastOkAt: r.last_ok_at ? String(r.last_ok_at) : null,
      status: String(r.status) as SourceHealth['status'],
      httpStatus: r.http_status !== null ? Number(r.http_status) : null,
      latencyMs: r.latency_ms !== null ? Number(r.latency_ms) : null,
      foundCount: Number(r.found_count || 0),
      activeCount: Number(r.active_count || 0),
      errorMessage: r.error_message ? String(r.error_message) : null,
      consecutiveFailures: Number(r.consecutive_failures || 0),
    }));
  }

  // ===================== 设置与加密密钥管理（M01） =====================

  private readDecryptedSecret(kvKey: string): string {
    const enc = this.getKvRaw(kvKey);
    if (!enc) return '';
    try {
      const plain = this.secretCrypto.decrypt(enc);
      // R1-B4：当 safeStorage 恢复可用且库处于可写状态时，将旧版 b64: 自动无感升级为 dpapi: 硬件加密
      if (
        plain &&
        enc.startsWith('b64:') &&
        this.secretCrypto.isAvailable() &&
        !this.closed &&
        this.db &&
        this.acceptingWrites
      ) {
        try {
          const upgraded = this.secretCrypto.encrypt(plain);
          if (upgraded.startsWith('dpapi:')) {
            this.setKvRaw(kvKey, upgraded);
            this.markMutated('normal', false);
          }
        } catch {
          // ignore best-effort upgrade failure
        }
      }
      return plain;
    } catch {
      return '';
    }
  }

  /**
   * 主进程内部专用（含解密后的真实密钥），严禁直接通过 IPC 返回渲染进程
   */
  getSettings(): typeof DEFAULT_SETTINGS & {
    hasAiApiKey?: boolean;
    aiApiKeyMasked?: string;
    hasGithubPublishToken?: boolean;
    githubPublishTokenMasked?: string;
  } {
    if (this.closed || !this.db) return { ...this.cachedSettings };
    const raw = this.getKvRaw('settings');
    let parsed: Record<string, unknown> = {};
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = {};
      }
    }
    const aiKey = this.readDecryptedSecret('secret_ai_api_key_enc') || String(parsed.aiApiKey || '');
    const ghToken =
      this.readDecryptedSecret('secret_github_token_enc') || String(parsed.githubPublishToken || '');

    this.cachedSettings = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      aiApiKey: aiKey,
      githubPublishToken: ghToken,
    };
    return {
      ...this.cachedSettings,
      hasAiApiKey: Boolean(aiKey),
      aiApiKeyMasked: maskSecret(aiKey),
      hasGithubPublishToken: Boolean(ghToken),
      githubPublishTokenMasked: maskSecret(ghToken),
    };
  }

  /**
   * 渲染进程安全脱敏设置视图（M01：永不返回明文 API Key 与 GitHub Token）
   */
  getSanitizedSettings() {
    const full = this.getSettings();
    return {
      ...full,
      aiApiKey: '',
      githubPublishToken: '',
      hasAiApiKey: Boolean(full.aiApiKey),
      aiApiKeyMasked: maskSecret(full.aiApiKey),
      hasGithubPublishToken: Boolean(full.githubPublishToken),
      githubPublishTokenMasked: maskSecret(full.githubPublishToken),
    };
  }

  saveSettings(
    patch: Partial<typeof DEFAULT_SETTINGS>,
    opts?: { priority?: 'normal' | 'high'; invalidateMatchCache?: boolean }
  ): ReturnType<RadarDatabase['getSanitizedSettings']> {
    const cur = this.getSettings();
    // M01 / P0-03：按规范化协议+主机+端口判断是否跨源，跨源禁止复用旧密钥（防空格字符串绕过校验）
    let shouldResetAiKey = false;
    const hasNewAiKey = typeof patch.aiApiKey === 'string' && patch.aiApiKey.trim().length > 0;
    if (patch.aiBaseUrl && patch.aiBaseUrl.trim() !== cur.aiBaseUrl.trim()) {
      if (!isSameUrlOrigin(cur.aiBaseUrl, patch.aiBaseUrl) && !hasNewAiKey) {
        shouldResetAiKey = true;
      }
    }

    const sanitizedPatch = { ...patch };
    // R1-B7：参数边界夹紧与安全校验（防 32 位定时器溢出 1ms 死循环 & updateRepo 路径注入）
    if (sanitizedPatch.autoCrawlIntervalHours !== undefined) {
      const hrs = Number(sanitizedPatch.autoCrawlIntervalHours);
      sanitizedPatch.autoCrawlIntervalHours = Number.isFinite(hrs)
        ? Math.max(0, Math.min(48, Math.round(hrs)))
        : cur.autoCrawlIntervalHours;
    }
    if (sanitizedPatch.concurrency !== undefined) {
      const conc = Number(sanitizedPatch.concurrency);
      sanitizedPatch.concurrency = Number.isFinite(conc)
        ? Math.max(2, Math.min(24, Math.round(conc)))
        : cur.concurrency;
    }
    if (typeof sanitizedPatch.updateRepo === 'string') {
      const repoTrim = sanitizedPatch.updateRepo.trim();
      sanitizedPatch.updateRepo = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoTrim)
        ? repoTrim
        : cur.updateRepo;
    }
    if (typeof sanitizedPatch.customMirrorBase === 'string') {
      const mirrorTrim = sanitizedPatch.customMirrorBase.trim();
      if (!mirrorTrim) {
        sanitizedPatch.customMirrorBase = '';
      } else {
        const parsedMirror = parseSafeExternalUrl(mirrorTrim);
        sanitizedPatch.customMirrorBase =
          parsedMirror && parsedMirror.protocol === 'https:'
            ? parsedMirror.toString().replace(/\/+$/, '')
            : cur.customMirrorBase;
      }
    }
    const nextAiKey = hasNewAiKey
      ? patch.aiApiKey!.trim()
      : shouldResetAiKey
      ? ''
      : cur.aiApiKey;
    const nextGhToken =
      typeof patch.githubPublishToken === 'string' && patch.githubPublishToken.trim()
        ? patch.githubPublishToken.trim()
        : cur.githubPublishToken;

    // 明文 settings 绝不存密钥，也剔除派生 UI 只读字段
    sanitizedPatch.aiApiKey = '';
    sanitizedPatch.githubPublishToken = '';

    const {
      hasAiApiKey: _h1,
      aiApiKeyMasked: _h2,
      hasGithubPublishToken: _h3,
      githubPublishTokenMasked: _h4,
      ...cleanCur
    } = cur;
    const toStore = {
      ...cleanCur,
      ...sanitizedPatch,
      aiApiKey: '',
      githubPublishToken: '',
    };
    delete (toStore as Record<string, unknown>).hasAiApiKey;
    delete (toStore as Record<string, unknown>).aiApiKeyMasked;
    delete (toStore as Record<string, unknown>).hasGithubPublishToken;
    delete (toStore as Record<string, unknown>).githubPublishTokenMasked;

    if (!this.closed && this.db && this.acceptingWrites) {
      this.setKvRaw('settings', JSON.stringify(toStore));
      if (typeof patch.aiApiKey === 'string' && patch.aiApiKey.trim()) {
        this.setKvRaw('secret_ai_api_key_enc', this.secretCrypto.encrypt(nextAiKey));
      } else if (shouldResetAiKey) {
        this.setKvRaw('secret_ai_api_key_enc', '');
      }
      if (typeof patch.githubPublishToken === 'string' && patch.githubPublishToken.trim()) {
        this.setKvRaw('secret_github_token_enc', this.secretCrypto.encrypt(nextGhToken));
      }
      this.markMutated(opts?.priority ?? 'high', opts?.invalidateMatchCache ?? false);
    }
    return this.getSanitizedSettings();
  }

  updateSecret(kind: 'aiApiKey' | 'githubPublishToken', plainValue: string): {
    sanitized: ReturnType<RadarDatabase['getSanitizedSettings']>;
    rev: number;
  } {
    const key = kind === 'aiApiKey' ? 'secret_ai_api_key_enc' : 'secret_github_token_enc';
    const trimmed = (plainValue || '').trim();
    if (!this.closed && this.db && this.acceptingWrites) {
      this.setKvRaw(key, trimmed ? this.secretCrypto.encrypt(trimmed) : '');
    }
    const rev = this.markMutated('high', false);
    return { sanitized: this.getSanitizedSettings(), rev };
  }

  saveUiPreferences(patch: Partial<UiPreferences>): UiPreferences {
    const cur = this.getSettings().uiPreferences || {};
    const cleanPatch: Partial<UiPreferences> = { ...patch };
    if (cleanPatch.theme !== undefined && !['light', 'system', 'dark'].includes(cleanPatch.theme)) {
      delete cleanPatch.theme;
    }
    if (cleanPatch.density !== undefined && !['standard', 'compact'].includes(cleanPatch.density)) {
      delete cleanPatch.density;
    }
    const merged: UiPreferences = { ...cur, ...cleanPatch };
    this.saveSettings({ uiPreferences: merged }, { priority: 'normal', invalidateMatchCache: false });
    return merged;
  }

  getCandidateProfile(): CandidateProfile {
    if (this.closed || !this.db) return { ...this.cachedProfile };
    const raw = this.getKvRaw('candidate_profile');
    if (!raw) return { ...DEFAULT_CANDIDATE_PROFILE };
    try {
      this.cachedProfile = normalizeCandidateProfile(JSON.parse(raw));
      return { ...this.cachedProfile };
    } catch {
      return { ...DEFAULT_CANDIDATE_PROFILE };
    }
  }

  saveCandidateProfile(patch: Partial<CandidateProfile>): CandidateProfile {
    const merged = normalizeCandidateProfile({ ...this.getCandidateProfile(), ...patch });
    this.cachedProfile = { ...merged };
    if (!this.closed && this.db && this.acceptingWrites) {
      this.setKvRaw('candidate_profile', JSON.stringify(merged));
      this.markMutated('high');
    }
    return merged;
  }

  // ===================== 个人数据备份/恢复与可选 90 天瘦身（O03） =====================

  exportPersonalBackup(): Record<string, unknown> {
    const s = this.getSanitizedSettings();
    // M01 显式白名单：绝不导出任何密钥或本地工程路径
    const safeSettings = {
      favoriteCities: s.favoriteCities,
      bypassProxyForDomestic: s.bypassProxyForDomestic,
      concurrency: s.concurrency,
      autoCheckUpdateOnStart: s.autoCheckUpdateOnStart,
      autoCrawlIntervalHours: s.autoCrawlIntervalHours,
      notifyOnUrgentOrNew: s.notifyOnUrgentOrNew,
      minimizeToTrayOnClose: s.minimizeToTrayOnClose,
      launchAtStartup: s.launchAtStartup,
      enableLocalOcr: s.enableLocalOcr,
      uiPreferences: s.uiPreferences || {},
    };
    const userAnnouncementStates = this.execAll(
      `SELECT id, url, title, city, county, source_id, source_name, source_layer, organization,
              publish_date, reg_start_at, reg_end_at, reg_raw_text, status, primary_category, categories_json,
              is_bookmarked, is_applied, is_read, user_note
       FROM announcements
       WHERE is_bookmarked = 1 OR is_applied = 1 OR user_note != '' OR id IN (SELECT announcement_id FROM application_tracker)`
    );
    return {
      format: 'qilu-radar-personal-backup-v2',
      exportedAt: new Date().toISOString(),
      candidateProfile: this.getCandidateProfile(),
      trialProfiles: this.listTrialProfiles(),
      settings: safeSettings,
      trackers: this.listApplicationTrackers(),
      savedPositions: this.listSavedPositions(),
      userAnnouncementStates,
    };
  }

  importPersonalBackup(rawObj: unknown): {
    restoredTrackers: number;
    restoredPositions: number;
    restoredNotes: number;
    rev: number;
  } {
    if (!rawObj || typeof rawObj !== 'object') {
      throw new Error('备份文件格式无效');
    }
    const data = rawObj as Record<string, unknown>;
    if (data.format !== 'qilu-radar-personal-backup-v2') {
      throw new Error('不是有效的齐鲁编制雷达个人备份文件');
    }
    if (this.closed || !this.db) {
      throw new Error('数据库已关闭，无法导入备份');
    }

    // P2-04：只读恢复模式导入备份时，先保留原始损坏文件证物，在独立候选库验证完整后再原子切回可写
    const recoveringFromReadOnly = this.recoveryMode && !this.acceptingWrites;
    let prevDb: Database | null = null;
    let candidateDb: Database | null = null;
    if (recoveringFromReadOnly) {
      if (fs.existsSync(this.dbPath)) {
        const evidencePath = `${this.dbPath}.corrupt-${Date.now()}.bak`;
        fs.copyFileSync(this.dbPath, evidencePath);
      }
      prevDb = this.db;
      candidateDb = new this.SQL.Database();
      this.db = candidateDb;
    } else if (!this.acceptingWrites) {
      throw new Error('数据库当前不可写');
    }

    let restoredTrackers = 0;
    let restoredPositions = 0;
    let restoredNotes = 0;

    try {
      if (recoveringFromReadOnly) {
        this.runSchemaAndMigrations(0);
      }

      this.runInTransaction(() => {
        if (data.candidateProfile && typeof data.candidateProfile === 'object') {
          const norm = normalizeCandidateProfile(data.candidateProfile as Partial<CandidateProfile>);
          this.setKvRaw('candidate_profile', JSON.stringify(norm));
          this.cachedProfile = norm;
        }
        if (Array.isArray(data.trialProfiles)) {
          const validTrials = (data.trialProfiles as TrialProfilePreset[])
            .filter((t) => t && typeof t === 'object' && typeof t.id === 'string' && t.id)
            .slice(0, 12)
            .map((t) => ({
              ...t,
              label: typeof t.label === 'string' ? t.label : '亲友试算',
              profile: normalizeCandidateProfile(t.profile || {}),
            }));
          this.setKvRaw('trial_profiles', JSON.stringify(validTrials));
        }
        if (data.settings && typeof data.settings === 'object') {
          const s = data.settings as Partial<typeof DEFAULT_SETTINGS>;
          const cur = this.getSettings();
          const {
            hasAiApiKey: _h1,
            aiApiKeyMasked: _h2,
            hasGithubPublishToken: _h3,
            githubPublishTokenMasked: _h4,
            ...cleanCur
          } = cur;
          const merged = {
            ...cleanCur,
            favoriteCities: Array.isArray(s.favoriteCities)
              ? s.favoriteCities.filter((c): c is string => typeof c === 'string')
              : cleanCur.favoriteCities,
            bypassProxyForDomestic:
              typeof s.bypassProxyForDomestic === 'boolean'
                ? s.bypassProxyForDomestic
                : cleanCur.bypassProxyForDomestic,
            concurrency:
              typeof s.concurrency === 'number' && Number.isFinite(s.concurrency)
                ? Math.max(2, Math.min(24, Math.round(s.concurrency)))
                : cleanCur.concurrency,
            autoCheckUpdateOnStart:
              typeof s.autoCheckUpdateOnStart === 'boolean'
                ? s.autoCheckUpdateOnStart
                : cleanCur.autoCheckUpdateOnStart,
            autoCrawlIntervalHours:
              typeof s.autoCrawlIntervalHours === 'number' && Number.isFinite(s.autoCrawlIntervalHours)
                ? Math.max(0, Math.min(48, s.autoCrawlIntervalHours))
                : cleanCur.autoCrawlIntervalHours,
            notifyOnUrgentOrNew:
              typeof s.notifyOnUrgentOrNew === 'boolean' ? s.notifyOnUrgentOrNew : cleanCur.notifyOnUrgentOrNew,
            minimizeToTrayOnClose:
              typeof s.minimizeToTrayOnClose === 'boolean'
                ? s.minimizeToTrayOnClose
                : cleanCur.minimizeToTrayOnClose,
            launchAtStartup:
              typeof s.launchAtStartup === 'boolean' ? s.launchAtStartup : cleanCur.launchAtStartup,
            enableLocalOcr: typeof s.enableLocalOcr === 'boolean' ? s.enableLocalOcr : cleanCur.enableLocalOcr,
            uiPreferences:
              s.uiPreferences && typeof s.uiPreferences === 'object' ? s.uiPreferences : cleanCur.uiPreferences,
            aiApiKey: '',
            githubPublishToken: '',
          };
          this.setKvRaw('settings', JSON.stringify(merged));
        }
        const idRemap = new Map<string, string>();
        if (Array.isArray(data.userAnnouncementStates)) {
          const nowIso = new Date().toISOString();
          for (const st of data.userAnnouncementStates as Array<Record<string, unknown>>) {
            if (!st || typeof st !== 'object') continue;
            const id = typeof st.id === 'string' ? st.id.trim() : '';
            const rawUrl = typeof st.url === 'string' ? st.url.trim() : '';
            const safeParsedUrl = rawUrl ? parseSafeExternalUrl(rawUrl) : null;
            const url = safeParsedUrl ? safeParsedUrl.toString() : '';
            if (!id && !url) continue;
            const isBookmarked = st.is_bookmarked ? 1 : 0;
            const isApplied = st.is_applied ? 1 : 0;
            const isRead = st.is_read ? 1 : 0;
            const userNote = typeof st.user_note === 'string' ? st.user_note : '';

            // R1-A7：跨机导入先查 URL 匹配到的本地真实 ID，建立 idRemap 防止追踪器与星标岗位变成孤儿记录
            const existingRow = this.execAll(
              `SELECT id FROM announcements WHERE id = ? OR (? != '' AND url = ?) LIMIT 1`,
              [id, rawUrl, rawUrl]
            )[0];
            if (existingRow && typeof existingRow.id === 'string') {
              const localId = String(existingRow.id);
              if (id && localId !== id) idRemap.set(id, localId);
              this.db.run(
                `UPDATE announcements
                 SET is_bookmarked = ?, is_applied = ?, is_read = ?, user_note = ?
                 WHERE id = ?`,
                [isBookmarked, isApplied, isRead, userNote, localId]
              );
              if (this.db.getRowsModified() > 0) {
                restoredNotes += 1;
              }
            } else if (id && url) {
              // 灾备恢复或换机导入：本地尚无该公告记录时先插入轻量占位行（last_checked_at 置 1970 以便下次抓取立即回填正文）
              const title = typeof st.title === 'string' && st.title.trim() ? st.title.trim() : '已备份收藏公告（等待刷新补全）';
              const city = typeof st.city === 'string' ? st.city : '省直';
              const county = typeof st.county === 'string' ? st.county : '';
              const sourceId = typeof st.source_id === 'string' && st.source_id ? st.source_id : 'backup-restored';
              const sourceName = typeof st.source_name === 'string' && st.source_name ? st.source_name : '个人备份恢复';
              const sourceLayer = typeof st.source_layer === 'string' && st.source_layer ? st.source_layer : 'provincial';
              const organization = typeof st.organization === 'string' ? st.organization : '';
              const publishDate = typeof st.publish_date === 'string' ? st.publish_date : '';
              const regStartAt = typeof st.reg_start_at === 'string' ? st.reg_start_at : null;
              const regEndAt = typeof st.reg_end_at === 'string' ? st.reg_end_at : null;
              const regRawText = typeof st.reg_raw_text === 'string' ? st.reg_raw_text : '';
              const status = typeof st.status === 'string' && st.status ? st.status : 'needs_verify';
              const primaryCategory = typeof st.primary_category === 'string' && st.primary_category ? st.primary_category : 'other';
              const categoriesJson =
                typeof st.categories_json === 'string' && st.categories_json ? st.categories_json : JSON.stringify([primaryCategory]);
              const searchText = buildAnnouncementSearchText({ title, organization, city, county, sourceName });
              this.db.run(
                `INSERT OR IGNORE INTO announcements (
                  id, fingerprint, title, url, source_id, source_name, source_layer,
                  city, county, organization, publish_date, reg_start_at, reg_end_at,
                  reg_raw_text, is_rolling, status, categories_json, primary_category, headcount,
                  summary, is_extended, supplements_json, alt_sources_json,
                  is_bookmarked, is_read, is_applied, user_note,
                  first_seen_at, last_checked_at, ai_enhanced,
                  requirements_json, attachments_json, positions_json, enrichment_version,
                  ai_review_json, parse_state, content_hash, is_hidden, hide_reason,
                  exam_schedule_json, search_text, ocr_text, ocr_hash, ocr_status, geo_version, search_index_version
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, '', 0, '[]', '[]', ?, ?, ?, ?, ?, ?, 0, '{}', '[]', '[]', 0, '', 'pending', '', 0, '', '{}', ?, '', '', 'none', ?, ?)`,
                [
                  id, `backup::${id}`, title, url, sourceId, sourceName, sourceLayer,
                  city, county, organization, publishDate, regStartAt, regEndAt,
                  regRawText, status, categoriesJson, primaryCategory,
                  isBookmarked, isRead, isApplied, userNote,
                  nowIso, '1970-01-01T00:00:00.000Z', searchText, CURRENT_GEO_VERSION, CURRENT_SEARCH_INDEX_VERSION,
                ]
              );
              if (this.db.getRowsModified() > 0) {
                restoredNotes += 1;
              }
            }
          }
        }
        if (Array.isArray(data.trackers)) {
          for (const tr of data.trackers as ApplicationTrackerRecord[]) {
            if (!tr || typeof tr.announcementId !== 'string' || !tr.announcementId) continue;
            const mappedAnnId = idRemap.get(tr.announcementId) ?? tr.announcementId;
            this.db.run(
              `INSERT INTO application_tracker (announcement_id, stage, manual_schedule_json, updated_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(announcement_id) DO UPDATE SET
                 stage=excluded.stage, manual_schedule_json=excluded.manual_schedule_json, updated_at=excluded.updated_at`,
              [
                mappedAnnId,
                typeof tr.stage === 'string' && tr.stage ? tr.stage : 'watching',
                JSON.stringify(tr.manualSchedule && typeof tr.manualSchedule === 'object' ? tr.manualSchedule : {}),
                typeof tr.updatedAt === 'string' && tr.updatedAt ? tr.updatedAt : new Date().toISOString(),
              ]
            );
            restoredTrackers += 1;
          }
        }
        if (Array.isArray(data.savedPositions)) {
          for (const sp of data.savedPositions as SavedPositionRecord[]) {
            if (!sp || typeof sp.announcementId !== 'string' || !sp.announcementId || typeof sp.positionKey !== 'string' || !sp.positionKey) {
              continue;
            }
            const mappedAnnId = idRemap.get(sp.announcementId) ?? sp.announcementId;
            this.db.run(
              `INSERT OR REPLACE INTO saved_positions (
                id, announcement_id, position_key, position_code, unit, post_name, headcount,
                major, education, source_name, snapshot_json, note, stale_warning, saved_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                typeof sp.id === 'string' && sp.id ? sp.id : `sp_${crypto.randomBytes(6).toString('hex')}`,
                mappedAnnId,
                sp.positionKey,
                typeof sp.positionCode === 'string' ? sp.positionCode : '',
                typeof sp.unit === 'string' ? sp.unit : '',
                typeof sp.postName === 'string' ? sp.postName : '',
                typeof sp.headcount === 'number' ? sp.headcount : null,
                typeof sp.major === 'string' ? sp.major : '',
                typeof sp.education === 'string' ? sp.education : '',
                typeof sp.sourceName === 'string' ? sp.sourceName : '',
                JSON.stringify(sp.snapshot && typeof sp.snapshot === 'object' ? sp.snapshot : {}),
                typeof sp.note === 'string' ? sp.note : '',
                sp.staleWarning ? 1 : 0,
                typeof sp.savedAt === 'string' && sp.savedAt ? sp.savedAt : new Date().toISOString(),
              ]
            );
            restoredPositions += 1;
          }
        }
      });

      if (recoveringFromReadOnly) {
        const candidateBuf = Buffer.from(this.db.export());
        const verifyDb = new this.SQL.Database(candidateBuf);
        const ok = this.checkDbIntegrity(verifyDb);
        verifyDb.close();
        if (!ok) {
          throw new Error('恢复后的数据库完整性自检失败，已保持只读保护并保留原始文件');
        }
        this.writeBufferAtomicallySync(candidateBuf);
        // 顺手用已验真的健康库刷新 .bak.1，清理损坏旧滚备
        try {
          const bak1 = `${this.dbPath}.bak.1`;
          const bakTmp = `${bak1}.tmp.${process.pid}.${Date.now()}`;
          fs.writeFileSync(bakTmp, candidateBuf);
          fs.renameSync(bakTmp, bak1);
        } catch {
          // ignore backup refresh error
        }
        if (prevDb) {
          try {
            prevDb.close();
          } catch {
            // ignore
          }
        }
        this.recoveryMode = false;
        this.recoveryMessage = '';
        this.acceptingWrites = true;
        this.mutationRevision += 1;
        this.contentMatchRevision += 1;
        this.persistedRevision = this.mutationRevision;
        this.listEvalBuckets.clear();
        this.getSettings();
        this.getCandidateProfile();
        return { restoredTrackers, restoredPositions, restoredNotes, rev: this.mutationRevision };
      }
    } catch (err) {
      if (recoveringFromReadOnly && prevDb) {
        this.db = prevDb;
        try {
          candidateDb?.close();
        } catch {
          // ignore
        }
      }
      throw err;
    }

    const rev = this.markMutated('high', true);
    return { restoredTrackers, restoredPositions, restoredNotes, rev };
  }

  /**
   * 可选大库瘦身（仅当库 > 30 MB 或用户手动触发时清理超 90 天已截止且未关注/未报名的冗余大字段，O03）
   */
  pruneExpiredLargePayloads(force = false): { prunedCount: number } {
    if (this.closed || !this.db || !this.acceptingWrites) return { prunedCount: 0 };
    if (!force && fs.existsSync(this.dbPath) && fs.statSync(this.dbPath).size < 30 * 1024 * 1024) {
      return { prunedCount: 0 };
    }
    const cutoff = formatDateYmd(new Date(Date.now() - 90 * 24 * 3600 * 1000));
    const candidates = this.execAll(
      `SELECT id, title, organization, city, county, source_name, summary FROM announcements
       WHERE status = 'expired'
         AND publish_date != '' AND publish_date < ?
         AND is_bookmarked = 0 AND is_applied = 0
         AND id NOT IN (SELECT announcement_id FROM application_tracker)
         AND id NOT IN (SELECT announcement_id FROM saved_positions)
         AND (length(positions_json) > 10 OR length(ocr_text) > 10)`,
      [cutoff]
    );
    if (!candidates.length) return { prunedCount: 0 };
    this.runInTransaction(() => {
      for (const r of candidates) {
        const compactSearch = buildAnnouncementSearchText({
          title: String(r.title || ''),
          organization: String(r.organization || ''),
          city: String(r.city || ''),
          county: String(r.county || ''),
          sourceName: String(r.source_name || ''),
          summary: String(r.summary || ''),
        });
        this.db.run("UPDATE announcements SET positions_json = '[]', ocr_text = '', search_text = ? WHERE id = ?", [
          compactSearch,
          String(r.id),
        ]);
      }
    });
    if (candidates.length >= 20) {
      try {
        this.db.run('VACUUM');
      } catch {
        // ignore vacuum failure
      }
    }
    this.markMutated('normal');
    return { prunedCount: candidates.length };
  }

  // ===================== Excel 导出（修复 P0-3 15列宽错位、原生超链接与试算隔离） =====================

  exportToExcel(
    list: Announcement[],
    outFilePath: string,
    profile?: CandidateProfile,
    opts?: { trialLabel?: string }
  ): void {
    const activeProfile = profile ?? this.getCandidateProfile();
    const profileActive = hasConfiguredProfile(activeProfile);
    const isTrial = Boolean(opts?.trialLabel);

    const matchedDetailRows: Record<string, string | number>[] = [];

    const sheetData = list.map((a) => {
      // 若传入的是列表投影（positions 未加载），按需从库补全岗位行用于明细表导出
      const fullAnn = a.positions !== undefined ? a : this.getAnnouncementById(a.id) || a;
      const ev = evaluateAnnouncementFit(fullAnn, activeProfile);
      const es = ev.eligibilityStatus || 'unset';
      const statusLabel = profileActive
        ? ELIGIBILITY_META[es]?.label || ev.headline
        : '未设置个人条件';

      const reasonText =
        es === 'ineligible'
          ? ev.failReasons.join('；')
          : es === 'low_fit'
          ? [...ev.lowFitReasons, ...ev.failReasons].join('；')
          : es === 'confirmed_eligible' || es === 'likely_eligible_check'
          ? [
              ...ev.passReasons,
              ...(ev.softReminders || []).map((s) => `需自查:${s.label}`),
            ].join('；')
          : [...ev.uncertainReasons, ...ev.passReasons].join('；');

      if (profileActive) {
        const matchedPosts = ev.positionResults.filter((r) => r.fit === 'match' || r.fit === 'maybe');
        for (const pr of matchedPosts) {
          const pEs = pr.eligibilityStatus || 'needs_manual_review';
          matchedDetailRows.push({
            适配结论: ELIGIBILITY_META[pEs]?.badgeText || '待核对',
            地市: fullAnn.city,
            区县: fullAnn.county || '市直',
            所属公告: fullAnn.title,
            招聘单位: pr.position.unit || fullAnn.organization,
            岗位名称: pr.position.postName,
            招录人数: pr.position.headcount ?? '',
            学历要求: pr.position.education,
            职称或等级: pr.position.professionalTitle || '',
            专业要求: pr.position.major,
            年龄要求: pr.position.age,
            其他条件: [
              pr.position.gradStatus,
              pr.position.political,
              pr.position.workExp,
              pr.position.gender,
              pr.position.other,
            ]
              .filter(Boolean)
              .join('；'),
            判断说明: [
              ...pr.passReasons,
              ...(pr.softReminders || []).map((s) => `自查:${s.label}`),
              ...pr.uncertainReasons,
            ].join('；'),
            报名截止: fullAnn.regEndAt || (fullAnn.isRolling ? '长期/招满即止' : '待核实'),
            官方原文链接: fullAnn.url,
          });
        }
      } else if (fullAnn.positions && fullAnn.positions.length > 0) {
        // 未填个人条件时同样导出所有已拆岗位明细表（修复 P0-3）
        for (const pos of fullAnn.positions) {
          matchedDetailRows.push({
            适配结论: '全部岗位',
            地市: fullAnn.city,
            区县: fullAnn.county || '市直',
            所属公告: fullAnn.title,
            招聘单位: pos.unit || fullAnn.organization,
            岗位名称: pos.postName,
            招录人数: pos.headcount ?? '',
            学历要求: pos.education,
            职称或等级: pos.professionalTitle || '',
            专业要求: pos.major,
            年龄要求: pos.age,
            其他条件: [pos.gradStatus, pos.political, pos.workExp, pos.gender, pos.other]
              .filter(Boolean)
              .join('；'),
            判断说明: '',
            报名截止: fullAnn.regEndAt || (fullAnn.isRolling ? '长期/招满即止' : '待核实'),
            官方原文链接: fullAnn.url,
          });
        }
      }

      const postSample = (ev.topMatchedPositions || [])
        .slice(0, 3)
        .map((p) => `${p.postName}${p.major ? `(${p.major.slice(0, 16)})` : ''}`)
        .join('；');

      const stageLabel =
        !isTrial && fullAnn.trackerStage ? APPLICATION_STAGE_META[fullAnn.trackerStage]?.shortLabel : '';

      return {
        适配结论: isTrial ? `[试算:${opts?.trialLabel}] ${statusLabel}` : statusLabel,
        匹配岗位数:
          ev.totalPositionCount > 0 ? `${ev.matchedPositionCount}/${ev.totalPositionCount}` : '',
        判断说明与卡点: reasonText,
        门槛摘要: fullAnn.requirements?.cardBadges?.join(' / ') || '',
        报名状态: STATUS_META[fullAnn.status]?.label || fullAnn.status,
        地市: fullAnn.city,
        区县: fullAnn.county || '市直/通用',
        编制类别: fullAnn.categories.map((c) => CATEGORY_META[c]?.shortLabel || c).join(' / '),
        公告标题: fullAnn.title,
        招录单位: fullAnn.organization,
        招录人数: fullAnn.headcount ?? '',
        匹配岗位预览: postSample,
        报名开始: fullAnn.regStartAt || '',
        报名截止: fullAnn.regEndAt || (fullAnn.isRolling ? '长期/招满即止' : '待核实'),
        是否延期: fullAnn.isExtended ? '是' : '否',
        发文日期: fullAnn.publishDate,
        信息来源: fullAnn.sourceName,
        我的状态: isTrial
          ? ''
          : [stageLabel, fullAnn.isBookmarked ? '已收藏' : ''].filter(Boolean).join(' / '),
        个人备注: isTrial ? '' : fullAnn.userNote || '',
        官方原文链接: fullAnn.url,
      };
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(sheetData);
    ws['!cols'] = [
      { wch: 20 }, { wch: 11 }, { wch: 34 }, { wch: 24 }, { wch: 11 },
      { wch: 8 }, { wch: 10 }, { wch: 18 }, { wch: 44 }, { wch: 22 },
      { wch: 9 }, { wch: 32 }, { wch: 17 }, { wch: 17 }, { wch: 8 },
      { wch: 12 }, { wch: 22 }, { wch: 14 }, { wch: 22 }, { wch: 52 },
    ];
    if (sheetData.length > 0) {
      ws['!autofilter'] = { ref: `A1:T${sheetData.length + 1}` };
      // 为第 20 列（T 列：官方原文链接）添加原生可点击超链接
      for (let i = 0; i < sheetData.length; i += 1) {
        const cellAddr = `T${i + 2}`;
        const url = String(sheetData[i]['官方原文链接'] || '');
        if (ws[cellAddr] && /^https?:\/\//i.test(url)) {
          ws[cellAddr].l = { Target: url, Tooltip: '点击打开官方原文' };
        }
      }
    }
    XLSX.utils.book_append_sheet(wb, ws, isTrial ? '试算在报岗位汇总' : '山东在报编制岗位');

    if (matchedDetailRows.length > 0) {
      const wsDetail = XLSX.utils.json_to_sheet(matchedDetailRows);
      // 修复 P0-3：严格 15 列对应 15 个列宽（含第 9 列 职称或等级）
      wsDetail['!cols'] = [
        { wch: 16 }, // 1 适配结论
        { wch: 8 },  // 2 地市
        { wch: 10 }, // 3 区县
        { wch: 36 }, // 4 所属公告
        { wch: 22 }, // 5 招聘单位
        { wch: 22 }, // 6 岗位名称
        { wch: 9 },  // 7 招录人数
        { wch: 16 }, // 8 学历要求
        { wch: 14 }, // 9 职称或等级
        { wch: 28 }, // 10 专业要求
        { wch: 14 }, // 11 年龄要求
        { wch: 28 }, // 12 其他条件
        { wch: 32 }, // 13 判断说明
        { wch: 17 }, // 14 报名截止
        { wch: 50 }, // 15 官方原文链接
      ];
      wsDetail['!autofilter'] = { ref: `A1:O${matchedDetailRows.length + 1}` };
      for (let i = 0; i < matchedDetailRows.length; i += 1) {
        const cellAddr = `O${i + 2}`;
        const url = String(matchedDetailRows[i]['官方原文链接'] || '');
        if (wsDetail[cellAddr] && /^https?:\/\//i.test(url)) {
          wsDetail[cellAddr].l = { Target: url, Tooltip: '点击打开官方原文' };
        }
      }
      XLSX.utils.book_append_sheet(
        wb,
        wsDetail,
        profileActive ? '匹配岗位明细表' : '全部岗位明细表'
      );
    }

    XLSX.writeFile(wb, outFilePath);
  }
}
