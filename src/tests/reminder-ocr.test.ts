import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Announcement } from '../shared/types';
import { DEFAULT_CANDIDATE_PROFILE } from '../shared/matcher';
import { RadarDatabase } from '../main/storage/db';
import { ReminderService, DueReminderPayload } from '../main/reminder-service';
import { normalizeWinOcrText, probeLocalOcrCapability, registerOcrScriptPath } from '../main/parser/local-ocr';

const WASM_PATH = path.resolve(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');

function makeAnn(id: string, overrides: Partial<Announcement> = {}): Announcement {
  return {
    id,
    fingerprint: `fp-${id}`,
    title: `2026年青岛市事业单位公开招聘 ${id}`,
    url: `https://hrss.qingdao.gov.cn/${id}.html`,
    sourceId: 'city-qd',
    sourceName: '青岛人社局',
    sourceLayer: 'city',
    city: '青岛',
    county: '',
    organization: '青岛某局',
    publishDate: '2026-12-10',
    regStartAt: '2026-12-10 09:00',
    regEndAt: '2026-12-20 17:00',
    regRawText: '2026-12-10至2026-12-20 17:00',
    status: 'open',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: 3,
    summary: '公开招聘',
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

test('H09 亲友临时试算会话隔离：试算查询严格剥离本人收藏/笔记/已读/进度，且使用亲友条件匹配', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-h09-'));
  const dbPath = path.join(tmpDir, 'radar.db');
  try {
    const db = new RadarDatabase(dbPath, WASM_PATH);
    await db.init();

    // 本人是“计算机”本科
    db.saveCandidateProfile({
      ...DEFAULT_CANDIDATE_PROFILE,
      enabled: true,
      education: 'bachelor',
      majors: ['计算机科学与技术'],
      birthYearMonth: '1998-01',
    });

    // 保存一个亲友试算画像：表妹是“法学”本科
    const { preset } = db.saveTrialProfile({
      label: '表妹（法学）',
      profile: {
        ...DEFAULT_CANDIDATE_PROFILE,
        enabled: true,
        education: 'bachelor',
        majors: ['法学'],
        birthYearMonth: '2000-03',
      },
    });

    // 写入一条法学公告，并由本人收藏 + 写私密笔记 + 标记已读
    db.upsertAnnouncement(
      makeAnn('law-1', {
        positions: [
          {
            rowIndex: 1,
            sourceName: '表.xlsx',
            unit: '市司法局',
            postName: '法制科员',
            headcount: 2,
            education: '本科及以上',
            major: '法学',
            age: '35周岁以下',
            gradStatus: '',
            political: '',
            workExp: '',
            other: '',
            rawText: '法学',
          },
        ],
      })
    );
    db.updateUserState('law-1', { isBookmarked: true, isRead: true, userNote: '本人私密备注' });

    // 1. 本人视角：看到收藏/笔记，但专业不匹配
    const mainList = db.queryAnnouncements({ tab: 'active', sessionMode: 'main', lightweight: true });
    assert.equal(mainList[0].isBookmarked, true);
    assert.equal(mainList[0].userNote, '本人私密备注');
    assert.equal(mainList[0].listMatchSummary?.eligibilityStatus, 'ineligible');

    // 2. 亲友试算视角：高度匹配法学，但本人收藏/笔记/已读/进度被完全剥离！
    const trialList = db.queryAnnouncements({
      tab: 'active',
      sessionMode: 'trial',
      trialProfileId: preset.id,
      lightweight: true,
    });
    assert.equal(trialList[0].listMatchSummary?.eligibilityStatus, 'confirmed_eligible');
    assert.equal(trialList[0].isBookmarked, false);
    assert.equal(trialList[0].isRead, false);
    assert.equal(trialList[0].userNote, '');
    assert.equal(trialList[0].trackerStage, null);

    await db.flushAndCloseAsync();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M04 持久化提醒引擎：触发报名24h/6h、缴费12h、笔试前1天/2h提醒，自动去重，改期后按 revision 重触发', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-m04-'));
  const dbPath = path.join(tmpDir, 'radar.db');
  try {
    const db = new RadarDatabase(dbPath, WASM_PATH);
    await db.init();

    db.upsertAnnouncement(
      makeAnn('rem-1', {
        regEndAt: '2026-12-20 17:00',
        isBookmarked: true,
        examSchedule: {
          payEndAt: '2026-12-21 17:00',
          writtenExamAt: '2026-12-27 09:00',
        },
      })
    );
    // 阶段1：备料拟报阶段 -> 正常触发报名 24h / 6h 提醒
    db.upsertApplicationTracker('rem-1', { stage: 'preparing' });

    const firedLog: DueReminderPayload[] = [];
    const svc = new ReminderService(db, (p) => firedLog.push(p));

    // 1. 报名截止前 23 小时（落在 24h 窗口内）-> 触发 1 次
    const r1 = svc.checkAndNotify(new Date('2026-12-19T18:00:00'));
    assert.equal(r1.length, 1);
    assert.equal(r1[0].eventType, 'reg_end');

    // 2. 10 分钟后再次扫描 -> 严禁重复弹窗
    const r1Dup = svc.checkAndNotify(new Date('2026-12-19T18:10:00'));
    assert.equal(r1Dup.length, 0);

    // 3. 报名截止前 5 小时 -> 触发 6h 紧迫提醒
    const r2 = svc.checkAndNotify(new Date('2026-12-20T12:00:00'));
    assert.equal(r2.length, 1);

    // 阶段2：初审通过待缴费 -> 触发缴费 12h 提醒，随后推进至已缴费备考
    db.upsertApplicationTracker('rem-1', { stage: 'wait_payment' });
    const rPay = svc.checkAndNotify(new Date('2026-12-21T08:00:00'));
    assert.ok(rPay.some((x) => x.eventType === 'pay_end'));
    db.upsertApplicationTracker('rem-1', { stage: 'paid_exam' });

    // 4. 笔试前 2 小时（07:10）-> 触发考前 2h 提醒
    const r3 = svc.checkAndNotify(new Date('2026-12-27T07:10:00'));
    assert.equal(r3.length, 1);
    assert.equal(r3[0].eventType, 'written_exam');

    // 5. 用户手动把笔试时间改到 2026-12-28 09:00 -> scheduleRevision 自增，新日程可正常重新提醒！
    db.upsertApplicationTracker('rem-1', {
      manualSchedule: { writtenExamAt: '2026-12-28 09:00' },
    });
    const r4 = svc.checkAndNotify(new Date('2026-12-28T07:15:00'));
    assert.equal(r4.length, 1);
    assert.equal(r4[0].dateTime, '2026-12-28 09:00');

    // 6. 标记“已放弃报考(dropped)”后不再弹出任何提醒
    db.upsertApplicationTracker('rem-1', { stage: 'dropped' });
    const r5 = svc.checkAndNotify(new Date('2026-12-21T06:00:00'));
    assert.equal(r5.length, 0);

    await db.flushAndCloseAsync();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('H08 Windows 本地免费 OCR 文本规范化与缺失脚本优雅降级', async () => {
  // WinRT OCR 常见中文字符间空格与噪声清理
  const raw = '山 东 省  事 业 单 位 招 聘\r\n报 名 时 间 ： 2026 年 12 月 20 日 17 : 00 止\n\n岗位： 计算机 科学 与 技术';
  const clean = normalizeWinOcrText(raw);
  assert.ok(clean.includes('山东省'));
  assert.ok(clean.includes('2026年12月20日'));
  assert.ok(clean.includes('17:00'));

  // 指向不存在脚本路径时必须优雅返回 available=false，不抛异常崩溃
  registerOcrScriptPath(path.join(os.tmpdir(), 'nonexistent-win-ocr-script.ps1'));
  const cap = await probeLocalOcrCapability(true);
  assert.equal(cap.checked, true);
  assert.equal(cap.available, false);
  assert.ok((cap.reason || '').length > 0);
});
