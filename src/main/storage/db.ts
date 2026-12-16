import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import * as XLSX from 'xlsx';
import {
  AiEligibilityReview,
  Announcement,
  AnnouncementFilter,
  AnnouncementRequirements,
  AppSettings,
  AttachmentInfo,
  CandidateProfile,
  DashboardStats,
  ParseState,
  PositionRow,
  SourceConfig,
  SourceHealth,
} from '../../shared/types';
import { CATEGORY_META, STATUS_META } from '../../shared/shandong-regions';
import {
  DEFAULT_CANDIDATE_PROFILE,
  evaluateAnnouncementFit,
  hasConfiguredProfile,
  isGarbagePositionRow,
} from '../../shared/matcher';
import { classifyNoticeStage, isDirectoryIndexUrl } from '../parser/classifier';
import { classifyAttachmentDocumentKind, computeTableCoverage } from '../parser/attachments';
import { computeRegistrationStatus } from '../parser/deadline';
import { formatDateYmd } from '../parser/holidays';

export const CURRENT_PARSER_VERSION = 4;

function isValidIsoYmd(ymd: string): boolean {
  const m = (ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2020 || y > 2035 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

export const DEFAULT_SETTINGS: AppSettings = {
  favoriteCities: ['济南', '青岛'],
  bypassProxyForDomestic: true,
  concurrency: 12,
  autoCheckUpdateOnStart: true,
  autoCrawlIntervalHours: 4,
  notifyOnUrgentOrNew: true,
  maintainerMode: false,
  updateRepo: 'histurelinker/sd-bianzhi-radar',
  customMirrorBase: '',
  githubPublishToken: '',
  projectRoot: 'E:\\开发项目\\sd-bianzhi-radar',
  aiEnabled: false,
  aiBaseUrl: 'https://api.deepseek.com/v1',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  profileOnboardingDone: false,
};

export class RadarDatabase {
  private db!: SqlJsDatabase;
  private dbPath: string;
  private wasmPath: string;
  private dirty = false;
  private closed = false;
  private cachedSettings: AppSettings = { ...DEFAULT_SETTINGS };
  private cachedProfile: CandidateProfile = { ...DEFAULT_CANDIDATE_PROFILE };

  constructor(dbPath: string, wasmPath: string) {
    this.dbPath = dbPath;
    this.wasmPath = wasmPath;
  }

  async init(): Promise<void> {
    const SQL = await initSqlJs({
      locateFile: () => this.wasmPath,
    });

    if (fs.existsSync(this.dbPath)) {
      const fileBuf = fs.readFileSync(this.dbPath);
      this.db = new SQL.Database(fileBuf);
    } else {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
      this.db = new SQL.Database();
    }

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
        ai_review_json TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_ann_fp ON announcements(fingerprint);
      CREATE INDEX IF NOT EXISTS idx_ann_city ON announcements(city);
      CREATE INDEX IF NOT EXISTS idx_ann_status ON announcements(status);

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
    `);

    // 兼容旧版 v1.0.x ~ v1.2.0 radar.db：安全补齐门槛、解析状态、内容指纹与可逆软隐藏字段
    this.ensureColumn('announcements', 'requirements_json', "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn('announcements', 'attachments_json', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('announcements', 'positions_json', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('announcements', 'enrichment_version', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('announcements', 'ai_review_json', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('announcements', 'parse_state', "TEXT NOT NULL DEFAULT 'pending'");
    this.ensureColumn('announcements', 'content_hash', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('announcements', 'is_hidden', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('announcements', 'hide_reason', "TEXT NOT NULL DEFAULT ''");

    // 启动自动可逆软隐藏历史噪音、修复非法日期并清理历史误拆申请表/成绩表行
    this.cleanupLegacyNoise();
    this.recalculateAllStatuses();

    this.dirty = true;
    this.saveToDisk();
  }

  private ensureColumn(table: string, col: string, ddl: string): void {
    const info = this.execAll(`PRAGMA table_info(${table})`);
    const exists = info.some((r) => String(r.name) === col);
    if (!exists) {
      this.db.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
      this.dirty = true;
    }
  }

  /**
   * 可逆软隐藏历史误抓的非招聘噪音、考后成绩与纯取消核减公告（绝不做不可逆物理 DELETE！收藏/已报名受保护），
   * 同时修复历史非法发文日期（如 2026-12-60）并剔除明显来自申请表/成绩单的脏岗位行。
   */
  cleanupLegacyNoise(): number {
    if (this.closed || !this.db) return 0;
    const rows = this.execAll(
      'SELECT id, title, url, publish_date, first_seen_at, reg_end_at, is_bookmarked, is_applied, is_hidden, positions_json, requirements_json, attachments_json FROM announcements'
    );
    let newlyHidden = 0;
    for (const r of rows) {
      const id = String(r.id);
      const title = String(r.title || '');
      const url = String(r.url || '');
      const pubDate = String(r.publish_date || '');
      const firstSeen = String(r.first_seen_at || '');
      const regEndAt = r.reg_end_at ? String(r.reg_end_at) : null;
      const isProtected = Boolean(r.is_bookmarked) || Boolean(r.is_applied);
      const wasHidden = Boolean(r.is_hidden);

      // 1. 修复非法公历发文日期（如 2026-12-60）
      if (pubDate && !isValidIsoYmd(pubDate)) {
        const fallback = isValidIsoYmd(firstSeen.slice(0, 10)) ? firstSeen.slice(0, 10) : '';
        this.db.run('UPDATE announcements SET publish_date = ? WHERE id = ?', [fallback, id]);
        this.dirty = true;
      }

      // 2. 清理历史版本误把申请表/成绩表/核减表/重复表头/公司简介横幅拆进来的脏岗位行，并折叠历史同源整表重复追加（如 141×3=423）
      const rawPos = String(r.positions_json || '[]');
      if (rawPos && rawPos !== '[]') {
        try {
          const parsedPos = JSON.parse(rawPos) as PositionRow[];
          if (Array.isArray(parsedPos) && parsedPos.length > 0) {
            const filteredPos = parsedPos.filter((p) => {
              const src = String(p.sourceName || '');
              if (/(申请表|登记表|介绍信|简历|成绩|核减|取消)/.test(src) && !/(岗位汇总表|岗位表|职位表)/.test(src)) {
                return false;
              }
              return !isGarbagePositionRow(p);
            });

            // 折叠同源整表 2x/3x/4x 重复追加块
            const bySource = new Map<string, PositionRow[]>();
            for (const p of filteredPos) {
              const k = String(p.sourceName || '');
              const arr = bySource.get(k) || [];
              arr.push(p);
              bySource.set(k, arr);
            }
            const cleanedPos: PositionRow[] = [];
            for (const [, arr] of bySource) {
              let keepLen = arr.length;
              for (const mult of [4, 3, 2]) {
                if (arr.length >= mult * 2 && arr.length % mult === 0) {
                  const block = arr.length / mult;
                  let cyclic = true;
                  for (let i = block; i < arr.length; i++) {
                    const a = arr[i];
                    const b = arr[i % block];
                    if (
                      a.unit !== b.unit ||
                      a.postName !== b.postName ||
                      a.education !== b.education ||
                      a.major !== b.major
                    ) {
                      cyclic = false;
                      break;
                    }
                  }
                  if (cyclic) {
                    keepLen = block;
                    break;
                  }
                }
              }
              cleanedPos.push(...arr.slice(0, keepLen));
            }

            if (cleanedPos.length !== parsedPos.length) {
              const reindexed = cleanedPos.map((p, idx) => ({ ...p, rowIndex: idx + 1 }));
              this.db.run(
                "UPDATE announcements SET positions_json = ?, parse_state = 'pending' WHERE id = ?",
                [JSON.stringify(reindexed), id]
              );
              this.dirty = true;
            }
          }
        } catch {
          // ignore corrupted json
        }
      }

      // 2.5 修复历史 v2 正文解析误把“高等教育学位/教育部学历”提取为“教育学”专业，以及写着“详见招聘计划表/附件”却标 unlimitedMajor=true 的脏缓存
      const rawReq = String(r.requirements_json || '');
      if (rawReq && rawReq !== '{}') {
        try {
          const parsedReq = JSON.parse(rawReq) as AnnouncementRequirements;
          const excerptsStr = (parsedReq.rawExcerpts || []).join(' ');
          let reqChanged = false;
          if (
            Array.isArray(parsedReq.majorsMentioned) &&
            parsedReq.majorsMentioned.includes('教育学') &&
            /(高等教育(?:阶段|学历|学位)|教育部(?:学历|学位|留学)|国民教育学历)/.test(excerptsStr)
          ) {
            parsedReq.majorsMentioned = parsedReq.majorsMentioned.filter((m) => m !== '教育学');
            parsedReq.cardBadges = (parsedReq.cardBadges || []).filter((b) => b !== '专业:教育学');
            reqChanged = true;
          }
          if (
            parsedReq.unlimitedMajor &&
            /(详见招聘计划表|详见岗位表|详见.{0,8}汇总表|详见附件|见附件)/.test(excerptsStr)
          ) {
            parsedReq.unlimitedMajor = false;
            parsedReq.cardBadges = (parsedReq.cardBadges || []).filter((b) => b !== '不限专业');
            reqChanged = true;
          }
          if (reqChanged) {
            this.db.run('UPDATE announcements SET requirements_json = ? WHERE id = ?', [
              JSON.stringify(parsedReq),
              id,
            ]);
            this.dirty = true;
          }
        } catch {
          // ignore
        }
      }

      // 2.6 清理历史把“同意应聘介绍信 / 联系方式 / 应聘人员简历 / 报名信息汇总表”误标为待拆岗位表的脏附件缓存
      const rawAtts = String(r.attachments_json || '[]');
      if (rawAtts && rawAtts !== '[]') {
        try {
          const parsedAtts = JSON.parse(rawAtts) as AttachmentInfo[];
          if (Array.isArray(parsedAtts) && parsedAtts.length > 0) {
            let attChanged = false;
            const nextAtts = parsedAtts.map((a) => {
              const nextKind = classifyAttachmentDocumentKind(a.title || '', a.ext || 'other');
              if (
                a.isPositionTable &&
                (nextKind === 'application_form' || nextKind === 'exam_result' || nextKind === 'adjustment')
              ) {
                attChanged = true;
                return {
                  ...a,
                  documentKind: nextKind,
                  isPositionTable: false,
                  parseStatus: 'skipped' as const,
                  parsedRowCount: 0,
                  errorHint: undefined,
                };
              }
              return a;
            });
            if (attChanged) {
              const curPos = JSON.parse(String(r.positions_json || '[]')) as PositionRow[];
              let nextReqJson: string | null = null;
              if (rawReq && rawReq !== '{}') {
                try {
                  const pr = JSON.parse(rawReq) as AnnouncementRequirements;
                  pr.tableCoverage = computeTableCoverage(nextAtts, curPos, Boolean(pr.hasTableInBody));
                  nextReqJson = JSON.stringify(pr);
                } catch {
                  // ignore
                }
              }
              if (nextReqJson) {
                this.db.run(
                  'UPDATE announcements SET attachments_json = ?, requirements_json = ? WHERE id = ?',
                  [JSON.stringify(nextAtts), nextReqJson, id]
                );
              } else {
                this.db.run('UPDATE announcements SET attachments_json = ? WHERE id = ?', [
                  JSON.stringify(nextAtts),
                  id,
                ]);
              }
              this.dirty = true;
            }
          }
        } catch {
          // ignore
        }
      }

      if (isProtected) continue;

      const stage = classifyNoticeStage(title);
      let hideReason = '';
      if (isDirectoryIndexUrl(url)) {
        hideReason = '栏目目录索引页';
      } else if (stage === 'irrelevant') {
        hideReason = '非招聘公告（新闻/采购/活动/导航）';
      } else if (stage === 'post_exam_noise') {
        hideReason = '考后流程公告（成绩/面试/拟聘公示）';
      } else if (stage === 'cancel_adjust' && !regEndAt) {
        hideReason = '岗位核减/取消变更通知';
      }

      if (hideReason) {
        if (!wasHidden) {
          this.db.run('UPDATE announcements SET is_hidden = 1, hide_reason = ? WHERE id = ?', [
            hideReason,
            id,
          ]);
          newlyHidden += 1;
          this.dirty = true;
        }
      } else if (wasHidden) {
        // 规则修正后原本被误隐藏的有效公告自动恢复可见
        this.db.run("UPDATE announcements SET is_hidden = 0, hide_reason = '' WHERE id = ?", [id]);
        this.dirty = true;
      }
    }
    return newlyHidden;
  }

  saveToDisk(): void {
    if (this.closed || !this.dirty || !this.db) return;
    try {
      const data = this.db.export();
      const tmp = `${this.dbPath}.tmp`;
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
      fs.writeFileSync(tmp, Buffer.from(data));
      fs.renameSync(tmp, this.dbPath);
      this.dirty = false;
    } catch {
      // ignore write error during abrupt shutdown
    }
  }

  close(): void {
    if (this.closed) return;
    this.saveToDisk();
    this.closed = true;
    try {
      if (this.db) this.db.close();
    } catch {
      // ignore double close
    }
  }

  private rowToAnnouncement(row: Record<string, unknown>): Announcement {
    let requirements: AnnouncementRequirements | undefined;
    try {
      const rawReq = String(row.requirements_json || '').trim();
      if (rawReq && rawReq !== '{}') {
        requirements = JSON.parse(rawReq) as AnnouncementRequirements;
      }
    } catch {
      requirements = undefined;
    }

    let attachments: AttachmentInfo[] = [];
    try {
      attachments = JSON.parse(String(row.attachments_json || '[]')) as AttachmentInfo[];
    } catch {
      attachments = [];
    }

    let positions: PositionRow[] = [];
    try {
      positions = JSON.parse(String(row.positions_json || '[]')) as PositionRow[];
    } catch {
      positions = [];
    }

    let aiReview: AiEligibilityReview | null = null;
    try {
      const rawRev = String(row.ai_review_json || '').trim();
      if (rawRev) aiReview = JSON.parse(rawRev) as AiEligibilityReview;
    } catch {
      aiReview = null;
    }

    return {
      id: String(row.id),
      fingerprint: String(row.fingerprint),
      title: String(row.title),
      url: String(row.url),
      sourceId: String(row.source_id),
      sourceName: String(row.source_name),
      sourceLayer: String(row.source_layer) as Announcement['sourceLayer'],
      city: String(row.city),
      county: String(row.county || ''),
      organization: String(row.organization || ''),
      publishDate: String(row.publish_date || ''),
      regStartAt: row.reg_start_at ? String(row.reg_start_at) : null,
      regEndAt: row.reg_end_at ? String(row.reg_end_at) : null,
      regRawText: String(row.reg_raw_text || ''),
      status: String(row.status) as Announcement['status'],
      categories: JSON.parse(String(row.categories_json || '[]')),
      primaryCategory: String(row.primary_category) as Announcement['primaryCategory'],
      headcount: row.headcount !== null && row.headcount !== undefined ? Number(row.headcount) : null,
      summary: String(row.summary || ''),
      isExtended: Boolean(row.is_extended),
      supplements: JSON.parse(String(row.supplements_json || '[]')),
      altSources: JSON.parse(String(row.alt_sources_json || '[]')),
      requirements,
      attachments,
      positions,
      enrichmentVersion: Number(row.enrichment_version || 0),
      parseState: (String(row.parse_state || 'pending') as ParseState),
      contentHash: String(row.content_hash || ''),
      isHidden: Boolean(row.is_hidden),
      hideReason: String(row.hide_reason || ''),
      aiReview,
      isBookmarked: Boolean(row.is_bookmarked),
      isRead: Boolean(row.is_read),
      isApplied: Boolean(row.is_applied),
      userNote: String(row.user_note || ''),
      firstSeenAt: String(row.first_seen_at),
      lastCheckedAt: String(row.last_checked_at),
      aiEnhanced: Boolean(row.ai_enhanced),
    };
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

  upsertAnnouncement(a: Announcement): void {
    if (this.closed || !this.db) return;
    this.db.run(
      `INSERT INTO announcements (
        id, fingerprint, title, url, source_id, source_name, source_layer,
        city, county, organization, publish_date, reg_start_at, reg_end_at,
        reg_raw_text, status, categories_json, primary_category, headcount,
        summary, is_extended, supplements_json, alt_sources_json,
        is_bookmarked, is_read, is_applied, user_note,
        first_seen_at, last_checked_at, ai_enhanced,
        requirements_json, attachments_json, positions_json, enrichment_version, ai_review_json,
        parse_state, content_hash, is_hidden, hide_reason
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?
      )
      ON CONFLICT(id) DO UPDATE SET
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
          WHEN (excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash) OR excluded.requirements_json != '{}'
          THEN excluded.requirements_json
          ELSE announcements.requirements_json
        END,
        attachments_json=CASE
          WHEN (excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash)
            OR excluded.enrichment_version >= announcements.enrichment_version
            OR excluded.attachments_json != '[]'
          THEN excluded.attachments_json
          ELSE announcements.attachments_json
        END,
        positions_json=CASE
          WHEN (excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash)
            OR excluded.enrichment_version > announcements.enrichment_version
            OR excluded.positions_json != '[]'
          THEN excluded.positions_json
          ELSE announcements.positions_json
        END,
        enrichment_version=CASE
          WHEN (excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash)
          THEN excluded.enrichment_version
          ELSE MAX(announcements.enrichment_version, excluded.enrichment_version)
        END,
        parse_state=CASE
          WHEN (excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash)
          THEN excluded.parse_state
          WHEN excluded.enrichment_version >= announcements.enrichment_version
          THEN excluded.parse_state
          ELSE announcements.parse_state
        END,
        content_hash=CASE WHEN excluded.content_hash != '' THEN excluded.content_hash ELSE announcements.content_hash END,
        is_hidden=excluded.is_hidden,
        hide_reason=excluded.hide_reason,
        ai_review_json=CASE
          WHEN (excluded.content_hash != '' AND excluded.content_hash != announcements.content_hash) THEN ''
          WHEN excluded.ai_review_json != '' THEN excluded.ai_review_json
          ELSE announcements.ai_review_json
        END`,
      [
        a.id, a.fingerprint, a.title, a.url, a.sourceId, a.sourceName, a.sourceLayer,
        a.city, a.county, a.organization, a.publishDate, a.regStartAt, a.regEndAt,
        a.regRawText, a.status, JSON.stringify(a.categories), a.primaryCategory, a.headcount,
        a.summary, a.isExtended ? 1 : 0, JSON.stringify(a.supplements || []), JSON.stringify(a.altSources || []),
        a.isBookmarked ? 1 : 0, a.isRead ? 1 : 0, a.isApplied ? 1 : 0, a.userNote || '',
        a.firstSeenAt, a.lastCheckedAt, a.aiEnhanced ? 1 : 0,
        a.requirements ? JSON.stringify(a.requirements) : '{}',
        JSON.stringify(a.attachments || []),
        JSON.stringify(a.positions || []),
        a.enrichmentVersion ?? 0,
        a.aiReview ? JSON.stringify(a.aiReview) : '',
        a.parseState || 'pending',
        a.contentHash || '',
        a.isHidden ? 1 : 0,
        a.hideReason || '',
      ]
    );
    this.dirty = true;
  }

  getAnnouncementById(id: string): Announcement | null {
    const rows = this.execAll('SELECT * FROM announcements WHERE id = ? LIMIT 1', [id]);
    return rows.length ? this.rowToAnnouncement(rows[0]) : null;
  }

  getAnnouncementByUrl(url: string): Announcement | null {
    const rows = this.execAll('SELECT * FROM announcements WHERE url = ? LIMIT 1', [url]);
    return rows.length ? this.rowToAnnouncement(rows[0]) : null;
  }

  getAnnouncementByFingerprint(fp: string): Announcement | null {
    const rows = this.execAll('SELECT * FROM announcements WHERE fingerprint = ? LIMIT 1', [fp]);
    return rows.length ? this.rowToAnnouncement(rows[0]) : null;
  }

  updateEnrichment(
    id: string,
    patch: {
      requirements?: AnnouncementRequirements;
      attachments?: AttachmentInfo[];
      positions?: PositionRow[];
      enrichmentVersion?: number;
      parseState?: ParseState;
      contentHash?: string;
      clearAiReview?: boolean;
    }
  ): void {
    if (this.closed || !this.db) return;
    const fields: string[] = [];
    const params: (string | number | null)[] = [];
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
      fields.push('positions_json = ?');
      params.push(JSON.stringify(patch.positions));
    }
    if (patch.clearAiReview) {
      fields.push("ai_review_json = ''");
    }
    if (fields.length === 0) return;
    params.push(id);
    this.db.run(`UPDATE announcements SET ${fields.join(', ')} WHERE id = ?`, params);
    this.dirty = true;
  }

  saveAiReview(id: string, review: AiEligibilityReview): void {
    if (this.closed || !this.db) return;
    this.db.run('UPDATE announcements SET ai_review_json = ? WHERE id = ?', [
      JSON.stringify(review),
      id,
    ]);
    this.dirty = true;
    this.saveToDisk();
  }

  /**
   * 找出仍处于报名期、未软隐藏、但尚未升级到最新解析版本或处于待补全/部分完成状态的公告
   */
  getAnnouncementsNeedingEnrichment(limit = 120): Announcement[] {
    const rows = this.execAll(
      `SELECT * FROM announcements
       WHERE is_hidden = 0
         AND status IN ('urgent','open','upcoming','rolling','needs_verify')
         AND (enrichment_version < ? OR parse_state IN ('pending', 'partial'))
       ORDER BY CASE status
         WHEN 'urgent' THEN 0
         WHEN 'open' THEN 1
         WHEN 'upcoming' THEN 2
         WHEN 'rolling' THEN 3
         ELSE 4
       END, publish_date DESC
       LIMIT ?`,
      [CURRENT_PARSER_VERSION, limit]
    );
    return rows.map((r) => this.rowToAnnouncement(r));
  }

  updateUserState(
    id: string,
    patch: { isBookmarked?: boolean; isRead?: boolean; isApplied?: boolean; userNote?: string }
  ): void {
    if (this.closed || !this.db) return;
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
    if (!fields.length) return;
    params.push(id);
    this.db.run(`UPDATE announcements SET ${fields.join(', ')} WHERE id = ?`, params);
    this.dirty = true;
    this.saveToDisk();
  }

  recalculateAllStatuses(now: Date = new Date()): void {
    if (this.closed || !this.db) return;
    const rows = this.execAll(
      'SELECT id, reg_start_at, reg_end_at, status, publish_date, reg_raw_text FROM announcements'
    );
    const ninetyDaysMs = 90 * 24 * 3600 * 1000;
    for (const r of rows) {
      const oldStatus = String(r.status);
      const regStartAt = r.reg_start_at ? String(r.reg_start_at) : null;
      const regEndAt = r.reg_end_at ? String(r.reg_end_at) : null;
      const publishDate = String(r.publish_date || '');
      const rawText = String(r.reg_raw_text || '');
      const isRolling = oldStatus === 'rolling';

      let next = computeRegistrationStatus(regStartAt, regEndAt, isRolling, now);

      // 修复旧帖复活漏洞：没有明确截止日期且非长期有效时，若原本已判过期或发文距今已超 90 天，必须保持 expired！
      if (!regEndAt && !isRolling && next === 'needs_verify') {
        const pubMs = publishDate ? new Date(`${publishDate}T00:00:00`).getTime() : NaN;
        const over90Days = !Number.isNaN(pubMs) && now.getTime() - pubMs > ninetyDaysMs;
        if (oldStatus === 'expired' || over90Days || rawText.includes('已超90天')) {
          next = 'expired';
        }
      }

      if (next !== oldStatus) {
        this.db.run('UPDATE announcements SET status = ? WHERE id = ?', [next, String(r.id)]);
        this.dirty = true;
      }
    }
  }

  queryAnnouncements(filter: AnnouncementFilter = {}): Announcement[] {
    const where: string[] = [];
    const params: (string | number | null)[] = [];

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
    if (filter.onlyUnread) {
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
        where.push('(is_bookmarked = 1 OR is_applied = 1)');
        break;
      case 'expired':
        where.push("status = 'expired'");
        break;
      case 'all':
        break;
    }

    if (filter.search?.trim()) {
      const kw = `%${filter.search.trim()}%`;
      where.push(
        '(title LIKE ? OR organization LIKE ? OR summary LIKE ? OR city LIKE ? OR county LIKE ? OR positions_json LIKE ? OR requirements_json LIKE ?)'
      );
      params.push(kw, kw, kw, kw, kw, kw, kw);
    }

    const sql = `SELECT * FROM announcements ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    let list = this.execAll(sql, params).map((r) => this.rowToAnnouncement(r));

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

    const sortBy = filter.sortBy || 'urgency';
    list.sort((a, b) => {
      if (sortBy === 'newest') {
        return (b.publishDate || b.firstSeenAt).localeCompare(a.publishDate || a.firstSeenAt);
      }
      if (sortBy === 'headcount') {
        return (b.headcount || 0) - (a.headcount || 0);
      }
      // urgency: 按紧迫度 -> 截止越早越靠前 -> 最新发文
      const oa = statusOrder[a.status] ?? 9;
      const ob = statusOrder[b.status] ?? 9;
      if (oa !== ob) return oa - ob;
      if (a.regEndAt && b.regEndAt) return a.regEndAt.localeCompare(b.regEndAt);
      return (b.publishDate || '').localeCompare(a.publishDate || '');
    });

    return list;
  }

  getStats(sources: SourceConfig[]): DashboardStats {
    const rows = this.execAll(
      'SELECT status, first_seen_at, is_bookmarked, is_applied, is_hidden FROM announcements'
    );
    const todayPrefix = formatDateYmd(new Date());
    let urgentCount = 0;
    let openCount = 0;
    let upcomingCount = 0;
    let rollingCount = 0;
    let needsVerifyCount = 0;
    let expiredCount = 0;
    let todayNewCount = 0;
    let bookmarkedCount = 0;
    let appliedCount = 0;

    for (const r of rows) {
      const hidden = Boolean(r.is_hidden);
      if (r.is_bookmarked) bookmarkedCount++;
      if (r.is_applied) appliedCount++;
      if (hidden) continue;

      const st = String(r.status);
      if (st === 'urgent') urgentCount++;
      else if (st === 'open') openCount++;
      else if (st === 'upcoming') upcomingCount++;
      else if (st === 'rolling') rollingCount++;
      else if (st === 'needs_verify') needsVerifyCount++;
      else if (st === 'expired') expiredCount++;

      if (String(r.first_seen_at || '').startsWith(todayPrefix) && st !== 'expired') {
        todayNewCount++;
      }
    }

    const healthRows = this.getAllSourceHealth();
    const healthySources = healthRows.filter((h) => h.status === 'ok' || h.status === 'warn').length;

    return {
      totalActive: urgentCount + openCount + upcomingCount + rollingCount + needsVerifyCount,
      urgentCount,
      openCount,
      upcomingCount,
      rollingCount,
      needsVerifyCount,
      todayNewCount,
      bookmarkedCount,
      appliedCount,
      expiredCount,
      totalSources: sources.length,
      enabledSources: sources.filter((s) => s.enabled).length,
      healthySources,
    };
  }

  upsertSourceHealth(h: SourceHealth): void {
    if (this.closed || !this.db) return;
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
    this.dirty = true;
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

  getSettings(): AppSettings {
    if (this.closed || !this.db) return { ...this.cachedSettings };
    const rows = this.execAll("SELECT value FROM kv_store WHERE key = 'settings' LIMIT 1");
    if (!rows.length) return { ...DEFAULT_SETTINGS };
    try {
      this.cachedSettings = { ...DEFAULT_SETTINGS, ...JSON.parse(String(rows[0].value)) };
      return { ...this.cachedSettings };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    const merged = { ...this.getSettings(), ...patch };
    this.cachedSettings = { ...merged };
    if (this.closed || !this.db) return merged;
    this.db.run(
      "INSERT INTO kv_store (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [JSON.stringify(merged)]
    );
    this.dirty = true;
    this.saveToDisk();
    return merged;
  }

  getCandidateProfile(): CandidateProfile {
    if (this.closed || !this.db) return { ...this.cachedProfile };
    const rows = this.execAll("SELECT value FROM kv_store WHERE key = 'candidate_profile' LIMIT 1");
    if (!rows.length) return { ...DEFAULT_CANDIDATE_PROFILE };
    try {
      this.cachedProfile = { ...DEFAULT_CANDIDATE_PROFILE, ...JSON.parse(String(rows[0].value)) };
      return { ...this.cachedProfile };
    } catch {
      return { ...DEFAULT_CANDIDATE_PROFILE };
    }
  }

  saveCandidateProfile(patch: Partial<CandidateProfile>): CandidateProfile {
    const merged = { ...this.getCandidateProfile(), ...patch };
    this.cachedProfile = { ...merged };
    if (this.closed || !this.db) return merged;
    this.db.run(
      "INSERT INTO kv_store (key, value) VALUES ('candidate_profile', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [JSON.stringify(merged)]
    );
    this.dirty = true;
    this.saveToDisk();
    return merged;
  }

  exportToExcel(list: Announcement[], outFilePath: string, profile?: CandidateProfile): void {
    const activeProfile = profile ?? this.getCandidateProfile();
    const profileActive = hasConfiguredProfile(activeProfile);
    const tierLabelMap: Record<string, string> = {
      precise: '🟢 精准对口',
      qualified: '🔵 符合条件',
      pending: '🟡 信息待核',
      low_fit: '⚪ 层级/经验低相关',
      mismatch: '🔴 明确不符合',
      unset: '未开启条件比对',
    };

    const matchedDetailRows: Record<string, string | number>[] = [];

    const sheetData = list.map((a) => {
      const ev = evaluateAnnouncementFit(a, activeProfile);
      const reasonText =
        ev.displayTier === 'mismatch'
          ? ev.failReasons.join('；')
          : ev.displayTier === 'low_fit'
          ? [...ev.lowFitReasons, ...ev.failReasons].join('；')
          : ev.displayTier === 'precise' || ev.displayTier === 'qualified'
          ? ev.passReasons.join('；')
          : [...ev.uncertainReasons, ...ev.passReasons].join('；');

      const matchedPosts = ev.positionResults.filter((r) => r.fit === 'match' || r.fit === 'maybe');
      const postSample = matchedPosts
        .slice(0, 3)
        .map((r) => `${r.position.postName}${r.position.major ? `(${r.position.major.slice(0, 18)})` : ''}`)
        .join('；');

      for (const pr of matchedPosts) {
        matchedDetailRows.push({
          适配结论:
            pr.displayTier === 'precise'
              ? '🟢 精准对口'
              : pr.displayTier === 'qualified'
              ? '🔵 符合条件'
              : '🟡 待核对',
          地市: a.city,
          区县: a.county || '市直',
          所属公告: a.title,
          招聘单位: pr.position.unit || a.organization,
          岗位名称: pr.position.postName,
          招录人数: pr.position.headcount ?? '',
          学历要求: pr.position.education,
          职称或等级: pr.position.professionalTitle || '',
          专业要求: pr.position.major,
          年龄要求: pr.position.age,
          其他条件: [pr.position.gradStatus, pr.position.political, pr.position.workExp, pr.position.other]
            .filter(Boolean)
            .join('；'),
          判断说明: [...pr.passReasons, ...pr.uncertainReasons].join('；'),
          报名截止: a.regEndAt || (a.status === 'rolling' ? '长期/招满即止' : '待核实'),
          官方原文链接: a.url,
        });
      }

      return {
        适配结论: profileActive ? tierLabelMap[ev.displayTier] || ev.fitLevel : '未设置个人条件',
        匹配岗位数:
          ev.totalPositionCount > 0
            ? `${ev.matchedPositionCount}/${ev.totalPositionCount}`
            : '',
        判断说明与卡点: reasonText,
        门槛摘要: a.requirements?.cardBadges?.join(' / ') || '',
        报名状态: STATUS_META[a.status]?.label || a.status,
        地市: a.city,
        区县: a.county || '市直/通用',
        编制类别: a.categories.map((c) => CATEGORY_META[c]?.shortLabel || c).join(' / '),
        公告标题: a.title,
        招录单位: a.organization,
        招录人数: a.headcount ?? '',
        匹配岗位预览: postSample,
        报名开始: a.regStartAt || '',
        报名截止: a.regEndAt || (a.status === 'rolling' ? '长期/招满即止' : '待核实'),
        是否延期: a.isExtended ? '是' : '否',
        发文日期: a.publishDate,
        信息来源: a.sourceName,
        我的状态: `${a.isApplied ? '已报名 ' : ''}${a.isBookmarked ? '已收藏' : ''}`.trim(),
        个人备注: a.userNote || '',
        官方原文链接: a.url,
      };
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(sheetData);
    ws['!cols'] = [
      { wch: 14 }, { wch: 10 }, { wch: 30 }, { wch: 24 }, { wch: 11 },
      { wch: 8 }, { wch: 10 }, { wch: 18 }, { wch: 44 }, { wch: 22 },
      { wch: 9 }, { wch: 30 }, { wch: 17 }, { wch: 17 }, { wch: 8 },
      { wch: 12 }, { wch: 22 }, { wch: 12 }, { wch: 22 }, { wch: 50 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, '山东在报编制岗位');

    if (matchedDetailRows.length > 0) {
      const wsDetail = XLSX.utils.json_to_sheet(matchedDetailRows);
      wsDetail['!cols'] = [
        { wch: 12 }, { wch: 8 }, { wch: 10 }, { wch: 36 }, { wch: 22 },
        { wch: 22 }, { wch: 8 }, { wch: 18 }, { wch: 28 }, { wch: 14 },
        { wch: 28 }, { wch: 30 }, { wch: 17 }, { wch: 48 },
      ];
      XLSX.utils.book_append_sheet(wb, wsDetail, '匹配岗位明细表');
    }

    XLSX.writeFile(wb, outFilePath);
  }
}
