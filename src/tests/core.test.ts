import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SHANDONG_REGIONS } from '../shared/shandong-regions';
import { RulesBundle } from '../shared/types';
import {
  buildNoticeFingerprint,
  classifyEmploymentCategories,
  classifyNoticeStage,
  extractHeadcount,
  inferCityAndCounty,
} from '../main/parser/classifier';
import { extractRegistrationDeadline, htmlToStructuredLines } from '../main/parser/deadline';
import { addChineseWorkdays, formatDateYmd } from '../main/parser/holidays';
import { compareDotVersions, RulesManager, sha256Buffer } from '../main/rules-manager';
import { RadarDatabase } from '../main/storage/db';
import { buildMirrorCandidateUrls, evaluateRolloutVisibility } from '../main/updater/hot-updater';

test('行政区划与五层规则库完整性：精准涵盖16地市、136区县、无重名ID', () => {
  assert.equal(SHANDONG_REGIONS.length, 16);
  const totalCounties = SHANDONG_REGIONS.reduce((sum, r) => sum + r.counties.length, 0);
  assert.equal(totalCounties, 136);

  const bundlePath = path.resolve(__dirname, '..', '..', 'resources', 'rules-bundle.json');
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf-8')) as RulesBundle;
  assert.ok(bundle.sources.length >= 280, `期望 >=280 个源，实际 ${bundle.sources.length}`);

  const ids = new Set<string>();
  const countySet = new Set<string>();
  for (const s of bundle.sources) {
    assert.ok(!ids.has(s.id), `重复的站点 ID: ${s.id}`);
    ids.add(s.id);
    assert.ok(/^https?:\/\//.test(s.url), `非法网址: ${s.url}`);
    if (s.layer === 'county') {
      countySet.add(`${s.city}-${s.county}`);
    }
  }
  assert.equal(countySet.size, 136, '规则库必须完整涵盖全部 136 个山东县级行政区');
  assert.ok(bundle.wechatDirectory.length >= 40);
});

test('公告阶段初筛：剔除考后公示噪音，保留招考启动与补充延期公告', () => {
  assert.equal(
    classifyNoticeStage('寿光市2026年卫健系统事业单位公开招聘工作人员拟聘用公示'),
    'post_exam_noise'
  );
  assert.equal(
    classifyNoticeStage('2026年度济南市事业单位笔试成绩查询及资格复审通知'),
    'post_exam_noise'
  );
  assert.equal(
    classifyNoticeStage('关于延长2026年青岛市青年优秀人才引进报名时间的补充公告'),
    'supplement_extend'
  );
  assert.equal(
    classifyNoticeStage('2026年“才聚齐鲁 成就未来”山东钢铁集团有限公司招聘公告'),
    'recruitment'
  );
  assert.equal(
    classifyNoticeStage('山东省人社厅关于部分信息系统停机升级的通告'),
    'irrelevant'
  );
});

test('报名截止日期防误判：免疫年龄截止日期陷阱与HTML标签断行', () => {
  const realGzwHtml = `
    <div>
      <p>8.满足岗位所需的年龄、学历、工作经历等其他条件。年龄、任职及工作年限计算截止日期为2026年11月30日。</p>
      <p><strong>1.报名时间：</strong></p>
      <p>自简章发布之日起至<span>2026年12月20日17:00</span>，以收到线上报名时间为准。</p>
    </div>
  `;
  const lines = htmlToStructuredLines(realGzwHtml);
  const now = new Date('2026-12-14T10:00:00');
  const res = extractRegistrationDeadline(lines, '2026-12-10', now);
  assert.equal(res.regEndAt, '2026-12-20 17:00');
  assert.equal(res.status, 'open');

  // 48 小时内判定为 urgent
  const urgentNow = new Date('2026-12-19T10:00:00');
  const resUrgent = extractRegistrationDeadline(lines, '2026-12-10', urgentNow);
  assert.equal(resUrgent.status, 'urgent');

  // 过期自动判定为 expired
  const expiredNow = new Date('2026-12-21T09:00:00');
  const resExp = extractRegistrationDeadline(lines, '2026-12-10', expiredNow);
  assert.equal(resExp.status, 'expired');
});

test('报名期限：支持标准区间、跨元旦工作日推算、长期招聘与图片公告兜底', () => {
  const now = new Date('2026-12-14T10:00:00');

  const r1 = extractRegistrationDeadline(
    ['网上报名时间：2026年12月16日9:00至12月22日16:00，资格初审时间：12月16日11:00至12月23日16:00。'],
    '2026-12-14',
    now
  );
  assert.equal(r1.regStartAt, '2026-12-16 09:00');
  assert.equal(r1.regEndAt, '2026-12-22 16:00');
  assert.equal(r1.status, 'upcoming');

  // 跨 2027 元旦法定假日（1.1~1.3 放假）5 个工作日推算：12-30(三)起 -> 12-31(1), 1-4(2), 1-5(3), 1-6(4), 1-7(5)
  const wdEnd = addChineseWorkdays('2026-12-30', 5);
  assert.equal(formatDateYmd(wdEnd), '2027-01-07');

  const r2 = extractRegistrationDeadline(
    ['报名时间：自公告发布之日起5个工作日内发送简历至指定邮箱。'],
    '2026-12-30',
    new Date('2026-12-31T10:00:00')
  );
  assert.equal(r2.regEndAt, '2027-01-07 17:00');
  assert.equal(r2.status, 'open');

  const r3 = extractRegistrationDeadline(
    ['本高层次人才岗位常年招聘，招满即止，随时受理报名。'],
    '2026-12-10',
    now
  );
  assert.equal(r3.status, 'rolling');

  const r4 = extractRegistrationDeadline(['详见下方长图公告'], '2026-12-13', now);
  assert.equal(r4.status, 'needs_verify');
});

test('7 类编制性质识别：准确区分山东控制总量备案制、正式事业编、编外派遣、国企与人才引进', () => {
  const c1 = classifyEmploymentCategories(
    '山东大学齐鲁医院2026年度公开招聘工作人员简章',
    '本次招聘岗位均纳入人员控制总量备案制管理，实行同工同酬。'
  );
  assert.equal(c1.primaryCategory, 'control_quota');

  const c2 = classifyEmploymentCategories(
    '济南市某区政务服务中心公开招聘工作人员公告',
    '录用人员与第三方劳务派遣公司签订劳动合同，属于编外聘用辅助人员，不纳入编制。'
  );
  assert.equal(c2.primaryCategory, 'contract_dispatch');

  const c3 = classifyEmploymentCategories(
    '2026年济南市“泉优计划”青年优秀人才引进公告',
    '引进优秀毕业生纳入市属事业单位编制管理，免笔试直接面谈。'
  );
  assert.equal(c3.primaryCategory, 'talent_intro');
  assert.ok(c3.categories.includes('public_official'));

  const c4 = classifyEmploymentCategories(
    '2026年山东高速集团有限公司校园招聘公告',
    '山东高速集团为省属大型国有企业，录用后直接签订正式劳动合同，计划招录120名。'
  );
  assert.equal(c4.primaryCategory, 'soe_direct');
  assert.equal(extractHeadcount('2026年山东高速集团有限公司校园招聘公告', '计划招录120名。'), 120);

  const geo = inferCityAndCounty('2026年青岛西海岸新区公立医院招聘简章', '', '省直');
  assert.equal(geo.city, '青岛');
  assert.equal(geo.county, '黄岛区');

  const fp1 = buildNoticeFingerprint('2026年济南市事业单位公开招聘公告', '济南');
  const fp2 = buildNoticeFingerprint('【转发】关于2026年济南市事业单位公开招聘的通知', '济南');
  assert.equal(fp1, fp2);
});

test('双层热更新：版本号对比、多镜像国内免翻墙线路生成与规则包热替换', () => {
  assert.equal(compareDotVersions('2026.12.14.2', '2026.12.14.1'), 1);
  assert.equal(compareDotVersions('1.1.0', '1.0.9'), 1);
  assert.equal(compareDotVersions('1.0.0', '1.0.0'), 0);

  // 全量升级开关校验：勾选 rolloutAll=true 全员推送；未勾选 rolloutAll=false 仅维护者可见预览
  assert.deepEqual(evaluateRolloutVisibility('1.0.1', '1.0.0', true, false), {
    hasUpdate: true,
    isCanaryPreview: false,
    rolloutAll: true,
  });
  assert.deepEqual(evaluateRolloutVisibility('1.0.1', '1.0.0', false, false), {
    hasUpdate: false,
    isCanaryPreview: false,
    rolloutAll: false,
  });
  assert.deepEqual(evaluateRolloutVisibility('1.0.1', '1.0.0', false, true), {
    hasUpdate: true,
    isCanaryPreview: true,
    rolloutAll: false,
  });

  const mirrors = buildMirrorCandidateUrls(
    'histurelinker/sd-bianzhi-radar',
    'raw',
    'updates/rules-manifest.json',
    'https://mirror.example.com'
  );
  assert.ok(mirrors[0].startsWith('https://mirror.example.com/'));
  assert.ok(mirrors.some((u) => u.includes('cdn.jsdelivr.net')));
  assert.ok(mirrors.some((u) => u.includes('ghfast.top')));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-rules-test-'));
  const builtinPath = path.resolve(__dirname, '..', '..', 'resources', 'rules-bundle.json');
  const mgr = new RulesManager(tmpDir, builtinPath);
  const oldVer = mgr.getVersion();
  const nextBundle = {
    ...mgr.getBundle(),
    version: '2026.12.15.9',
    changelog: '单元测试热更',
  };
  const raw = JSON.stringify(nextBundle);
  assert.equal(sha256Buffer(raw).length, 64);
  const applied = mgr.applyHotBundle(raw);
  assert.equal(applied.version, '2026.12.15.9');
  assert.notEqual(applied.version, oldVer);

  // 重新实例化验证持久化优先加载更高版本的热更规则
  const mgr2 = new RulesManager(tmpDir, builtinPath);
  assert.equal(mgr2.getVersion(), '2026.12.15.9');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('SQLite 本地持久化：写入、筛选排序、收藏笔记与 Excel 导出', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-db-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const wasmPath = path.resolve(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  const db = new RadarDatabase(dbPath, wasmPath);
  await db.init();

  db.upsertAnnouncement({
    id: 'a1',
    fingerprint: '济南::测试1',
    title: '2026年济南市属事业单位公开招聘公告',
    url: 'http://jnhrss.jinan.gov.cn/art/1.html',
    sourceId: 'city-jn-hrss-sydw',
    sourceName: '济南市人社局',
    sourceLayer: 'city',
    city: '济南',
    county: '',
    organization: '济南市人社局',
    publishDate: '2026-12-14',
    regStartAt: '2026-12-14 09:00',
    regEndAt: '2026-12-15 16:00',
    regRawText: '2026年12月14日至15日',
    status: 'urgent',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: 88,
    summary: '招 88 人',
    isExtended: false,
    supplements: [],
    altSources: [],
    isBookmarked: false,
    isRead: false,
    isApplied: false,
    userNote: '',
    firstSeenAt: '2026-12-14T09:00:00.000Z',
    lastCheckedAt: '2026-12-14T09:00:00.000Z',
  });

  db.updateUserState('a1', { isBookmarked: true, isApplied: true, userNote: '计算机专业符合' });
  const list = db.queryAnnouncements({ tab: 'saved', city: '济南' });
  assert.equal(list.length, 1);
  assert.equal(list[0].isBookmarked, true);
  assert.equal(list[0].userNote, '计算机专业符合');

  const xlsxPath = path.join(tmpDir, 'out.xlsx');
  db.exportToExcel(list, xlsxPath);
  assert.ok(fs.existsSync(xlsxPath) && fs.statSync(xlsxPath).size > 1000);

  // 关闭后容错测试：重复关闭或抓取残余写入绝不抛出 Database closed
  db.close();
  db.close();
  db.recalculateAllStatuses();
  db.updateUserState('a1', { isRead: true });
  assert.ok(db.getSettings().updateRepo.length > 0);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
