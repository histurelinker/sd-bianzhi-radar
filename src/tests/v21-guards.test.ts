import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  isSameUrlOrigin,
  isTimestampLocalToday,
  normalizeUrlOrigin,
  RadarDatabase,
  sanitizeAnnouncementForTrial,
} from '../main/storage/db';
import { RulesManager } from '../main/rules-manager';
import { RollingLogger } from '../main/logger';
import { DEFAULT_CANDIDATE_PROFILE } from '../shared/matcher';
import { Announcement, CandidateProfile } from '../shared/types';

const SQL_WASM = path.resolve(__dirname, '../../node_modules/sql.js/dist/sql-wasm.wasm');
const BUILTIN_RULES = path.resolve(__dirname, '../../resources/rules-bundle.json');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSampleAnn(id: string, major: string, title: string): Announcement {
  return {
    id,
    fingerprint: `fp-${id}`,
    title,
    url: `https://example.sd.gov.cn/${id}.html`,
    sourceId: 'src-jn',
    sourceName: '济南市人社局',
    sourceLayer: 'city',
    city: '济南',
    county: '历下区',
    organization: '济南市测试事业单位',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    publishDate: '2026-12-20',
    regStartAt: '2026-12-20 09:00',
    regEndAt: '2026-12-30 17:00',
    regRawText: '2026-12-20 至 2026-12-30',
    isExtended: false,
    supplements: [],
    altSources: [],
    status: 'open',
    headcount: 5,
    summary: `招聘${major}岗位`,
    firstSeenAt: new Date().toISOString(),
    lastCheckedAt: new Date().toISOString(),
    isRead: true,
    isBookmarked: true,
    isApplied: true,
    userNote: '本人绝密备忘',
    positions: [
      {
        rowIndex: 1,
        positionCode: `P-${id}`,
        sourceName: '附件1',
        unit: '济南市测试事业单位',
        postName: `${major}专技岗`,
        headcount: 2,
        education: '本科及以上',
        major,
        age: '35周岁以下',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '',
        rawText: `${major} 本科及以上`,
      },
    ],
  };
}

test('v2.1 P0-03：URL 来源规范化与跨源密钥强绑定校验', () => {
  assert.equal(normalizeUrlOrigin('https://api.deepseek.com/v1/chat'), 'https://api.deepseek.com');
  assert.equal(isSameUrlOrigin('https://api.deepseek.com/v1', 'https://API.DEEPSEEK.COM/v2'), true);
  assert.equal(isSameUrlOrigin('https://api.deepseek.com/v1', 'https://dashscope.aliyuncs.com/compatible-mode/v1'), false);
  assert.equal(isSameUrlOrigin('https://example.com:8443/v1', 'https://example.com/v1'), false);
  assert.equal(isSameUrlOrigin('http://api.deepseek.com/v1', 'https://api.deepseek.com/v1'), false);
});

test('v2.1 P2-02：今日新出按本机时区精确归属，兼容 UTC 与纯日期', () => {
  const localNoon = new Date(2026, 11, 22, 12, 0, 0);
  const localEarlyMorning = new Date(2026, 11, 22, 0, 30, 0);
  const yesterdayLate = new Date(2026, 11, 21, 23, 30, 0);
  assert.equal(isTimestampLocalToday(localEarlyMorning.toISOString(), localNoon), true);
  assert.equal(isTimestampLocalToday(yesterdayLate.toISOString(), localNoon), false);
  assert.equal(isTimestampLocalToday('2026-12-22 08:15:00', localNoon), true);
  assert.equal(isTimestampLocalToday('2026-12-21 23:59:59', localNoon), false);
});

