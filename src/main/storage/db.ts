import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import * as XLSX from 'xlsx';
import {
  Announcement,
  AnnouncementFilter,
  AppSettings,
  DashboardStats,
  SourceConfig,
  SourceHealth,
} from '../../shared/types';
import { CATEGORY_META, STATUS_META } from '../../shared/shandong-regions';
import { computeRegistrationStatus } from '../parser/deadline';
import { formatDateYmd } from '../parser/holidays';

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
};

export class RadarDatabase {
  private db!: SqlJsDatabase;
  private dbPath: string;
  private wasmPath: string;
  private dirty = false;
  private closed = false;
  private cachedSettings: AppSettings = { ...DEFAULT_SETTINGS };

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
        ai_enhanced INTEGER NOT NULL DEFAULT 0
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

    this.dirty = true;
    this.saveToDisk();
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
        first_seen_at, last_checked_at, ai_enhanced
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?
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
        ai_enhanced=excluded.ai_enhanced`,
      [
        a.id, a.fingerprint, a.title, a.url, a.sourceId, a.sourceName, a.sourceLayer,
        a.city, a.county, a.organization, a.publishDate, a.regStartAt, a.regEndAt,
        a.regRawText, a.status, JSON.stringify(a.categories), a.primaryCategory, a.headcount,
        a.summary, a.isExtended ? 1 : 0, JSON.stringify(a.supplements || []), JSON.stringify(a.altSources || []),
        a.isBookmarked ? 1 : 0, a.isRead ? 1 : 0, a.isApplied ? 1 : 0, a.userNote || '',
        a.firstSeenAt, a.lastCheckedAt, a.aiEnhanced ? 1 : 0,
      ]
    );
    this.dirty = true;
  }

  getAnnouncementByUrl(url: string): Announcement | null {
    const rows = this.execAll('SELECT * FROM announcements WHERE url = ? LIMIT 1', [url]);
    return rows.length ? this.rowToAnnouncement(rows[0]) : null;
  }

  getAnnouncementByFingerprint(fp: string): Announcement | null {
    const rows = this.execAll('SELECT * FROM announcements WHERE fingerprint = ? LIMIT 1', [fp]);
    return rows.length ? this.rowToAnnouncement(rows[0]) : null;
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
    const rows = this.execAll('SELECT id, reg_start_at, reg_end_at, status FROM announcements');
    for (const r of rows) {
      const oldStatus = String(r.status);
      const isRolling = oldStatus === 'rolling';
      const next = computeRegistrationStatus(
        r.reg_start_at ? String(r.reg_start_at) : null,
        r.reg_end_at ? String(r.reg_end_at) : null,
        isRolling,
        now
      );
      if (next !== oldStatus) {
        this.db.run('UPDATE announcements SET status = ? WHERE id = ?', [next, String(r.id)]);
        this.dirty = true;
      }
    }
  }

  queryAnnouncements(filter: AnnouncementFilter = {}): Announcement[] {
    const where: string[] = [];
    const params: (string | number | null)[] = [];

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
      where.push('(title LIKE ? OR organization LIKE ? OR summary LIKE ? OR city LIKE ? OR county LIKE ?)');
      params.push(kw, kw, kw, kw, kw);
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
    const rows = this.execAll('SELECT status, first_seen_at, is_bookmarked, is_applied FROM announcements');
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
      if (r.is_bookmarked) bookmarkedCount++;
      if (r.is_applied) appliedCount++;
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

  exportToExcel(list: Announcement[], outFilePath: string): void {
    const sheetData = list.map((a) => ({
      报名状态: STATUS_META[a.status]?.label || a.status,
      地市: a.city,
      区县: a.county || '市直/通用',
      编制类别: a.categories.map((c) => CATEGORY_META[c]?.shortLabel || c).join(' / '),
      公告标题: a.title,
      招录单位: a.organization,
      招录人数: a.headcount ?? '',
      报名开始: a.regStartAt || '',
      报名截止: a.regEndAt || (a.status === 'rolling' ? '长期/招满即止' : '待核实'),
      是否延期: a.isExtended ? '是' : '否',
      发文日期: a.publishDate,
      信息来源: a.sourceName,
      我的状态: `${a.isApplied ? '已报名 ' : ''}${a.isBookmarked ? '已收藏' : ''}`.trim(),
      个人备注: a.userNote || '',
      官方原文链接: a.url,
    }));

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(sheetData);
    ws['!cols'] = [
      { wch: 12 }, { wch: 8 }, { wch: 10 }, { wch: 18 }, { wch: 46 },
      { wch: 24 }, { wch: 9 }, { wch: 18 }, { wch: 18 }, { wch: 8 },
      { wch: 12 }, { wch: 24 }, { wch: 12 }, { wch: 22 }, { wch: 52 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, '山东在报编制岗位');
    XLSX.writeFile(wb, outFilePath);
  }
}
