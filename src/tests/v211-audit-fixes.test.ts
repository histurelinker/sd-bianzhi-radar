import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  buildPositionKey,
  isTimestampLocalToday,
  parseLocalDateTimeMs,
} from '../shared/constants';
import { Announcement, CandidateProfile } from '../shared/types';
import {
  DEFAULT_CANDIDATE_PROFILE,
  evaluateAnnouncementFit,
} from '../shared/matcher';
import {
  expandUserMajors,
  matchMajorRequirement,
  normalizeMajorToken,
  searchMoeMajors,
} from '../shared/major-taxonomy';
import {
  assertPathInsideRoot,
  isPrivateOrLocalHostname,
  parseSafeExternalUrl,
} from '../main/security/net-guard';
import { sanitizeLogText } from '../main/logger';
import { RadarDatabase } from '../main/storage/db';
import { ReminderService, DueReminderPayload } from '../main/reminder-service';
import { compareDotVersions, RulesManager } from '../main/rules-manager';
import {
  HotAppManager,
  HotAppPatchArchive,
  RUNTIME_COMPAT_VERSION,
} from '../main/updater/hot-app-manager';
import { sha256Hex } from '../shared/update-crypto';
import { extractRegistrationDeadline } from '../main/parser/deadline';
import { extractExamSchedule } from '../main/parser/exam-schedule';
import { normalizeWinOcrText } from '../main/parser/local-ocr';
import { inferCityAndCounty } from '../main/parser/classifier';
import { extractAnnouncementRequirements } from '../main/parser/requirements';
import { extractJsonObjectFromModelText } from '../main/parser/ai-enhancer';
import { parseDocxBuffer } from '../main/parser/attachments';
import {
  runIsolatedAttachmentWorker,
  WorkerDocxResult,
  WorkerPdfResult,
} from '../main/parser/worker-client';

