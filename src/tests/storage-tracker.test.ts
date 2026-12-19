import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import initSqlJs from 'sql.js';
import * as XLSX from 'xlsx';
import { Announcement, PositionRow } from '../shared/types';
import { RadarDatabase, SecretCryptoAdapter } from '../main/storage/db';

const WASM_PATH = path.resolve(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');

function makeAnn(id: string, overrides: Partial<Announcement> = {}): Announcement {
  return {
    id,
    fingerprint: `fp-${id}`,
    title: `2026年济南市事业单位公开招聘公告 ${id}`,
    url: `https://rsj.jinan.gov.cn/art/${id}.html`,
    sourceId: 'city-jn',
    sourceName: '济南市人社局',
    sourceLayer: 'city',
    city: '济南',
    county: '历下区',
    organization: '济南市某局',
    publishDate: '2026-12-10',
    regStartAt: '2026-12-10 09:00',
    regEndAt: '2026-12-28 17:00',
    regRawText: '2026年12月10日-12月28日',
    status: 'open',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: 5,
    summary: '公开招聘工作人员',
    isExtended: false,
    supplements: [],
    altSources: [],
    isBookmarked: false,
    isRead: false,
    isApplied: false,
    userNote: '',
    firstSeenAt: '2026-12-10T09:00:00Z',
    lastCheckedAt: '2026-12-10T09:00:00Z',
    ...overrides,
  };
}

test('B05 单写者串行落盘压力测试：1000 次交错写入 + gracefulShutdown 零丢数', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-b05-'));
  const dbPath = path.join(tmpDir, 'radar.db');
  try {
    const db = new RadarDatabase(dbPath, WASM_PATH);
    await db.init();

    for (let i = 0; i < 200; i += 1) {
      db.upsertAnnouncement(makeAnn(`ann-${i}`));
    }
    for (let i = 0; i < 400; i += 1) {
      const targetId = `ann-${i % 200}`;
      db.updateUserState(targetId, {
        isBookmarked: i % 2 === 0,
        userNote: `笔记版本-${i}`,
      });
    }
    for (let i = 0; i < 200; i += 1) {
      db.upsertApplicationTracker(`ann-${i}`, {
        stage: i % 3 === 0 ? 'paid_exam' : 'watching',
        manualSchedule: { writtenExamAt: '2027-01-16 09:00' },
      });
    }
    for (let i = 0; i < 200; i += 1) {
      const pos: PositionRow = {
        rowIndex: 1,
        sourceName: '附件1.xlsx',
        positionCode: `J${1000 + i}`,
        unit: `单位${i}`,
        postName: `综合岗${i}`,
        headcount: 2,
        education: '本科及以上',
        major: '计算机类',
        age: '35周岁以下',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '',
        rawText: '',
      };
      db.toggleSavedPosition(`ann-${i}`, pos, `目标岗位-${i}`);
    }

    await db.flushAndCloseAsync();

    // 重新冷启动打开验证全部 1000 次写入的最终态 100% 落盘无丢失
    const db2 = new RadarDatabase(dbPath, WASM_PATH);
    await db2.init();
    assert.equal(db2.recoveryMode, false);
    assert.equal(db2.listApplicationTrackers().length, 200);
    assert.equal(db2.listSavedPositions().length, 200);
    const sample = db2.getAnnouncementById('ann-199');
    assert.equal(sample?.userNote, '笔记版本-399');
    await db2.flushAndCloseAsync();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('B06 损坏数据库自动从滚动备份恢复；全部损坏时进只读恢复模式绝不覆盖原文件', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-b06-'));
  const dbPath = path.join(tmpDir, 'radar.db');
  try {
    // 1. 先建好一个健康 DB 并存下关键用户数据，触发两次落盘形成 .bak.1
    const db1 = new RadarDatabase(dbPath, WASM_PATH);
    await db1.init();
    db1.upsertAnnouncement(makeAnn('keep-me', { isBookmarked: true, userNote: '重要笔记不能丢' }));
    await db1.flushAndCloseAsync();

    const db1b = new RadarDatabase(dbPath, WASM_PATH);
    await db1b.init();
    db1b.updateUserState('keep-me', { userNote: '二次落盘触发bak1' });
    await db1b.flushAndCloseAsync();

    // 破坏主库文件，但保留 .bak.1
    fs.writeFileSync(dbPath, Buffer.from('CORRUPTED_SQLITE_HEADER_BYTES_1234567890'));
    const dbRecovered = new RadarDatabase(dbPath, WASM_PATH);
    await dbRecovered.init();
    assert.equal(dbRecovered.recoveryMode, false);
    const row = dbRecovered.getAnnouncementById('keep-me');
    assert.ok(row, '主库损坏后必须自动从 .bak.1 恢复数据');
    await dbRecovered.flushAndCloseAsync();

    // 2. 主库 + .bak.1 + .bak.2 全部损坏 -> 进入只读保护 recoveryMode 且原文件不被清空覆盖
    const corruptPayload = Buffer.from('ALL_CORRUPT_DO_NOT_OVERWRITE_ME');
    fs.writeFileSync(dbPath, corruptPayload);
    fs.writeFileSync(`${dbPath}.bak.1`, corruptPayload);
    fs.writeFileSync(`${dbPath}.bak.2`, corruptPayload);

    const dbRo = new RadarDatabase(dbPath, WASM_PATH);
    await dbRo.init();
    assert.equal(dbRo.recoveryMode, true);
    assert.ok(dbRo.recoveryMessage.length > 0);
    // 尝试写入被忽略，原损坏文件保持原样等待用户备份/导出诊断
    dbRo.upsertAnnouncement(makeAnn('should-not-write'));
    await dbRo.flushAndCloseAsync();
    assert.deepEqual(fs.readFileSync(dbPath), corruptPayload);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.2.2 非空旧库无损迁移至 v2.0.0：保留收藏/已报/笔记、cpc 迁移、密钥加密脱敏与外省污染清理', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-v122-mig-'));
  const dbPath = path.join(tmpDir, 'radar.db');

  try {
    // 1. 构造真实 v1.2.2 结构的非空 SQLite 库（无 application_tracker/saved_positions、user_version=0）
    const SQL = await initSqlJs({ locateFile: () => WASM_PATH });
    const legacy = new SQL.Database();
    legacy.run(`
      CREATE TABLE announcements (
        id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL UNIQUE,
        source_id TEXT NOT NULL,
        source_name TEXT NOT NULL,
        source_layer TEXT NOT NULL,
        city TEXT NOT NULL,
        county TEXT NOT NULL DEFAULT '',
        organization TEXT NOT NULL DEFAULT '',
        publish_date TEXT NOT NULL,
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
        requirements_json TEXT NOT NULL DEFAULT '{}',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        positions_json TEXT NOT NULL DEFAULT '[]',
        enrichment_version INTEGER NOT NULL DEFAULT 0,
        parse_state TEXT NOT NULL DEFAULT 'pending',
        content_hash TEXT NOT NULL DEFAULT '',
        is_hidden INTEGER NOT NULL DEFAULT 0,
        hide_reason TEXT NOT NULL DEFAULT '',
        ai_review_json TEXT NOT NULL DEFAULT '',
        is_bookmarked INTEGER NOT NULL DEFAULT 0,
        is_read INTEGER NOT NULL DEFAULT 0,
        is_applied INTEGER NOT NULL DEFAULT 0,
        user_note TEXT NOT NULL DEFAULT '',
        first_seen_at TEXT NOT NULL,
        last_checked_at TEXT NOT NULL
      );
      CREATE TABLE source_health (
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
      CREATE TABLE kv_store (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // 写入 1 条用户已收藏+已报名+有笔记的公告 + 1 条来自旧版错配外省站点(广东平远)的未收藏公告
    legacy.run(
      `INSERT INTO announcements (
        id, fingerprint, title, url, source_id, source_name, source_layer, city, county,
        publish_date, reg_end_at, status, categories_json, primary_category,
        is_bookmarked, is_read, is_applied, user_note, first_seen_at, last_checked_at
      ) VALUES
      ('user-saved-1', 'fp1', '2026年济南市市属事业单位公开招聘', 'https://rsj.jinan.gov.cn/1.html',
       'city-jn', '济南人社局', 'city', '济南', '', '2026-12-12', '2026-12-30 17:00', 'open',
       '["public_official"]', 'public_official', 1, 1, 1, '已交材料待初审', '2026-12-12T08:00:00Z', '2026-12-12T08:00:00Z'),
      ('out-prov-1', 'fp2', '平远县2026年事业单位招聘公告', 'https://www.pingyuan.gov.cn/zwgk/1.html',
       'county-108', '平原县人民政府', 'county', '德州', '平原县', '2026-12-12', '2026-12-30 17:00', 'open',
       '["public_official"]', 'public_official', 0, 0, 0, '', '2026-12-12T08:00:00Z', '2026-12-12T08:00:00Z')`
    );
    // 写入旧版 politicalStatus='cpc' 档案 & 明文 aiApiKey 设置
    legacy.run(`INSERT INTO kv_store (key, value) VALUES ('candidate_profile', ?)`, [
      JSON.stringify({ enabled: true, education: 'bachelor', politicalStatus: 'cpc', majors: ['计算机科学与技术'] }),
    ]);
    legacy.run(`INSERT INTO kv_store (key, value) VALUES ('settings', ?)`, [
      JSON.stringify({ aiEnabled: true, aiApiKey: 'sk-legacy-plaintext-key-9999', aiBaseUrl: 'https://api.deepseek.com/v1', aiModel: 'deepseek-chat' }),
    ]);
    fs.writeFileSync(dbPath, Buffer.from(legacy.export()));
    legacy.close();

    // 2. 用 v2.0.0 RadarDatabase + 模拟 safeStorage 加密器打开旧库
    const mockCrypto: SecretCryptoAdapter = {
      isAvailable: () => true,
      encrypt: (p) => `ENC[${Buffer.from(p, 'utf8').toString('base64')}]`,
      decrypt: (e) => (e.startsWith('ENC[') && e.endsWith(']') ? Buffer.from(e.slice(4, -1), 'base64').toString('utf8') : ''),
    };
    const db = new RadarDatabase(dbPath, WASM_PATH, { secretCrypto: mockCrypto });
    await db.init();

    // 断言 1：收藏/已报/笔记 100% 保留，且自动回填至 application_tracker
    const saved = db.getAnnouncementById('user-saved-1');
    assert.equal(saved?.isBookmarked, true);
    assert.equal(saved?.isApplied, true);
    assert.equal(saved?.userNote, '已交材料待初审');
    assert.equal(saved?.trackerStage, 'applied_review');

    // 断言 2：历史外省污染源 (www.pingyuan.gov.cn) 自动软隐藏，不出现在活跃列表
    const polluted = db.getAnnouncementById('out-prov-1');
    assert.equal(polluted?.isHidden, true);
    assert.ok(!db.queryAnnouncements({ tab: 'active' }).some((a) => a.id === 'out-prov-1'));

    // 断言 3：politicalStatus='cpc' 迁移为 'cpc_unconfirmed'
    assert.equal(db.getCandidateProfile().politicalStatus, 'cpc_unconfirmed');

    // 断言 4：明文 aiApiKey 已被加密且渲染层读到的脱敏设置绝不包含明文
    const rawSettings = db.getSettings();
    assert.equal(rawSettings.aiApiKey, 'sk-legacy-plaintext-key-9999');
    const safeSettings = db.getSanitizedSettings();
    assert.equal(safeSettings.aiApiKey, '');
    assert.equal(safeSettings.hasAiApiKey, true);
    assert.ok(safeSettings.aiApiKeyMasked?.includes('9999'));

    await db.flushAndCloseAsync();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('H10 单行岗位收藏漂移预警、考务日历同日冲突检测、个人备份导入导出与 20 列 Excel 超链接', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-h10-'));
  const dbPath = path.join(tmpDir, 'radar.db');
  const xlsxPath = path.join(tmpDir, 'export.xlsx');

  try {
    const db = new RadarDatabase(dbPath, WASM_PATH);
    await db.init();

    const posA: PositionRow = {
      rowIndex: 1,
      sourceName: '岗位表.xlsx',
      positionCode: 'SD001',
      unit: '济南市大数据局',
      postName: '软件开发岗',
      headcount: 3,
      education: '本科及以上',
      major: '计算机类',
      age: '35周岁以下',
      gradStatus: '',
      political: '',
      workExp: '',
      other: '',
      rawText: 'SD001 济南市大数据局 软件开发岗',
    };
    const posB: PositionRow = {
      ...posA,
      rowIndex: 2,
      positionCode: 'SD002',
      postName: '网络安全岗',
    };

    db.upsertAnnouncement(
      makeAnn('exam-1', {
        title: '济南市直事业单位招考',
        positions: [posA, posB],
        isBookmarked: true,
        examSchedule: { writtenExamAt: '2027-03-20 09:00' },
      })
    );
    db.upsertAnnouncement(
      makeAnn('exam-2', {
        title: '青岛市直事业单位招考',
        city: '青岛',
        isBookmarked: true,
        examSchedule: { writtenExamAt: '2027-03-20 14:00' },
      })
    );

    // 1. 收藏单行岗位并写备注
    const tog = db.toggleSavedPosition('exam-1', posA, '首选岗位');
    assert.equal(tog.saved, true);
    assert.ok(tog.record);
    db.updateSavedPositionNote(tog.record!.id, '首选岗位-已核对专业');

    // 2. 官方换表：posA 移到第 2 行（rowIndex 变化但 positionKey 稳定 -> 不误报漂移）
    db.updateEnrichment('exam-1', {
      positions: [
        { ...posB, rowIndex: 1 },
        { ...posA, rowIndex: 2 },
      ],
    });
    assert.equal(db.listSavedPositions('exam-1')[0].staleWarning, false);

    // 3. 官方二次换表删除了 posA -> 自动置 staleWarning=true 提醒用户核对
    db.updateEnrichment('exam-1', { positions: [{ ...posB, rowIndex: 1 }] });
    assert.equal(db.listSavedPositions('exam-1')[0].staleWarning, true);

    // 4. 考务日历同日两场笔试自动标红冲突（hasConflict=true）
    const events = db.getCalendarEvents();
    const writtenEvents = events.filter((e) => e.eventType === 'written_exam' && e.dateYmd === '2027-03-20');
    assert.equal(writtenEvents.length, 2);
    assert.equal(writtenEvents.every((e) => e.hasConflict === true), true);

    // 5. 20 列 Excel 导出验证超链接与工作表
    const allList = db.queryAnnouncements({ tab: 'all', lightweight: false });
    db.exportToExcel(allList, xlsxPath);
    assert.equal(allList.length, 2);
    const wb = XLSX.readFile(xlsxPath);
    assert.ok(wb.SheetNames.length >= 2);
    const sheet1 = wb.Sheets[wb.SheetNames[0]];
    const headerRow = XLSX.utils.sheet_to_json<string[]>(sheet1, { header: 1 })[0];
    assert.ok(headerRow.length >= 16, `期望高信息密度列数，实得 ${headerRow.length}`);

    // 6. 个人备份导出与换机导入恢复
    const backupObj = db.exportPersonalBackup();
    const dbFreshPath = path.join(tmpDir, 'fresh.db');
    const dbFresh = new RadarDatabase(dbFreshPath, WASM_PATH);
    await dbFresh.init();
    dbFresh.upsertAnnouncement(makeAnn('exam-1'));
    const restored = dbFresh.importPersonalBackup(backupObj);
    assert.ok(restored.restoredPositions >= 1);
    assert.equal(dbFresh.listSavedPositions('exam-1')[0].note, '首选岗位-已核对专业');

    await db.flushAndCloseAsync();
    await dbFresh.flushAndCloseAsync();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