test('v2.1 P0-01/P1-06：亲友试算强隔离、拒绝回退本人、全局统计按试算计算、已读不清空匹配缓存', async () => {
  const dir = makeTempDir('qilu-v21-trial-');
  const db = new RadarDatabase(path.join(dir, 'radar.db'), SQL_WASM);
  await db.init();

  try {
    const mainProfile: CandidateProfile = {
      ...DEFAULT_CANDIDATE_PROFILE,
      enabled: true,
      education: 'bachelor',
      majors: ['法学'],
      birthYearMonth: '1999-05',
    };
    const trialProfile: CandidateProfile = {
      ...DEFAULT_CANDIDATE_PROFILE,
      enabled: true,
      education: 'master',
      majors: ['计算机科学与技术'],
      birthYearMonth: '2000-03',
    };

    db.saveCandidateProfile(mainProfile);
    const { preset } = db.saveTrialProfile({ label: '表弟-计算机硕', profile: trialProfile });

    const aLaw = makeSampleAnn('ann-law', '法学', '济南法学岗公告');
    const aCs = makeSampleAnn('ann-cs', '计算机科学与技术', '济南计算机岗公告');
    db.upsertAnnouncement(aLaw);
    db.upsertAnnouncement(aCs);
    db.updateUserState('ann-law', { isBookmarked: true, isRead: true, userNote: '本人私密笔记' });
    db.upsertApplicationTracker('ann-law', { stage: 'wait_payment' });

    // 1. 试算投影必须剥离包括 isRead 在内的全部私人字段
    const rawDetail = db.getAnnouncementById('ann-law')!;
    assert.equal(rawDetail.isRead, true);
    const stripped = sanitizeAnnouncementForTrial(rawDetail);
    assert.equal(stripped.isRead, false);
    assert.equal(stripped.isBookmarked, false);
    assert.equal(stripped.userNote, '');
    assert.equal(stripped.trackerStage, null);

    // 2. 试算模式禁止 tab='saved' 泄出本人收藏，且缺失/无效 trialProfileId 必须直接报错绝不回退
    assert.deepEqual(
      db.queryAnnouncements({ tab: 'saved', sessionMode: 'trial', trialProfileId: preset.id }),
      []
    );
    assert.throws(() => db.queryAnnouncements({ tab: 'active', sessionMode: 'trial' }));
    assert.throws(() =>
      db.queryAnnouncements({ tab: 'active', sessionMode: 'trial', trialProfileId: 'deleted-id' })
    );

    // 3. getGlobalFitStats(profileOverride) 必须真正按试算档案计算，不与本人混淆
    const mainFit = db.getGlobalFitStats();
    const trialFit = db.getGlobalFitStats(trialProfile);
    assert.equal(mainFit.totalActive, 2);
    assert.equal(trialFit.totalActive, 2);
    const trialList = db.queryAnnouncements({ tab: 'active', sessionMode: 'trial', trialProfileId: preset.id });
    const csInTrial = trialList.find((x) => x.id === 'ann-cs')!;
    const lawInTrial = trialList.find((x) => x.id === 'ann-law')!;
    assert.equal(csInTrial.listMatchSummary?.eligibilityStatus, 'confirmed_eligible');
    assert.equal(lawInTrial.listMatchSummary?.eligibilityStatus, 'ineligible');
    assert.equal(trialFit.confirmedCount, 1);
    assert.equal(trialFit.ineligibleCount, 1);

    // 4. P1-06：已读更新与 UI 偏好变更不得递增 contentMatchRevision（不清空全库匹配缓存）
    const revBefore = db.getContentMatchRevision();
    db.updateUserState('ann-cs', { isRead: true });
    db.saveUiPreferences({ sidebarCollapsed: true, listPaneWidth: 440 });
    assert.equal(db.getContentMatchRevision(), revBefore);
    // 而修改档案必须递增 contentMatchRevision
    db.saveCandidateProfile({ ...mainProfile, majors: ['会计学'] });
    assert.ok(db.getContentMatchRevision() > revBefore);

    // 5. P2-02：统计口径 savedTabCount 与 activeTrackedCount
    db.upsertApplicationTracker('ann-cs', { stage: 'dropped' });
    const stats = db.getStats([]);
    assert.equal(stats.savedTabCount, 2);
    assert.equal(stats.trackedCount, 2);
    assert.equal(stats.activeTrackedCount, 1);
  } finally {
    await db.flushAndCloseAsync();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.1 P2-04：只读恢复模式下导入个人备份保留损坏原件并恢复可写', async () => {
  const dir = makeTempDir('qilu-v21-recovery-');
  const dbPath = path.join(dir, 'radar.db');
  fs.writeFileSync(dbPath, Buffer.from('NOT_A_VALID_SQLITE_FILE_CORRUPTED_BYTES'));

  const db = new RadarDatabase(dbPath, SQL_WASM);
  await db.init();
  try {
    assert.equal(db.recoveryMode, true);
    assert.equal(db.isWritable(), false);

    const res = db.importPersonalBackup({
      format: 'qilu-radar-personal-backup-v2',
      candidateProfile: {
        ...DEFAULT_CANDIDATE_PROFILE,
        enabled: true,
        education: 'master',
        majors: ['工商管理'],
      },
      trialProfiles: [],
      settings: { favoriteCities: ['济南', '烟台'] },
      trackers: [{ announcementId: 'ann-1', stage: 'preparing', manualSchedule: {}, updatedAt: new Date().toISOString() }],
      savedPositions: [],
      userAnnouncementStates: [],
    });

    assert.equal(res.restoredTrackers, 1);
    assert.equal(db.recoveryMode, false);
    assert.equal(db.isWritable(), true);
    assert.deepEqual(db.getCandidateProfile().majors, ['工商管理']);
    assert.deepEqual(db.getSettings().favoriteCities, ['济南', '烟台']);

    // 原损坏文件必须留证备份
    const files = fs.readdirSync(dir);
    assert.ok(files.some((f) => f.startsWith('radar.db.corrupt-') && f.endsWith('.bak')));
  } finally {
    await db.flushAndCloseAsync();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.1 P2-03：RulesManager 支持运行时热切换维护者轨道', () => {
  const dir = makeTempDir('qilu-v21-rules-');
  try {
    const rm = new RulesManager(dir, BUILTIN_RULES, false);
    assert.equal(rm.getActiveTrack(), 'builtin');
    rm.saveLocalEdit(rm.getSources(), '草稿测试');
    assert.equal(rm.getActiveTrack(), 'maintainer_draft');
    rm.setMaintainerMode(false);
    // 重新以非维护者初始化时仍应隔离草稿，打开后自动切入草稿轨道
    const rm2 = new RulesManager(dir, BUILTIN_RULES, false);
    assert.equal(rm2.getActiveTrack(), 'builtin');
    rm2.setMaintainerMode(true);
    assert.equal(rm2.getActiveTrack(), 'maintainer_draft');
    rm2.setMaintainerMode(false);
    assert.equal(rm2.getActiveTrack(), 'builtin');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.1 最近更新时间回退 source_health、保存巡检元数据与默认刷新模式记忆', async () => {
  const dir = makeTempDir('qilu-v21-lastcrawl-');
  const dbPath = path.join(dir, 'radar.db');
  const db = new RadarDatabase(dbPath, SQL_WASM);
  await db.init();
  try {
    assert.equal(db.getStats([]).lastCrawlAt, null);

    // 兼容历史库：未存 last_crawl_meta 时自动回退取 source_health 最大 lastRunAt
    db.upsertSourceHealth({
      sourceId: 'prov-1',
      lastRunAt: '2026-12-19T13:54:02.127Z',
      lastOkAt: '2026-12-19T13:54:02.127Z',
      status: 'ok',
      httpStatus: 200,
      latencyMs: 320,
      foundCount: 12,
      activeCount: 5,
      errorMessage: null,
      consecutiveFailures: 0,
    });
    assert.equal(db.getStats([]).lastCrawlAt, '2026-12-19T13:54:02.127Z');

    // 保存新一次全量巡检元数据后，stats 展示最新时间与方式
    db.saveLastCrawlMeta({
      finishedAt: '2026-12-22T07:30:00.000Z',
      mode: 'full',
      completedSources: 290,
      successSources: 278,
      totalSources: 290,
      newFound: 6,
    });
    const st = db.getStats([]);
    assert.equal(st.lastCrawlAt, '2026-12-22T07:30:00.000Z');
    assert.equal(st.lastCrawlMode, 'full');
    assert.equal(st.lastCrawlSuccessSources, 278);
    assert.equal(st.lastCrawlNewFound, 6);

    // 记住刷新模式偏好
    db.saveUiPreferences({ refreshMode: 'full' });
    assert.equal(db.getSettings().uiPreferences?.refreshMode, 'full');
  } finally {
    await db.flushAndCloseAsync();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2.1 RollingLogger 安全序列化普通对象不输出 [object Object]', () => {
  const dir = makeTempDir('qilu-v21-logger-');
  try {
    const logger = new RollingLogger(dir, 'test.log');
    logger.error('renderer.gone', { reason: 'killed', exitCode: 1 });
    const lines = logger.readTailLines(5);
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes('[object Object]'));
    assert.ok(lines[0].includes('"reason":"killed"'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
