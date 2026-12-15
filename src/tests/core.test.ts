import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { SHANDONG_REGIONS } from '../shared/shandong-regions';
import { Announcement, CandidateProfile, RulesBundle } from '../shared/types';
import { expandUserMajors, matchMajorRequirement } from '../shared/major-taxonomy';
import { DEFAULT_CANDIDATE_PROFILE, evaluateAnnouncementFit } from '../shared/matcher';
import {
  buildNoticeFingerprint,
  classifyEmploymentCategories,
  classifyNoticeStage,
  extractHeadcount,
  inferCityAndCounty,
  isDirectoryIndexUrl,
} from '../main/parser/classifier';
import { extractRegistrationDeadline, htmlToStructuredLines } from '../main/parser/deadline';
import { addChineseWorkdays, formatDateYmd } from '../main/parser/holidays';
import { extractAnnouncementRequirements } from '../main/parser/requirements';
import {
  extractAttachmentLinks,
  extractHtmlPositionTables,
  parseExcelBuffer,
} from '../main/parser/attachments';
import zlib from 'node:zlib';
import { compareDotVersions, RulesManager, sha256Buffer } from '../main/rules-manager';
import { RadarDatabase } from '../main/storage/db';
import {
  HotAppManager,
  HotAppPatchArchive,
  RUNTIME_COMPAT_VERSION,
} from '../main/updater/hot-app-manager';
import {
  buildManifestMirrorTiers,
  buildMirrorCandidateUrls,
  evaluateRolloutVisibility,
  fetchJsonTieredWithMirrors,
} from '../main/updater/hot-updater';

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

test('专业大类防误杀匹配：具体专业自动兼容所属一级大类、学科门类与不限专业', () => {
  const expanded = expandUserMajors(['软件工程']);
  assert.ok(expanded.categoryTerms.includes('计算机类'));
  assert.ok(expanded.disciplineTerms.includes('工学'));

  assert.equal(matchMajorRequirement('计算机类、电子信息类', expanded, true).status, 'match');
  assert.equal(matchMajorRequirement('080902 软件工程', expanded, true).status, 'match');
  assert.equal(matchMajorRequirement('专业不限', expanded, true).status, 'match');
  assert.equal(matchMajorRequirement('工学门类', expanded, true).status, 'match');
  assert.equal(matchMajorRequirement('临床医学、护理学', expanded, true).status, 'mismatch');
  assert.equal(matchMajorRequirement('详见附件岗位汇总表', expanded, false).status, 'uncertain');
  assert.equal(matchMajorRequirement('符合岗位要求的相关专业', expanded, true).status, 'uncertain');
});