const SQL_WASM = path.resolve(__dirname, '../../node_modules/sql.js/dist/sql-wasm.wasm');
const BUILTIN_RULES = path.resolve(__dirname, '../../resources/rules-bundle.json');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeAnn(id: string, overrides: Partial<Announcement> = {}): Announcement {
  return {
    id,
    fingerprint: `fp-${id}`,
    title: `2026年济南市事业单位公开招聘公告 ${id}`,
    url: `https://jnhrss.jinan.gov.cn/${id}.html`,
    sourceId: 'city-jn-hrss-sydw',
    sourceName: '济南市人社局',
    sourceLayer: 'city',
    city: '济南',
    county: '',
    organization: '济南市某事业单位',
    publishDate: '2026-12-10',
    regStartAt: '2026-12-10 09:00',
    regEndAt: '2026-12-25 17:00',
    regRawText: '2026-12-10至2026-12-25 17:00',
    status: 'open',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: 5,
    summary: '公开招聘公告',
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

/** 纯 JS 最小 STORED ZIP 打包器，用于在测试里生成真实可被 yauzl 解析的 .docx 字节流 */
function buildStoredZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(f.data.length, 18);
    lfh.writeUInt32LE(f.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, f.data);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(f.data.length, 20);
    cdh.writeUInt32LE(f.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + f.data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function buildMinimalPdf(text: string): Buffer {
  const esc = text.replace(/([()\\])/g, '\\$1');
  const stream = `BT /F1 12 Tf 50 750 Td (${esc}) Tj ET`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += o;
  }
  const xrefOffset = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

test('v2.1.1 安全网守与脱敏：拦截 IPv4-mapped IPv6/6to4/NAT64/尾点域名 与现代 API 密钥脱敏', () => {
  assert.equal(parseSafeExternalUrl('http://[::ffff:127.0.0.1]:8080/'), null);
  assert.equal(parseSafeExternalUrl('http://[::ffff:7f00:1]/admin'), null);
  assert.equal(parseSafeExternalUrl('http://[::ffff:169.254.169.254]/latest/meta-data/'), null);
  assert.equal(parseSafeExternalUrl('http://[64:ff9b::127.0.0.1]/'), null);
  assert.equal(parseSafeExternalUrl('http://[2002:7f00:0001::]/'), null);
  assert.equal(parseSafeExternalUrl('http://[ff02::1]/'), null);
  assert.equal(parseSafeExternalUrl('http://localhost./secret'), null);
  assert.equal(isPrivateOrLocalHostname('::ffff:a9fe:a9fe'), true);
  assert.equal(isPrivateOrLocalHostname('hrss.shandong.gov.cn.'), false);

  const tmpRoot = makeTempDir('qilu-path-');
  try {
    assert.throws(() => assertPathInsideRoot(tmpRoot, path.join(tmpRoot, '..', 'outside.txt')));
    const okPath = assertPathInsideRoot(tmpRoot, path.join(tmpRoot, 'safe', 'sub.json'));
    assert.ok(okPath.startsWith(tmpRoot));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const raw =
    'err sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456 ' +
    'sk-or-v1-1234567890abcdef1234567890 ' +
    'github_pat_11ABCDEFGH_secretvalue12345 ' +
    'AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe ' +
    'https://alice:SuperSecretPass@example.com/hook?api_key=MY_SECRET_KEY_999&ok=1';
  const masked = sanitizeLogText(raw);
  assert.ok(!masked.includes('IjKlMnOpQrStUvWxYz'));
  assert.ok(!masked.includes('1234567890abcdef'));
  assert.ok(!masked.includes('secretvalue12345'));
  assert.ok(!masked.includes('HjGw7ISLn_3namBGewQe'));
  assert.ok(!masked.includes('SuperSecretPass'));
  assert.ok(!masked.includes('MY_SECRET_KEY_999'));
  assert.ok(masked.includes('ok=1'));
});

test('v2.1.1 时间解析与岗位键：ISO 时区保留、非法日期拒识、晨间默认时间、同单位无代码兄弟岗不冲突', () => {
  const utcMs = parseLocalDateTimeMs('2026-12-20T00:30:00Z');
  const cstMs = parseLocalDateTimeMs('2026-12-20T08:30:00+08:00');
  assert.ok(utcMs !== null && cstMs !== null);
  assert.equal(utcMs, cstMs);

  assert.equal(parseLocalDateTimeMs('2026-02-30'), null);
  assert.equal(parseLocalDateTimeMs('2026-04-31 12:00'), null);

  const morningMs = parseLocalDateTimeMs('2026-12-25', { hour: 9, minute: 0, second: 0 });
  const endMs = parseLocalDateTimeMs('2026-12-25');
  assert.ok(morningMs !== null && endMs !== null);
  assert.equal(new Date(morningMs).getHours(), 9);
  assert.equal(new Date(endMs).getHours(), 23);

  const localMorning = new Date(2026, 11, 22, 0, 30, 0);
  const localNoon = new Date(2026, 11, 22, 12, 0, 0);
  assert.equal(isTimestampLocalToday(localMorning.toISOString(), localNoon), true);

  const keyMale = buildPositionKey({
    unit: '济南市公安局',
    postName: '文职辅警',
    major: '法学',
    education: '本科',
    gender: '限男性',
    gradStatus: '应届生',
  });
  const keyFemale = buildPositionKey({
    unit: '济南市公安局',
    postName: '文职辅警',
    major: '法学',
    education: '本科',
    gender: '限女性',
    gradStatus: '应届生',
  });
  assert.notEqual(keyMale, keyFemale);
});

test('v2.1.1 提醒引擎：纯日期笔试晨间提醒、开机宽窗口补发、已缴费跳过报/缴、改无关备注不重复弹窗', async () => {
  const dir = makeTempDir('qilu-rem-v211-');
  const db = new RadarDatabase(path.join(dir, 'radar.db'), SQL_WASM);
  await db.init();
  try {
    db.upsertAnnouncement(
      makeAnn('ann-rem', {
        regEndAt: '2026-12-20 17:00',
        examSchedule: {
          payEndAt: '2026-12-21 17:00',
          writtenExamAt: '2026-12-25',
        },
      })
    );
    db.upsertApplicationTracker('ann-rem', {
      stage: 'wait_payment',
      manualSchedule: {
        payEndAt: '2026-12-21 17:00',
        writtenExamAt: '2026-12-25',
        customNote: 'v1',
      },
    });

    const delivered: DueReminderPayload[] = [];
    const svc = new ReminderService(db, (p) => delivered.push(p));

    // 1. 缴费截止 12-21 17:00，在 12-21 08:00（距截止 9h）打开软件必须触发 pay_12h
    const c1 = svc.checkAndNotify(new Date(2026, 11, 21, 8, 0, 0));
    assert.ok(c1.some((x) => x.eventType === 'pay_end'));

    // 2. 纯日期笔试 2026-12-25 按 09:00 计算：在 12-24 10:00（距开考 23h）必须触发 exam_24h
    const c2 = svc.checkAndNotify(new Date(2026, 11, 24, 10, 0, 0));
    assert.ok(c2.some((x) => x.eventType === 'written_exam'));

    // 3. 仅修改 customNote（笔试时间未变），再次检查绝不重复弹出 exam_24h
    db.upsertApplicationTracker('ann-rem', {
      manualSchedule: {
        payEndAt: '2026-12-21 17:00',
        writtenExamAt: '2026-12-25',
        customNote: 'v2 编辑了无关备注',
      },
    });
    const c3 = svc.checkAndNotify(new Date(2026, 11, 24, 11, 0, 0));
    assert.equal(c3.filter((x) => x.eventType === 'written_exam').length, 0);

    // 4. 已进入 paid_exam 阶段后，应自动跳过未发过的 reg_end 与 pay_end 提醒
    db.upsertAnnouncement(
      makeAnn('ann-paid', {
        regEndAt: '2026-12-22 17:00',
        examSchedule: { payEndAt: '2026-12-22 18:00' },
      })
    );
    db.upsertApplicationTracker('ann-paid', { stage: 'paid_exam' });
    const c4 = svc.checkAndNotify(new Date(2026, 11, 22, 12, 0, 0));
    assert.equal(c4.filter((x) => x.announcementId === 'ann-paid').length, 0);

    await db.flushAndCloseAsync();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.1.1 数据库完整性：LIKE 转义、OCR 脏缓存清理、空白追踪自动清理、空库备份完整还原与日历清除尊重', async () => {
  const dir = makeTempDir('qilu-db-v211-');
  const dbPath = path.join(dir, 'radar.db');
  const db = new RadarDatabase(dbPath, SQL_WASM);
  await db.init();
  try {
    // 1. SQL LIKE 通配符转义
    db.upsertAnnouncement(makeAnn('pct-1', { title: '济南市招录100%编制保障岗位' }));
    db.upsertAnnouncement(makeAnn('pct-2', { title: '济南市招录1000人事业单位岗位' }));
    const likeRes = db.queryAnnouncements({ tab: 'all', search: '100%' });
    assert.equal(likeRes.length, 1);
    assert.equal(likeRes[0].id, 'pct-1');

    // 2. upsert 内容变更时清空旧 OCR 缓存；岗位表保留时 search_text 不丢
    db.upsertAnnouncement(
      makeAnn('ocr-1', {
        contentHash: 'hash-v1',
        positions: [
          {
            rowIndex: 1,
            sourceName: '表.xlsx',
            unit: '济南特殊单位',
            postName: '量子计算岗',
            headcount: 1,
            education: '本科',
            major: '物理学',
            age: '',
            gradStatus: '',
            political: '',
            workExp: '',
            other: '',
            rawText: '量子计算岗',
          },
        ],
      })
    );
    db.updateEnrichment('ocr-1', { ocrText: '旧图文字内容', ocrHash: 'img-hash-1', ocrStatus: 'done' });
    assert.equal(db.getAnnouncementById('ocr-1')?.ocrText, '旧图文字内容');
    // 2a. 同 contentHash 列表重抓（不带 positions）：岗位表、search_text 与 OCR 全部保留
    db.upsertAnnouncement(makeAnn('ocr-1', { contentHash: 'hash-v1', positions: undefined }));
    const keptAfterSameHash = db.getAnnouncementById('ocr-1');
    assert.equal(keptAfterSameHash?.positions?.length, 1);
    assert.equal(keptAfterSameHash?.ocrText, '旧图文字内容');
    const searchKept = db.queryAnnouncements({ tab: 'all', search: '量子计算岗' });
    assert.equal(searchKept.length, 1);
    // 2b. contentHash 变化（官网改正文/换图）：旧 OCR 缓存必须清空，触发重新识图与拆表
    db.upsertAnnouncement(makeAnn('ocr-1', { contentHash: 'hash-v2', positions: undefined }));
    const reloaded = db.getAnnouncementById('ocr-1');
    assert.equal(reloaded?.ocrText, '');

    // 3. 收藏自动创建的空白 watching 追踪器在取消收藏时应自动删除；isApplied 不降级 paid_exam
    db.updateUserState('pct-1', { isBookmarked: true });
    assert.equal(db.getApplicationTracker('pct-1')?.stage, 'watching');
    db.updateUserState('pct-1', { isBookmarked: false });
    assert.equal(db.getApplicationTracker('pct-1'), null);

    db.upsertApplicationTracker('pct-2', { stage: 'paid_exam' });
    db.updateUserState('pct-2', { isApplied: true });
    assert.equal(db.getApplicationTracker('pct-2')?.stage, 'paid_exam');

    // 4. 跨源改 aiBaseUrl 时，传纯空格 aiApiKey 不能绕过清空旧密钥
    db.saveSettings({ aiBaseUrl: 'https://api.deepseek.com/v1', aiApiKey: 'sk-real-secret-1234567890' });
    db.saveSettings({ aiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', aiApiKey: '   ' });
    assert.equal(db.getSettings().aiApiKey, '');

    // 5. 日历尊重用户在 manualOverrides 中主动清空的自动提取笔试日期
    db.upsertAnnouncement(
      makeAnn('cal-clear', {
        isBookmarked: true,
        examSchedule: { writtenExamAt: '2026-12-28 09:00' },
      })
    );
    db.upsertApplicationTracker('cal-clear', {
      stage: 'preparing',
      manualSchedule: { writtenExamAt: '', manualOverrides: ['writtenExamAt'] },
    });
    const calEvents = db.getCalendarEvents().filter((e) => e.announcementId === 'cal-clear');
    assert.equal(calEvents.some((e) => e.eventType === 'written_exam'), false);

    // 6. 备份导出 + 全新空库导入（还原公告占位行、收藏笔记与 4 项新增守护设置）+ 同 URL 跨 ID 重映射 + 设置边界夹紧
    db.updateUserState('pct-1', { isBookmarked: true, userNote: '重要个人备忘999' });
    db.upsertApplicationTracker('pct-1', { stage: 'paid_exam' });
    db.saveSettings({
      autoCrawlIntervalHours: 8,
      minimizeToTrayOnClose: false,
      launchAtStartup: true,
      enableLocalOcr: false,
    });
    const backup = db.exportPersonalBackup();

    // 验证 R1-B7：恶意溢出/注入设置会被安全夹紧与拦截
    const clampedCfg = db.saveSettings({
      autoCrawlIntervalHours: 9999999,
      concurrency: 999,
      updateRepo: '../../evil/repo',
    });
    assert.equal(clampedCfg.autoCrawlIntervalHours, 48);
    assert.equal(clampedCfg.concurrency, 24);
    assert.notEqual(clampedCfg.updateRepo, '../../evil/repo');
    await db.flushAndCloseAsync();

    const db2 = new RadarDatabase(path.join(dir, 'fresh.db'), SQL_WASM);
    await db2.init();
    const imp = db2.importPersonalBackup(backup);
    assert.ok(imp.restoredNotes >= 1);
    const restoredAnn = db2.getAnnouncementById('pct-1');
    assert.equal(restoredAnn?.isBookmarked, true);
    assert.equal(restoredAnn?.userNote, '重要个人备忘999');
    const restoredCfg = db2.getSettings();
    assert.equal(restoredCfg.autoCrawlIntervalHours, 8);
    assert.equal(restoredCfg.minimizeToTrayOnClose, false);
    assert.equal(restoredCfg.launchAtStartup, true);
    assert.equal(restoredCfg.enableLocalOcr, false);
    await db2.flushAndCloseAsync();

    // 验证 R1-A7：目标库已有同 URL 但不同 id 的公告时，导入备份应重映射追踪器到现有 id（绝不悬空）
    const db3 = new RadarDatabase(path.join(dir, 'remap.db'), SQL_WASM);
    await db3.init();
    db3.upsertAnnouncement(makeAnn('new-id-same-url', { url: 'https://jnhrss.jinan.gov.cn/pct-1.html' }));
    db3.importPersonalBackup(backup);
    assert.equal(db3.getAnnouncementById('new-id-same-url')?.userNote, '重要个人备忘999');
    assert.equal(db3.getApplicationTracker('new-id-same-url')?.stage, 'paid_exam');
    assert.equal(db3.getApplicationTracker('pct-1'), null);
    await db3.flushAndCloseAsync();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.1.1 热更与规则安全边界：禁改底座引导入口、允许兼容热更 crypto 文件、拦截篡改与未登记恶意文件、吊销公钥与预发布版本比较', () => {
  assert.equal(compareDotVersions('2026.12.20', '2026.12.20-rc.1'), 1);
  assert.equal(compareDotVersions('2026.12.20-rc.1', '2026.12.20-rc.2'), -1);

  const dir = makeTempDir('qilu-hot-v211-');
  const shellDir = path.join(dir, 'shell');
  fs.mkdirSync(shellDir, { recursive: true });

  const makeArchive = (version: string, extraFiles: HotAppPatchArchive['files'] = {}) => {
    const archive: HotAppPatchArchive = {
      format: 'radar-hot-patch-v1',
      version,
      runtimeCompat: RUNTIME_COMPAT_VERSION,
      builtAt: new Date().toISOString(),
      rulesVersion: '2026.12.20.1',
      files: {
        'dist-electron/main/app-main.js': { encoding: 'utf8', content: 'exports.startApp = () => {};' },
        'dist-electron/preload/index.js': { encoding: 'utf8', content: 'exports.ok = true;' },
        'dist-renderer/index.html': { encoding: 'utf8', content: '<!doctype html><html></html>' },
        'resources/rules-bundle.json': { encoding: 'utf8', content: '{"version":"2026.12.20.1","sources":[]}' },
        ...extraFiles,
      },
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(archive), 'utf-8'));
    return { gz, sha: sha256Hex(gz) };
  };

  try {
    const mgr = new HotAppManager(dir, '2.1.0', RUNTIME_COMPAT_VERSION, { 'k-active': 'pem-active' });

    // 1. 企图覆盖不可热更底座引导文件 index.js 的恶意热更包必须被拒收；同时保留对 update-crypto.js 的 runtimeCompat=2 兼容
    const evilBoot = makeArchive('2.1.1', {
      'dist-electron/main/index.js': { encoding: 'utf8', content: '// evil' },
    });
    assert.throws(
      () => mgr.stagePatchArchive(evilBoot.gz, evilBoot.sha, '2.1.1', { keyId: 'k-active', sequence: 10 }),
      /受保护模块|index\.js/
    );

    const compatPatch = makeArchive('2.1.1', {
      'dist-electron/shared/update-crypto.js': { encoding: 'utf8', content: 'exports.compat = true;' },
    });
    const compatStaged = mgr.stagePatchArchive(compatPatch.gz, compatPatch.sha, '2.1.1', {
      keyId: 'k-active',
      sequence: 10,
    });
    assert.equal(compatStaged.version, '2.1.1');

    // 2. 合法热更落盘后，若篡改任意非入口文件或塞入未登记 .js 文件，resolveBootTarget 必须拒绝加载并回退底座
    const good = makeArchive('2.1.2', {
      'dist-electron/main/helper.js': { encoding: 'utf8', content: 'exports.ok = true;' },
    });
    const staged = mgr.stagePatchArchive(good.gz, good.sha, '2.1.2', { keyId: 'k-active', sequence: 11 });
    fs.writeFileSync(path.join(staged.versionDir, 'dist-electron/main/helper.js'), 'exports.ok = false;');
    const bootAfterTamper = mgr.resolveBootTarget(shellDir, BUILTIN_RULES);
    assert.equal(bootAfterTamper.isHotLoaded, false);

    const good2 = makeArchive('2.1.3', {
      'dist-electron/main/helper.js': { encoding: 'utf8', content: 'exports.ok = true;' },
    });
    const staged2 = mgr.stagePatchArchive(good2.gz, good2.sha, '2.1.3', { keyId: 'k-active', sequence: 12 });
    fs.writeFileSync(path.join(staged2.versionDir, 'dist-electron/main/untracked.js'), 'exports.bad = true;');
    const bootAfterUntracked = mgr.resolveBootTarget(shellDir, BUILTIN_RULES);
    assert.equal(bootAfterUntracked.isHotLoaded, false);

    // 3. enterSafeMode 必须持久化 activeBootId 供渲染进程健康握手核验
    const safeTarget = mgr.enterSafeMode('2.1.2', shellDir, BUILTIN_RULES, 'double crash test');
    assert.equal(safeTarget.bootPhase, 'safe_mode');
    assert.ok(safeTarget.bootId.startsWith('boot-safe-'));
    assert.equal(mgr.readState().activeBootId, safeTarget.bootId);

    // 4. RulesManager 拒绝已吊销 keyId 以及不兼容的 minAppVersion
    const rm = new RulesManager(dir, BUILTIN_RULES, false, {
      trustedPublicKeys: { 'k-active': 'pem-active' },
      currentAppVersion: '2.1.0',
    });
    const futureBundle = {
      ...rm.getBundle(),
      version: '2099.01.01.1',
      minAppVersion: '9.9.9',
    };
    const rawFuture = JSON.stringify(futureBundle);
    assert.throws(
      () => rm.applyVerifiedSignedBundle(rawFuture, { sha256: sha256Hex(rawFuture), keyId: 'k-revoked', sequence: 98 }),
      /吊销|不受信任/
    );
    assert.throws(
      () => rm.applyVerifiedSignedBundle(rawFuture, { sha256: sha256Hex(rawFuture), keyId: 'k-active', sequence: 99 }),
      /软件版本|minAppVersion/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.1.1 附件解析与 Worker：DOCX 无死锁 + gridSpan/vMerge 合并还原 + Worker 正常解析 DOCX 与 PDF', async () => {
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>招聘单位</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>岗位名称</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>招聘人数</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>学历要求</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>专业要求</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>山东省大数据局</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>软件研发岗A</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>本科及以上</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>软件工程</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
        <w:tc><w:p><w:r><w:t>网络安全岗B</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>3</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>硕士研究生 计算机科学与技术</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

  const docxBuf = buildStoredZip([{ name: 'word/document.xml', data: Buffer.from(docXml, 'utf8') }]);

  // 1. 主进程解析 DOCX：绝不死锁，且正确展开 vMerge 与 gridSpan
  const parsed = await parseDocxBuffer(docxBuf, '岗位表.docx');
  assert.equal(parsed.positions.length, 2);
  assert.equal(parsed.positions[0].unit, '山东省大数据局');
  assert.equal(parsed.positions[1].unit, '山东省大数据局');
  assert.ok(parsed.positions[1].major.includes('计算机科学与技术'));

  // 2. 独立子进程 Worker 解析 DOCX 与最小 PDF（验证 DOMMatrix polyfill）
  const docxWorker = await runIsolatedAttachmentWorker<WorkerDocxResult>('docx', docxBuf, '岗位表.docx', 10000);
  assert.equal(docxWorker.ok, true);
  assert.equal(docxWorker.matrices?.length, 1);
  assert.equal(docxWorker.matrices?.[0].length, 3);
  assert.equal(docxWorker.matrices?.[0][2][0], '山东省大数据局');

  const pdfBuf = buildMinimalPdf('Shandong Recruitment Table 2026');
  const pdfWorker = await runIsolatedAttachmentWorker<WorkerPdfResult>('pdf', pdfBuf, '岗位表.pdf', 10000);
  assert.equal(pdfWorker.ok, true);
  assert.ok((pdfWorker.textLines || []).join(' ').includes('Shandong Recruitment Table 2026'));
});

test('v2.1.1 解析器精准修复：跨年报名/考务区间、OCR 防黏连日期、东营市级不误归东营区、宪法和法律不误判法学岗', () => {
  // 1. 跨年 Mode 1 报名时间
  const dl = extractRegistrationDeadline(
    ['报名时间：12月28日9:00至1月5日16:00。'],
    '2026-12-20',
    new Date(2026, 11, 22, 10, 0, 0)
  );
  assert.equal(dl.regStartAt, '2026-12-28 09:00');
  assert.equal(dl.regEndAt, '2027-01-05 16:00');

  // 2. 考务日程：ISO 连字符区间、同月简写、跨年笔试、行首序号与费用数字不干扰笔试日期（R2-A2）
  const sched = extractExamSchedule(
    [
      '网上缴费时间：2026-12-22 09:00 - 2026-12-26 17:00。',
      '准考证打印时间：1月10日至15日。',
      '2. 笔试时间：1月16日上午9:00（笔试考务费40元）。',
    ],
    '',
    'https://hrss.shandong.gov.cn/a.html',
    '2026-12-20'
  );
  assert.equal(sched.payEndAt, '2026-12-26 17:00');
  assert.equal(sched.admitCardStartAt, '2027-01-10');
  assert.equal(sched.writtenExamAt, '2027-01-16 09:00');

  const schedNumPrefix = extractExamSchedule(
    ['2. 笔试时间：2026年5月16日'],
    '',
    'https://hrss.shandong.gov.cn/b.html',
    '2026-04-20'
  );
  assert.equal(schedNumPrefix.writtenExamAt, '2026-05-16');

  // 2b. R2-A13：模型输出前置含未闭合花括号时，仍能继续向后找到合法 JSON
  const aiObj = extractJsonObjectFromModelText('注意：{这里有未闭合说明 结论：{"verdict":"match","summary":"符合"}');
  assert.equal(aiObj?.verdict, 'match');

  // 3. OCR 空白规范化不能把 “2026-12-1 8:00” 黏连成 “2026-12-18:00”
  const ocrNorm = normalizeWinOcrText('报 名 时 间 ： 2026-12-1 8:00 至 2026-12-5 17:00');
  assert.ok(ocrNorm.includes('2026-12-1 8:00'));
  assert.ok(!ocrNorm.includes('2026-12-18:00'));

  // 4. 东营市级公告不再误归东营区，但明确写“东营区”仍归东营区
  const dyCity = inferCityAndCounty('2026年东营市市属事业单位公开招聘公告', '', '东营');
  assert.equal(dyCity.city, '东营');
  assert.equal(dyCity.county, '');
  const dyCounty = inferCityAndCounty('2026年东营市东营区事业单位公开招聘公告', '', '东营');
  assert.equal(dyCounty.county, '东营区');

  // 5. 通用套话“遵守中华人民共和国宪法和法律”不触发法学专业限制；不含非全日制/学士学位正确识别；博士放宽条款不误置 requireDegree（R2-A5）
  const req = extractAnnouncementRequirements('2026年济南市公开招聘公告', [
    '一、招聘条件',
    '1. 具有中华人民共和国国籍，遵守中华人民共和国宪法和法律；',
    '2. 具有普通高校本科及以上学历（不含非全日制），并取得相应学士学位。',
  ]);
  assert.equal(req.majorsMentioned.includes('法学'), false);
  assert.equal(req.requireFullTime, true);
  assert.equal(req.requireDegree, true);

  const reqRelaxOnly = extractAnnouncementRequirements('2026年济南市公开招聘公告', [
    '1. 具有本科及以上学历；',
    '2. 年龄在35周岁以下，取得博士学位者年龄放宽至45周岁。',
  ]);
  assert.equal(reqRelaxOnly.requireDegree, false);
});

test('v2.1.1 专业目录与资格匹配：代码隔离、括号排除/仅限、出生早限、博士放宽不被出生晚限短路、证书上下位与户籍', () => {
  // 1. 别名规范化（去除“专业”后缀后匹配 MBA）
  assert.ok(normalizeMajorToken('MBA专业').includes('工商管理'));
  const cs = expandUserMajors(['计算机科学与技术']);
  assert.equal(matchMajorRequirement('软件工程 网络工程 计算机科学与技术', cs).status, 'match');

  // 2. MOE 4 位/6 位本硕重号隔离：基础心理学 / 040201 基础心理学 绝不能误中 0402 体育学类
  const psychByName = expandUserMajors(['基础心理学']);
  const psychByCodeName = expandUserMajors(['040201 基础心理学']);
  assert.equal(matchMajorRequirement('0402 体育学类', psychByName).status, 'mismatch');
  assert.equal(matchMajorRequirement('0402 体育学类', psychByCodeName).status, 'mismatch');
  assert.equal(matchMajorRequirement('0711 心理学类', psychByCodeName).status, 'match');

  // 3. 平衡括号排除 & 局部仅限（含 R2-A6 非专业限定词与代码后空格拆分、或连接兄弟专业）
  const lawLegal = expandUserMajors(['法律（法学）']);
  const lawNon = expandUserMajors(['法律（非法学）']);
  assert.equal(matchMajorRequirement('法学类（不含法律（非法学））', lawLegal).status, 'match');
  assert.equal(matchMajorRequirement('法学类（不含法律（非法学））', lawNon).status, 'mismatch');
  const chinese = expandUserMajors(['汉语言文学']);
  assert.equal(matchMajorRequirement('计算机类（仅限软件工程）、汉语言文学', chinese).status, 'match');
  assert.equal(matchMajorRequirement('汉语言文学或计算机类（仅限软件工程）', chinese).status, 'match');
  assert.equal(matchMajorRequirement('计算机类（限全日制）', cs).status, 'match');
  assert.equal(matchMajorRequirement('法学类（限普通高等教育全日制本科）', lawLegal).status, 'match');
  const acct = expandUserMajors(['会计学']);
  assert.equal(matchMajorRequirement('软件工程（080902） 会计学（120203）', acct).status, 'match');

  // 4. 博士放宽年龄不被 birthDateAfter（本科 35 岁门槛）误杀；且 R2-A1 过早出生（超上限）绝不能被通过 18 岁 birthDateBefore 短路放行！
  const doctorProfile: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'doctor',
    majors: ['计算机科学与技术'],
    birthYearMonth: '1986-05',
  };
  const annDoc = makeAnn('doc-age', {
    requirements: {
      minEducation: 'bachelor',
      educationText: '本科及以上',
      requireFullTime: false,
      maxAge: 35,
      maxAgeMaster: null,
      maxAgeDoctor: 45,
      birthDateAfter: '1991-01-01',
      ageText: '1991年1月1日以后出生，博士研究生放宽至45周岁以下',
      freshGradOnly: false,
      freshGradYears: [],
      gradText: '',
      politicalRequired: null,
      minWorkYears: null,
      hukouRequired: [],
      genderRequired: null,
      certsRequired: [],
      majorsMentioned: ['计算机类'],
      unlimitedMajor: false,
      cardBadges: [],
      rawExcerpts: [],
      hasTableInBody: false,
    },
  });
  assert.notEqual(evaluateAnnouncementFit(annDoc, doctorProfile).eligibilityStatus, 'ineligible');

  // R2-A1：46 岁硕士面对“18周岁以上（2008-04-01以前出生），硕士40周岁以下”必须判超龄淘汰！
  const olderMaster: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'master',
    majors: ['计算机科学与技术'],
    birthYearMonth: '1980-01',
  };
  const annMasterWithMinAge = makeAnn('master-min-max-age', {
    requirements: {
      ...annDoc.requirements!,
      maxAge: 35,
      maxAgeMaster: 40,
      maxAgeDoctor: null,
      birthDateAfter: null,
      birthDateBefore: '2008-04-01',
    },
  });
  assert.equal(evaluateAnnouncementFit(annMasterWithMinAge, olderMaster).eligibilityStatus, 'ineligible');

  // R2-B8：岗位限“济南市历下区”户籍时，仅填地市“济南”应给出待核对提醒而非直接通过，填“济南+市中区”应淘汰
  const annLixia = makeAnn('hukou-lixia', {
    requirements: {
      ...annDoc.requirements!,
      maxAge: null,
      maxAgeDoctor: null,
      birthDateAfter: null,
      hukouRequired: ['济南市历下区'],
    },
  });
  const jnCityOnly: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['计算机科学与技术'],
    hukouCity: '济南',
    hukouCounty: '',
  };
  const jnShizhong: CandidateProfile = { ...jnCityOnly, hukouCounty: '市中区' };
  const evCityOnly = evaluateAnnouncementFit(annLixia, jnCityOnly);
  assert.equal(evCityOnly.eligibilityStatus, 'likely_eligible_check');
  assert.equal(evaluateAnnouncementFit(annLixia, jnShizhong).eligibilityStatus, 'ineligible');

  // 5. birthDateBefore（早限/下限，如须 1995 年以前出生）生效
  const youngProfile: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['法学'],
    birthYearMonth: '2001-05',
  };
  const annBefore = makeAnn('age-before', {
    requirements: {
      ...annDoc.requirements!,
      maxAge: null,
      maxAgeDoctor: null,
      birthDateAfter: null,
      birthDateBefore: '1995-12-31',
      majorsMentioned: ['法学'],
    },
  });
  assert.equal(evaluateAnnouncementFit(annBefore, youngProfile).eligibilityStatus, 'ineligible');

  // 6. pos.other 中的“不限”不能清空独立列中的应届/党员/性别要求
  const expMassMale: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['会计学'],
    gradStatus: 'experienced',
    politicalStatus: 'mass',
    gender: 'male',
  };
  const annPos = makeAnn('pos-other', {
    positions: [
      {
        rowIndex: 1,
        sourceName: '表.xlsx',
        unit: '某局',
        postName: '财务岗',
        headcount: 1,
        education: '本科及以上',
        major: '会计学',
        age: '35周岁以下',
        gradStatus: '仅限应届毕业生',
        political: '中共党员',
        gender: '限女性',
        workExp: '',
        other: '不限',
        rawText: '财务岗',
      },
    ],
  });
  const evalPos = evaluateAnnouncementFit(annPos, expMassMale);
  assert.equal(evalPos.positionResults[0].eligibilityStatus, 'ineligible');
  assert.ok(evalPos.positionResults[0].failReasons.length >= 2);

  // 7. 持有 CET-6 满足要求 CET-4（绝不误判缺失）；“不限济南市户籍”不误锁济南户籍
  const cet6Profile: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['英语'],
    certificates: ['CET-6'],
    explicitMissingCerts: ['CET-4'],
    hukouCity: '省外',
    originCity: '青岛',
  };
  const annCet = makeAnn('pos-cet', {
    positions: [
      {
        rowIndex: 2,
        sourceName: '表.xlsx',
        unit: '外事办',
        postName: '翻译岗',
        headcount: 1,
        education: '本科及以上',
        major: '英语',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '须通过大学英语四级（CET-4），不限济南市户籍，山东生源优先',
        rawText: '须通过CET-4',
      },
    ],
  });
  const evalCet = evaluateAnnouncementFit(annCet, cet6Profile);
  assert.notEqual(evalCet.positionResults[0].eligibilityStatus, 'ineligible');
});

test('v2.2.0 专业联想检索与外观偏好持久化：支持代码/简称/大类/全角括号联想、重名去重与主题密度白名单校验', async () => {
  const byCode = searchMoeMajors('080902', 6);
  assert.ok(byCode.some((x) => x.name === '软件工程' && x.code === '080902'));

  const byPrefixedCode = searchMoeMajors('B080902', 6);
  assert.ok(byPrefixedCode.some((x) => x.name === '软件工程'));

  const byFullWidthParen = searchMoeMajors('法律（非法学）', 6);
  assert.ok(byFullWidthParen.some((x) => x.name.includes('法律') && x.name.includes('非法学')));

  // 重名多代码专业按专业名去重，避免下拉出现多个重复“软件工程”
  const dedupedSw = searchMoeMajors('软件工程', 8);
  assert.equal(dedupedSw.filter((x) => x.name === '软件工程').length, 1);

  const byAlias = searchMoeMajors('MBA', 6);
  assert.ok(byAlias.some((x) => x.name === '工商管理'));

  const byCategory = searchMoeMajors('计算机类', 6);
  assert.ok(byCategory.some((x) => x.name === '计算机类' && x.isCategory));

  assert.equal(searchMoeMajors('   ', 6).length, 0);

  const dir = makeTempDir('qilu-prefs-v220-');
  const db = new RadarDatabase(path.join(dir, 'radar.db'), SQL_WASM);
  await db.init();
  try {
    const saved = db.saveUiPreferences({ theme: 'dark', density: 'compact' });
    assert.equal(saved.theme, 'dark');
    assert.equal(saved.density, 'compact');

    // 非法枚举值必须被忽略，不能污染已保存偏好
    const afterBad = db.saveUiPreferences({
      theme: 'hacker' as unknown as 'dark',
      density: 'huge' as unknown as 'compact',
    });
    assert.equal(afterBad.theme, 'dark');
    assert.equal(afterBad.density, 'compact');
    await db.flushAndCloseAsync();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