test('正文门槛提取、附件链接识别与 Excel/HTML 岗位表拆解（含双行合并表头与纵向合并单位列）', () => {
  const sampleHtml = `
    <div class="TRS_Editor">
      <p>招聘条件：1.具有大学本科及以上学历，相应学位；2.年龄在35周岁以下，硕士、博士研究生放宽至40周岁；3.限2026届应届毕业生。</p>
      <table>
        <tr><th>招聘单位</th><th>岗位名称</th><th>人数</th><th>学历要求</th><th>专业要求</th><th>其他条件</th></tr>
        <tr><td>济南信息中心</td><td>软件开发岗</td><td>3</td><td>本科及以上</td><td>计算机类</td><td>中共党员优先</td></tr>
        <tr><td></td><td>财务审计岗</td><td>2</td><td>硕士研究生及以上</td><td>会计学、审计学</td><td>需初级会计证</td></tr>
        <tr><td>合计</td><td></td><td>5</td><td></td><td></td><td></td></tr>
      </table>
      <a href="/files/2026岗位汇总表.xlsx">附件1：2026年公开招聘岗位汇总表.xlsx</a>
      <a href="/files/报名登记表.doc">附件2：公开招聘报名登记表.doc</a>
    </div>
  `;
  const lines = htmlToStructuredLines(sampleHtml);
  const htmlPositions = extractHtmlPositionTables(sampleHtml);
  assert.equal(htmlPositions.length, 2);
  assert.equal(htmlPositions[0].postName, '软件开发岗');
  assert.equal(htmlPositions[1].unit, '济南信息中心'); // 自动继承上一行纵向合并单位

  const atts = extractAttachmentLinks(sampleHtml, 'http://jnhrss.jinan.gov.cn/art/1.html');
  assert.equal(atts.length, 2);
  assert.equal(atts[0].isPositionTable, true);
  assert.equal(atts[0].parseStatus, 'pending');
  assert.equal(atts[1].isPositionTable, false);
  assert.equal(atts[1].parseStatus, 'skipped');

  const req = extractAnnouncementRequirements('2026年济南某单位公开招聘公告', lines, true);
  assert.equal(req.minEducation, 'bachelor');
  assert.equal(req.maxAge, 35);
  assert.equal(req.maxAgeMaster, 40);
  assert.equal(req.freshGradOnly, true);
  assert.ok(req.cardBadges.some((b) => b.includes('本科')));

  // 构造带双行合并表头的真实 Excel 缓冲区并测试 parseExcelBuffer
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['2026年公开招聘岗位汇总表'],
    ['招聘单位', '招聘岗位', '计划数', '资格条件', '', ''],
    ['', '', '', '学历要求', '专业要求', '其他要求'],
    ['青岛大数据局', '数据治理岗', '4', '本科及以上', '计算机类、数学类', '35周岁以下'],
    ['', '法务专员', '1', '本科及以上', '法学类', '须取得法律职业资格证'],
    ['合计', '', '5', '', '', ''],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, '岗位表');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const parsed = parseExcelBuffer(buf, '2026岗位表.xlsx');
  assert.equal(parsed.positions.length, 2);
  assert.equal(parsed.positions[0].postName, '数据治理岗');
  assert.equal(parsed.positions[0].major, '计算机类、数学类');
  assert.equal(parsed.positions[1].unit, '青岛大数据局');

  // 端到端个人条件匹配测试
  const profile: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['软件工程'],
    birthYearMonth: '2001-05',
    gradStatus: 'fresh_current',
    gradYear: 2026,
    politicalStatus: 'league',
  };

  const ann: Announcement = {
    id: 't1',
    fingerprint: '青岛::大数据',
    title: '2026年青岛大数据局招聘公告',
    url: 'https://hrss.qingdao.gov.cn/art/1.html',
    sourceId: 'city-qd-hrss',
    sourceName: '青岛人社局',
    sourceLayer: 'city',
    city: '青岛',
    county: '',
    organization: '青岛大数据局',
    publishDate: '2026-12-14',
    regStartAt: '2026-12-14 09:00',
    regEndAt: '2026-12-25 17:00',
    regRawText: '12月14日至25日',
    status: 'open',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: 5,
    summary: '招5人',
    isExtended: false,
    supplements: [],
    altSources: [],
    requirements: req,
    attachments: atts,
    positions: parsed.positions,
    enrichmentVersion: 2,
    isBookmarked: false,
    isRead: false,
    isApplied: false,
    userNote: '',
    firstSeenAt: '2026-12-14T09:00:00Z',
    lastCheckedAt: '2026-12-14T09:00:00Z',
  };

  const ev = evaluateAnnouncementFit(ann, profile, new Date('2026-12-15T10:00:00Z'));
  assert.equal(ev.fitLevel, 'match');
  assert.equal(ev.matchedPositionCount, 1);
  assert.equal(ev.totalPositionCount, 2);

  // 测试仅限博士公告会被本科生准确标红并写出原因
  const phdReq = extractAnnouncementRequirements(
    '青岛大学附属医院2026年公开招聘高层次人才及博士研究生工作人员公告',
    ['招聘对象为具有博士研究生学历学位的高层次人才，年龄45周岁以下。'],
    false
  );
  assert.equal(phdReq.minEducation, 'doctor');
  const phdEv = evaluateAnnouncementFit(
    { ...ann, title: '青大附院博士研究生招聘公告', requirements: phdReq, positions: [], attachments: [] },
    profile
  );
  assert.equal(phdEv.fitLevel, 'mismatch');
  assert.ok(phdEv.failReasons[0].includes('博士'));

  // 测试择业期内往届生面对限应届公告绝不误杀（标 maybe 提醒核对）
  const graceEv = evaluateAnnouncementFit(ann, { ...profile, gradStatus: 'fresh_grace' });
  assert.notEqual(graceEv.fitLevel, 'mismatch');
});

test('旧帖防复活修复、非招聘噪音清理与双工作表 Excel 导出', async () => {
  // 噪音拦截验证
  assert.equal(
    classifyNoticeStage('“向蓝向新向未来”2026年青岛国企春季招聘会成功举办'),
    'irrelevant'
  );
  assert.equal(
    classifyNoticeStage('关于遴选第十五届山东省师范类高校学生从业技能大赛承办单位的通知'),
    'irrelevant'
  );
  assert.equal(
    classifyNoticeStage('关于加强社区工作者、村干部失业保险管理服务的通知'),
    'irrelevant'
  );
  assert.equal(isDirectoryIndexUrl('http://jnhrss.jinan.gov.cn/col/col18625/index.html'), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-v11-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const wasmPath = path.resolve(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  const db = new RadarDatabase(dbPath, wasmPath);
  await db.init();

  // 插入一条 2025 年超 90 天且已过期的旧公告，验证 recalculateAllStatuses 绝不会将其复活成 needs_verify
  db.upsertAnnouncement({
    id: 'old90',
    fingerprint: '省直::旧帖',
    title: '2025年度山东省博士后招聘简章',
    url: 'http://hrss.shandong.gov.cn/articles/202501/old.shtml',
    sourceId: 'prov-hrss-notice',
    sourceName: '省人社厅',
    sourceLayer: 'provincial',
    city: '省直',
    county: '',
    organization: '省人社厅',
    publishDate: '2025-01-17',
    regStartAt: null,
    regEndAt: null,
    regRawText: '发布于 2025-01-17（已超90天且未标长期有效）',
    status: 'expired',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: null,
    summary: '旧帖',
    isExtended: false,
    supplements: [],
    altSources: [],
    isBookmarked: false,
    isRead: false,
    isApplied: false,
    userNote: '',
    firstSeenAt: '2025-01-17T00:00:00Z',
    lastCheckedAt: '2026-12-14T00:00:00Z',
  });

  // 插入一条在报带岗位表的公告并保存个人档案
  db.saveCandidateProfile({
    enabled: true,
    education: 'bachelor',
    majors: ['软件工程'],
    birthYearMonth: '2000-01',
    gradStatus: 'experienced',
    politicalStatus: 'mass',
  });

  db.upsertAnnouncement({
    id: 'active1',
    fingerprint: '济南::软件测试',
    title: '2026年济南市属事业单位招聘公告',
    url: 'http://jnhrss.jinan.gov.cn/art/active1.html',
    sourceId: 'city-jn-hrss-sydw',
    sourceName: '济南人社局',
    sourceLayer: 'city',
    city: '济南',
    county: '',
    organization: '济南大数据局',
    publishDate: '2026-12-14',
    regStartAt: '2026-12-14 09:00',
    regEndAt: '2026-12-28 17:00',
    regRawText: '12月14日至28日',
    status: 'open',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: 3,
    summary: '招3人',
    isExtended: false,
    supplements: [],
    altSources: [],
    positions: [
      {
        rowIndex: 1,
        sourceName: '岗位表.xlsx',
        unit: '济南大数据局',
        postName: '系统开发岗',
        headcount: 3,
        education: '本科及以上',
        major: '计算机类',
        age: '35周岁以下',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '',
        rawText: '济南大数据局 系统开发岗 本科及以上 计算机类',
      },
    ],
    enrichmentVersion: 2,
    isBookmarked: false,
    isRead: false,
    isApplied: false,
    userNote: '',
    firstSeenAt: '2026-12-14T00:00:00Z',
    lastCheckedAt: '2026-12-14T00:00:00Z',
  });

  db.recalculateAllStatuses(new Date('2026-12-15T00:00:00Z'));
  const oldAfter = db.getAnnouncementById('old90');
  assert.equal(oldAfter?.status, 'expired', '超90天旧帖绝不能复活为 needs_verify');

  // 验证双工作表 Excel 导出
  const outXlsx = path.join(tmpDir, 'export-v11.xlsx');
  db.exportToExcel(db.queryAnnouncements({ tab: 'active' }), outXlsx);
  const wbRead = XLSX.readFile(outXlsx);
  assert.ok(wbRead.SheetNames.includes('山东在报编制岗位'));
  assert.ok(wbRead.SheetNames.includes('匹配岗位明细表'));

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('个人职称筛选：精准挡掉正高/副高/中级岗位，兼容“博士或副高”替代与年龄放宽防误伤', () => {
  // 1. 构造带“岗位等级”列的高校/医院真实样式 Excel
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['招聘单位', '岗位名称', '岗位等级', '人数', '学历要求', '专业要求', '其他条件'],
    ['山东某大学', '学科带头人', '正高级', '1', '本科及以上', '计算机类', '50周岁以下'],
    ['山东某医院', '临床骨干', '副高级', '2', '本科及以上', '计算机类', '45周岁以下'],
    ['山东某医院', '信息科干事', '初级', '3', '本科及以上', '计算机类', '35周岁以下'],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, '岗位表');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const parsed = parseExcelBuffer(buf, '医院岗位表.xlsx');
  assert.equal(parsed.positions.length, 3);
  assert.equal(parsed.positions[0].professionalTitle, '正高级');
  assert.equal(parsed.positions[1].professionalTitle, '副高级');

  const baseAnn: Announcement = {
    id: 'title-test-1',
    fingerprint: '济南::职称测试',
    title: '2026年山东某单位公开招聘公告',
    url: 'http://example.gov.cn/1.html',
    sourceId: 's1',
    sourceName: '测试源',
    sourceLayer: 'hospital',
    city: '济南',
    county: '',
    organization: '山东某医院',
    publishDate: '2026-12-15',
    regStartAt: '2026-12-15 09:00',
    regEndAt: '2026-12-28 17:00',
    regRawText: '12月15日至28日',
    status: 'open',
    categories: ['control_quota'],
    primaryCategory: 'control_quota',
    headcount: 6,
    summary: '招6人',
    isExtended: false,
    supplements: [],
    altSources: [],
    positions: parsed.positions,
    enrichmentVersion: 2,
    isBookmarked: false,
    isRead: false,
    isApplied: false,
    userNote: '',
    firstSeenAt: '2026-12-15T00:00:00Z',
    lastCheckedAt: '2026-12-15T00:00:00Z',
  };

  // 无职称本科生：正高、副高两岗被精准淘汰，入门级“初级岗位”保留可报（1 个匹配，2 个淘汰）
  const noTitleUser: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    professionalTitle: 'none',
    majors: ['软件工程'],
    birthYearMonth: '1999-05',
  };
  const evNoTitle = evaluateAnnouncementFit(baseAnn, noTitleUser, new Date('2026-12-15T10:00:00Z'));
  assert.equal(evNoTitle.fitLevel, 'match');
  assert.equal(evNoTitle.matchedPositionCount, 1);
  assert.equal(evNoTitle.positionResults.filter((r) => r.fit === 'mismatch').length, 2);

  // 副高职称用户：可报副高岗 + 初级岗（2个），正高岗被淘汰（1个）
  const assocUser: CandidateProfile = { ...noTitleUser, professionalTitle: 'associate_senior' };
  const evAssoc = evaluateAnnouncementFit(baseAnn, assocUser, new Date('2026-12-15T10:00:00Z'));
  assert.equal(evAssoc.fitLevel, 'match');
  assert.equal(evAssoc.matchedPositionCount, 2);

  // 2. “博士学位或副高级以上职称”二选一条款防误杀：博士无职称照样可报，本科无职称被过滤
  const orReq = extractAnnouncementRequirements(
    '2026年某学院高层次人才引进公告',
    ['引进条件：具有博士研究生学历学位或副高级及以上专业技术职称，年龄在45周岁以下。'],
    false
  );
  assert.equal(orReq.minTitle, 'associate_senior');
  assert.equal(orReq.titleOrEducation, 'doctor');

  const phdNoTitleEv = evaluateAnnouncementFit(
    { ...baseAnn, positions: [], requirements: orReq },
    { ...noTitleUser, education: 'doctor', majors: [] }
  );
  assert.notEqual(phdNoTitleEv.fitLevel, 'mismatch');

  const bachelorNoTitleEv = evaluateAnnouncementFit(
    { ...baseAnn, positions: [], requirements: orReq },
    { ...noTitleUser, education: 'bachelor', majors: [] }
  );
  assert.equal(bachelorNoTitleEv.fitLevel, 'mismatch');

  // 3. “副高级职称年龄放宽至45周岁”绝不误判为必选副高职称
  const relaxReq = extractAnnouncementRequirements(
    '2026年济南某事业单位招聘工作人员公告',
    ['招聘条件：具有大学本科及以上学历，年龄在35周岁以下，具有副高级职称者年龄可放宽至45周岁。'],
    false
  );
  assert.equal(relaxReq.minTitle, null);
  assert.equal(relaxReq.maxAge, 35);
  assert.equal(relaxReq.maxAgeAssociateSenior, 45);
});

test('分层无缓存查版选路：彻底隔离旧缓存 jsDelivr，多实时源取最高版本，全挂时才降级兜底', async () => {
  const tiers = buildManifestMirrorTiers(
    'histurelinker/sd-bianzhi-radar',
    'updates/app-manifest.json',
    '',
    'app-manifest.json'
  );
  assert.ok(tiers.realtimeUrls.length >= 4);
  assert.ok(
    tiers.realtimeUrls.every((u) => !u.includes('jsdelivr.net')),
    '第一梯队实时线路严禁混入带长缓存的 jsDelivr'
  );
  assert.ok(tiers.fallbackUrls.some((u) => u.includes('cdn.jsdelivr.net')));

  // 场景 1：jsDelivr 即使 1ms 秒回旧版 v1.1.1，只要实时源可用就绝不被触碰，并取多条实时源中的最高版 v1.2.5
  let fallbackTouched = false;
  const res1 = await fetchJsonTieredWithMirrors<{ version: string; publishedAt?: string }>(
    ['https://rt-stale.test/m.json', 'https://rt-latest.test/m.json'],
    ['https://cdn.jsdelivr.net/stale.json'],
    2000,
    async (url) => {
      if (url.includes('jsdelivr')) {
        fallbackTouched = true;
        return { version: '1.1.1' };
      }
      if (url.includes('rt-stale')) {
        return { version: '1.2.1' };
      }
      await new Promise((r) => setTimeout(r, 80));
      return { version: '1.2.5' };
    },
    300
  );
  assert.equal(fallbackTouched, false);
  assert.equal(res1.data.version, '1.2.5');

  // 场景 2：当所有第一梯队实时源均失败时，自动降级到第二梯队兜底
  const res2 = await fetchJsonTieredWithMirrors<{ version: string }>(
    ['https://rt-down-1.test/m.json', 'https://rt-down-2.test/m.json'],
    ['https://cdn.jsdelivr.net/fallback.json'],
    1000,
    async (url) => {
      if (url.includes('rt-down')) throw new Error('network error');
      return { version: '1.2.0' };
    },
    100
  );
  assert.equal(res2.data.version, '1.2.0');
});

test('三层轻量热更管理器：校验解包、路径穿越拦截、崩溃2次自动拉黑回滚与大版本覆盖清理', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-hotapp-test-'));
  const shellDir = path.join(tmpDir, 'shell');
  const builtinRules = path.resolve(__dirname, '..', '..', 'resources', 'rules-bundle.json');
  fs.mkdirSync(shellDir, { recursive: true });

  const makeGzPatch = (
    ver: string,
    compat = RUNTIME_COMPAT_VERSION,
    extraFiles?: Record<string, { encoding: 'utf8' | 'base64'; content: string }>
  ): { buf: Buffer; sha: string } => {
    const archive: HotAppPatchArchive = {
      format: 'radar-hot-patch-v1',
      version: ver,
      runtimeCompat: compat,
      builtAt: new Date().toISOString(),
      rulesVersion: '2026.12.15.9',
      files: {
        'dist-electron/main/app-main.js': { encoding: 'utf8', content: 'exports.startRadarApp = () => {};' },
        'dist-electron/preload/index.js': { encoding: 'utf8', content: '// preload' },
        'dist-renderer/index.html': { encoding: 'utf8', content: '<html><body>ok</body></html>' },
        'resources/rules-bundle.json': { encoding: 'utf8', content: fs.readFileSync(builtinRules, 'utf-8') },
        ...(extraFiles || {}),
      },
    };
    const buf = zlib.gzipSync(Buffer.from(JSON.stringify(archive), 'utf-8'), { level: 9 });
    return { buf, sha: sha256Buffer(buf) };
  };

  try {
    const userData = path.join(tmpDir, 'userdata');
    const mgr = new HotAppManager(userData, '1.2.0', RUNTIME_COMPAT_VERSION);

    // 1. 校验失败、底座不兼容、路径穿越必须全部被拒绝
    const badPatch = makeGzPatch('1.2.1');
    assert.throws(() => mgr.stagePatchArchive(badPatch.buf, '0000deadbeef', '1.2.1'));

    const incompatPatch = makeGzPatch('1.2.1', RUNTIME_COMPAT_VERSION + 1);
    assert.throws(() => mgr.stagePatchArchive(incompatPatch.buf, incompatPatch.sha, '1.2.1'));

    const traversalPatch = makeGzPatch('1.2.1', RUNTIME_COMPAT_VERSION, {
      '../escape.js': { encoding: 'utf8', content: 'bad' },
    });
    assert.throws(() => mgr.stagePatchArchive(traversalPatch.buf, traversalPatch.sha, '1.2.1'));

    // 2. 正常解包预置 v1.2.1，模拟连续 2 次启动均未确认健康 -> 第 3 次自动拉黑并回退内置版 1.2.0
    const p121 = makeGzPatch('1.2.1');
    mgr.stagePatchArchive(p121.buf, p121.sha, '1.2.1');
    assert.equal(mgr.getStagedPendingVersion(), '1.2.1');

    const boot1 = mgr.resolveBootTarget(shellDir, builtinRules);
    assert.equal(boot1.isHotLoaded, true);
    assert.equal(boot1.version, '1.2.1');
    assert.equal(boot1.isTrial, true);

    const boot2 = mgr.resolveBootTarget(shellDir, builtinRules);
    assert.equal(boot2.isHotLoaded, true);
    assert.equal(boot2.version, '1.2.1');

    const boot3 = mgr.resolveBootTarget(shellDir, builtinRules);
    assert.equal(boot3.isHotLoaded, false);
    assert.equal(boot3.version, '1.2.0');
    assert.equal(mgr.isBadVersion('1.2.1'), true);

    // 3. 预置 v1.2.2 并正常确认健康转正
    const p122 = makeGzPatch('1.2.2');
    mgr.stagePatchArchive(p122.buf, p122.sha, '1.2.2');
    const boot122 = mgr.resolveBootTarget(shellDir, builtinRules);
    assert.equal(boot122.version, '1.2.2');
    mgr.confirmBootHealthy('1.2.2', true);
    assert.equal(mgr.readState().activeVersion, '1.2.2');
    assert.equal(mgr.readState().lastGoodVersion, '1.2.2');

    // 4. 再预置 v1.2.3，模拟启动同步抛错 -> 立即回滚到上一个稳定热更版 v1.2.2
    const p123 = makeGzPatch('1.2.3');
    mgr.stagePatchArchive(p123.buf, p123.sha, '1.2.3');
    const boot123 = mgr.resolveBootTarget(shellDir, builtinRules);
    assert.equal(boot123.version, '1.2.3');
    const fb = mgr.markFailedAndGetFallback('1.2.3', shellDir, builtinRules);
    assert.equal(fb.isHotLoaded, true);
    assert.equal(fb.version, '1.2.2');
    assert.equal(mgr.isBadVersion('1.2.3'), true);

    // 5. 当用户安装更新的完整安装包 v1.3.0 时，自动淘汰旧热更 v1.2.2 并启用内置 v1.3.0
    const mgr130 = new HotAppManager(userData, '1.3.0', RUNTIME_COMPAT_VERSION);
    const boot130 = mgr130.resolveBootTarget(shellDir, builtinRules);
    assert.equal(boot130.isHotLoaded, false);
    assert.equal(boot130.version, '1.3.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
