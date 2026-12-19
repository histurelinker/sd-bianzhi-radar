import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { SHANDONG_REGIONS } from '../shared/shandong-regions';
import { Announcement, CandidateProfile, RulesBundle } from '../shared/types';
import { expandUserMajors, matchMajorRequirement } from '../shared/major-taxonomy';
import {
  DEFAULT_CANDIDATE_PROFILE,
  detectAgeLimitForUser,
  detectMinEducationFromText,
  detectMinTitleFromText,
  detectRequiredCertsDetailed,
  detectRequiredWorkYears,
  evaluateAnnouncementFit,
  isGarbagePositionRow,
} from '../shared/matcher';
import {
  buildNoticeFingerprint,
  classifyEmploymentCategories,
  classifyNoticeStage,
  extractHeadcount,
  inferCityAndCounty,
  isDirectoryIndexUrl,
} from '../main/parser/classifier';
import {
  extractPublishDate,
  extractRegistrationDeadline,
  htmlToStructuredLines,
} from '../main/parser/deadline';
import { addChineseWorkdays, formatDateYmd } from '../main/parser/holidays';
import {
  extractAnnouncementRequirements,
  mergeRequirements,
} from '../main/parser/requirements';
import {
  classifyAttachmentDocumentKind,
  computeTableCoverage,
  extractAttachmentLinks,
  extractHtmlTablesPositions,
  parseExcelBuffer,
} from '../main/parser/attachments';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { compareDotVersions, RulesManager, sha256Buffer } from '../main/rules-manager';
import { signManifestObject } from '../shared/update-crypto';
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
  fetchSignedJsonTieredWithMirrors,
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
    version: '2026.12.25.9',
    changelog: '单元测试热更',
  };
  const raw = JSON.stringify(nextBundle);
  const rawSha = sha256Buffer(raw);
  assert.equal(rawSha.length, 64);
  const applied = mgr.applyVerifiedSignedBundle(raw, {
    sha256: rawSha,
    sequence: 10,
    keyId: 'qilu-root-2026-v1',
  });
  assert.equal(applied.version, '2026.12.25.9');
  assert.notEqual(applied.version, oldVer);

  // 重新实例化验证持久化优先加载更高版本的验签热更规则
  const mgr2 = new RulesManager(tmpDir, builtinPath);
  assert.equal(mgr2.getVersion(), '2026.12.25.9');
  assert.equal(mgr2.getActiveTrack(), 'signed_remote');

  // 维护者本地未签名草稿对普通用户隔离，仅在 allowMaintainerDraft=true 时加载
  const draftRaw = JSON.stringify({ ...nextBundle, version: '2026.12.28.1' });
  mgr2.applyHotBundle(draftRaw);
  const normalUserMgr = new RulesManager(tmpDir, builtinPath, false);
  assert.equal(normalUserMgr.getVersion(), '2026.12.25.9');
  const maintainerMgr = new RulesManager(tmpDir, builtinPath, true);
  assert.equal(maintainerMgr.getVersion(), '2026.12.28.1');
  assert.equal(maintainerMgr.getActiveTrack(), 'maintainer_draft');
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
  const htmlPositions = extractHtmlTablesPositions(sampleHtml);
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

  // 场景 1：jsDelivr 即使 1ms 秒回旧版 v1.1.1，只要实时源可用就绝不被触碰，并取多条实时源中的最高验签版 v1.2.5
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const testKeys = { 'test-k1': pubPem };
  const makeSignedBuf = (version: string, sequence: number) => {
    const base: Record<string, unknown> = {
      manifestVersion: 2,
      version,
      sequence,
      installerFileName: `QiluRadar-${version}.exe`,
      sha256: 'a'.repeat(64),
    };
    const signed = {
      ...base,
      signature: signManifestObject('app_manifest', base, privPem, 'test-k1'),
    };
    return Buffer.from(JSON.stringify(signed), 'utf-8');
  };

  let fallbackTouched = false;
  const res1 = await fetchSignedJsonTieredWithMirrors<{ version: string; sequence: number }>(
    ['https://rt-stale.test/m.json', 'https://rt-latest.test/m.json'],
    ['https://cdn.jsdelivr.net/stale.json'],
    'app_manifest',
    0,
    2000,
    testKeys,
    async (url: string) => {
      if (url.includes('jsdelivr')) {
        fallbackTouched = true;
        return makeSignedBuf('1.1.1', 1);
      }
      if (url.includes('rt-stale')) {
        return makeSignedBuf('1.2.1', 2);
      }
      await new Promise((r) => setTimeout(r, 80));
      return makeSignedBuf('1.2.5', 5);
    }
  );
  assert.equal(fallbackTouched, false);
  assert.equal(res1.data.version, '1.2.5');

  // 场景 2：当所有第一梯队实时源均失败时，自动降级到第二梯队兜底
  const res2 = await fetchSignedJsonTieredWithMirrors<{ version: string; sequence: number }>(
    ['https://rt-down-1.test/m.json', 'https://rt-down-2.test/m.json'],
    ['https://cdn.jsdelivr.net/fallback.json'],
    'app_manifest',
    0,
    1000,
    testKeys,
    async (url: string) => {
      if (url.includes('rt-down')) throw new Error('network error');
      return makeSignedBuf('1.2.0', 3);
    }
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
    assert.equal(fb.target.isHotLoaded, true);
    assert.equal(fb.target.version, '1.2.2');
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

test('v1.2.1 附件深度解析：二维合并单元格、多专业学历分支、打包任职资格拆解与非岗位表精准拒识', () => {
  // 1. HTML rowspan + colspan 合并单元格重建
  const mergedHtml = `
    <table>
      <tr><th>招聘单位</th><th>岗位名称</th><th>人数</th><th>学历要求</th><th>专业要求</th></tr>
      <tr><td rowspan="2">济南市某研究院</td><td>经济分析岗</td><td>2</td><td rowspan="2">硕士研究生及以上</td><td>工商管理、金融学</td></tr>
      <tr><td>产业研究岗</td><td>1</td><td>应用经济学</td></tr>
    </table>
  `;
  const htmlRows = extractHtmlTablesPositions(mergedHtml);
  assert.equal(htmlRows.length, 2);
  assert.equal(htmlRows[1].unit, '济南市某研究院');
  assert.equal(htmlRows[1].education, '硕士研究生及以上');

  // 2. Excel 真实 !merges + 双专业列（本科专业/研究生专业） + 打包任职资格列
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['招聘单位', '岗位名称', '计划数', '学历要求', '本科专业', '研究生专业', '其他条件'],
    ['青岛市属医院', '综合管理岗', '2', '本科及以上', '护理学', '不限专业', '35周岁以下'],
    ['', '财务专员', '1', '', '会计学', '会计学、审计学', '需初级会计证'],
  ]);
  ws['!merges'] = [
    { s: { r: 1, c: 0 }, e: { r: 2, c: 0 } },
    { s: { r: 1, c: 3 }, e: { r: 2, c: 3 } },
  ];
  XLSX.utils.book_append_sheet(wb, ws, '岗位表');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const parsed = parseExcelBuffer(buf, '2026岗位汇总表.xlsx');
  assert.equal(classifyAttachmentDocumentKind('2026岗位汇总表.xlsx', 'xlsx'), 'position_table');
  assert.equal(parsed.positions.length, 2);
  assert.equal(parsed.positions[1].unit, '青岛市属医院');
  assert.equal(parsed.positions[1].education, '本科及以上');
  assert.equal(parsed.positions[0].majorByEducation?.bachelor, '护理学');
  assert.equal(parsed.positions[0].majorByEducation?.master, '不限专业');

  // 3. 国企“任职资格”打包单列自动回填学历/专业/经验
  const wbPacked = XLSX.utils.book_new();
  const wsPacked = XLSX.utils.aoa_to_sheet([
    ['招聘单位', '招聘岗位', '人数', '任职资格'],
    [
      '山东某产投公司',
      '资本运作岗',
      '1',
      '1.学历学位：硕士及以上学历；2.专业：工商管理、金融学等相关专业；3.工作经验：3年及以上投资经验；4.年龄：35周岁以下。',
    ],
  ]);
  XLSX.utils.book_append_sheet(wbPacked, wsPacked, '需求表');
  const packedParsed = parseExcelBuffer(
    XLSX.write(wbPacked, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    '需求汇总表.xlsx'
  );
  assert.equal(packedParsed.positions.length, 1);
  assert.ok(packedParsed.positions[0].education.includes('硕士'));
  assert.ok(packedParsed.positions[0].major.includes('工商管理'));
  assert.ok(packedParsed.positions[0].workExp.includes('3年'));

  // 4. 报名登记表、成绩表、核减表必须被 DocumentKind 明确拒绝（返回 0 岗位行）
  const formWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    formWb,
    XLSX.utils.aoa_to_sheet([
      ['公开招聘报名登记表'],
      ['姓名', '性别', '民族', '出生年月', '身份证号', '毕业院校', '所学专业'],
      ['张三', '男', '汉', '1999-01', '370102199901011234', '山东大学', '工商管理'],
    ]),
    '报名表'
  );
  const formRes = parseExcelBuffer(
    XLSX.write(formWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    '附件2：报名登记表.xlsx'
  );
  assert.equal(classifyAttachmentDocumentKind('附件2：报名登记表.xlsx', 'xlsx'), 'application_form');
  assert.equal(formRes.positions.length, 0);

  const scoreWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    scoreWb,
    XLSX.utils.aoa_to_sheet([
      ['招聘单位', '岗位名称', '准考证号', '笔试成绩', '面试成绩', '总成绩'],
      ['济南某局', '综合岗', '20260001001', '78.5', '84.0', '81.25'],
    ]),
    '成绩单'
  );
  const scoreRes = parseExcelBuffer(
    XLSX.write(scoreWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    '附件：总成绩表.xlsx'
  );
  assert.equal(classifyAttachmentDocumentKind('附件：总成绩表.xlsx', 'xlsx'), 'exam_result');
  assert.equal(scoreRes.positions.length, 0);

  // 5. 覆盖度计算：一份已拆 + 一份失败 => partial
  assert.equal(
    computeTableCoverage(
      [
        { title: '岗位表1.xlsx', url: 'http://a/1.xlsx', ext: 'xlsx', isPositionTable: true, parseStatus: 'parsed', parsedRowCount: 10 },
        { title: '岗位表2.pdf', url: 'http://a/2.pdf', ext: 'pdf', isPositionTable: true, parseStatus: 'unsupported', parsedRowCount: 0 },
      ],
      parsed.positions
    ),
    'partial'
  );
});

test('v1.2.1 公告噪音、公历日期校验与编制性质防否定词反判', () => {
  // 噪音与外省采购精准拦停
  assert.equal(classifyNoticeStage('2026年菏泽市国资委所属事业单位公开选聘工作人员综合成绩公告'), 'post_exam_noise');
  assert.equal(classifyNoticeStage('关于公布青岛市市立医院2026年公开招聘进入面试范围人员名单的公告'), 'post_exam_noise');
  assert.equal(classifyNoticeStage('关于2027年第一批高校毕业生（电工类本科）招聘重新笔试的通知'), 'post_exam_noise');
  assert.equal(classifyNoticeStage('2026年菏泽市国资委所属事业单位公开选聘工作人员选聘计划核减公告'), 'cancel_adjust');
  assert.equal(classifyNoticeStage('洛阳市第一人民医院工会会员生日蛋糕供应商遴选公告'), 'irrelevant');
  assert.equal(classifyNoticeStage('新疆电力交易中心有限公司2027年高校毕业生招聘公告（第一批）'), 'irrelevant');
  assert.equal(classifyNoticeStage('附件1：省属事业单位公开招聘人员岗位汇总表.xlsx'), 'irrelevant');
  assert.equal(classifyNoticeStage('必备！2025年山东事业单位招聘考试特训题库！'), 'irrelevant');

  // 真招聘含“采购/物业”岗位严禁误杀
  assert.equal(classifyNoticeStage('2026年山东某国企采购管理岗公开招聘公告'), 'recruitment');
  assert.equal(classifyNoticeStage('2026年济南某集团物业管理专员招聘简章'), 'recruitment');

  // 否定句与高校名防编制反判
  const nonDisp = classifyEmploymentCategories(
    '2026年山东某省属企业招聘公告',
    '录用后与公司直接签订正式劳动合同，非劳务派遣用工。劳务派遣人员报考须提供原单位同意报考证明。'
  );
  assert.notEqual(nonDisp.primaryCategory, 'contract_dispatch');

  const noBianzhi = classifyEmploymentCategories(
    '2026年某区政务辅助人员招聘公告',
    '本次招聘为编外临聘辅助人员，不纳入事业编制管理，由劳务派遣公司签订合同。'
  );
  assert.equal(noBianzhi.primaryCategory, 'contract_dispatch');
  assert.ok(!noBianzhi.categories.includes('public_official'));

  const upc = classifyEmploymentCategories(
    '中国石油大学（华东）2026年教师和博士后招聘启事',
    '中国石油大学（华东）是教育部直属全国重点大学，现面向海内外诚聘优秀教师。'
  );
  assert.notEqual(upc.primaryCategory, 'soe_direct');

  // 非法公历日期（如 2026-12-60、2026-02-30）绝不入库，自动安全回退到 fallbackNow
  const fallbackDay = new Date('2026-12-15T00:00:00Z');
  assert.equal(extractPublishDate('发布日期：2026-12-60', 'http://example.gov.cn/1.html', fallbackDay), '2026-12-15');
  assert.equal(extractPublishDate('发布日期：2026-02-30', 'http://example.gov.cn/1.html', fallbackDay), '2026-12-15');
  assert.equal(extractPublishDate('发布日期：2026-12-14', 'http://example.gov.cn/1.html', fallbackDay), '2026-12-14');
});

test('v1.2.1 专业有向防串台：空单元格待核、会计/营销分离、括号排除、学历分支与 MOE 复合专业名', () => {
  const mkt = expandUserMajors(['市场营销']);
  const biz = expandUserMajors(['工商管理']);
  const mba = expandUserMajors(['MBA']);
  const lawNon = expandUserMajors(['法律（非法学）']);
  const pharm = expandUserMajors(['药学']);
  const imgMed = expandUserMajors(['医学影像学']);

  // 1. 空白专业列永远 unknown，绝不判 match
  const blankRes = matchMajorRequirement('', biz, true, 'master');
  assert.equal(blankRes.status, 'uncertain');
  assert.equal(blankRes.kind, 'unknown');

  // 2. 市场营销不命中会计类（拆分工商管理类与会计审计类）
  assert.equal(matchMajorRequirement('会计类、审计类', mkt, true, 'master').status, 'mismatch');
  assert.equal(matchMajorRequirement('工商管理类', mkt, true, 'master').status, 'match');

  // 3. MOE 复合名（含“与”）绝不拆碎误命中裸“管理”
  assert.equal(
    matchMajorRequirement('交通工程、交通运输、交通运输规划与管理及相关专业', biz, true, 'master').status,
    'mismatch'
  );
  assert.equal(matchMajorRequirement('海洋经济与管理', biz, true, 'master').status, 'mismatch');
  assert.equal(matchMajorRequirement('管理学、经济学、金融学', biz, true, 'master').status, 'match');

  // 4. 括号排除、法律（非法学）、药学/中药学、影像学/影像技术、MBA
  assert.equal(matchMajorRequirement('工商管理类（不含工商管理）', biz, true, 'master').status, 'mismatch');
  assert.equal(matchMajorRequirement('法律（法学）', lawNon, true, 'master').status, 'mismatch');
  assert.equal(matchMajorRequirement('中药学', pharm, true, 'bachelor').status, 'mismatch');
  assert.equal(matchMajorRequirement('医学影像技术', imgMed, true, 'bachelor').status, 'mismatch');
  assert.equal(matchMajorRequirement('工商管理、企业管理', mba, true, 'master').kind, 'exact');

  // 5. 学历专属专业分支：本科护理学、研究生不限
  const branchText = '本科：护理学；研究生：不限专业';
  assert.equal(matchMajorRequirement(branchText, biz, true, 'master').kind, 'unlimited');
  assert.equal(matchMajorRequirement(branchText, biz, true, 'bachelor').status, 'mismatch');
});

test('v1.2.1 正则深度修复：职称边界、年龄分支、证书否定/二选一、中文经验年限与学历防误判', () => {
  // 职称边界：专技13/12/11与中文数字均不判高/中级；正高级职称判 senior；教授助理不误判；副研究馆员判副高
  assert.equal(detectMinTitleFromText('专技13级', true).minTitle, null);
  assert.equal(detectMinTitleFromText('专技12级', true).minTitle, null);
  assert.equal(detectMinTitleFromText('专技十三级', true).minTitle, null);
  assert.equal(detectMinTitleFromText('正高级职称', false).minTitle, 'senior');
  assert.equal(detectMinTitleFromText('教授助理岗', false).minTitle, null);
  assert.equal(detectMinTitleFromText('具有副研究馆员专业技术资格证', false).minTitle, 'associate_senior');
  assert.equal(detectMinTitleFromText('具有研究馆员资格', false).minTitle, 'senior');

  // 年龄分支隔离：本科35/博士40，本科生上限必须是 35 而非 40
  assert.equal(detectAgeLimitForUser('本科35周岁以下，博士40周岁以下', 'bachelor'), 35);
  assert.equal(detectAgeLimitForUser('本科35周岁以下，博士40周岁以下', 'doctor'), 40);

  // 证书否定/优先/入职后取得均不计入 requiredNow；支持 A或B 二选一
  const certNoReq = detectRequiredCertsDetailed(
    '具有注册会计师(CPA)者优先；不要求教师资格证；入职后一年内取得护士执业证即可。'
  );
  assert.deepEqual(certNoReq.requiredNow, []);
  const certOneOf = detectRequiredCertsDetailed('须持有注册会计师(CPA)或法律职业资格证之一。');
  assert.equal(certOneOf.oneOfGroups.length, 1);
  assert.equal(certOneOf.oneOfGroups[0].length, 2);

  // 工作年限全格式覆盖（含中文数字、长跨度投资经验、无“以上”的3年经历）
  assert.equal(detectRequiredWorkYears('具有3年及以上销售经验'), 3);
  assert.equal(detectRequiredWorkYears('五年以上财务工作经历'), 5);
  assert.equal(detectRequiredWorkYears('具有3年三级医疗机构相关工作经历'), 3);
  assert.equal(
    detectRequiredWorkYears('3年及以上银行、证券、基金、投资机构等相关投资经验'),
    3
  );

  // 正文学历防污染：博士后管理办公室 / 山东医学高等专科学校博士 / 山东高速年龄子句 / 教育学误命中 / 详见招聘计划表
  const postdocAdmin = extractAnnouncementRequirements(
    '2026年某大学博士后管理办公室行政工作人员招聘公告',
    ['招聘条件：具有硕士研究生及以上学历学位，35周岁以下。'],
    false
  );
  assert.equal(postdocAdmin.minEducation, 'master');

  const medCollegePhd = extractAnnouncementRequirements(
    '山东医学高等专科学校2026年第二批公开招聘博士人员公告',
    ['面向海内外公开招聘优秀博士研究生。'],
    false
  );
  assert.equal(medCollegePhd.minEducation, 'doctor');

  const sdhsReq = extractAnnouncementRequirements(
    '2026年山东高速集团有限公司下半年校园招聘公告',
    [
      '（一）普通应届高校毕业生，符合各岗位学历及专业要求。',
      '（四）本科毕业生25周岁及以下，硕士研究生28周岁及以下，博士研究生32周岁及以下。',
    ],
    true
  );
  assert.notEqual(sdhsReq.minEducation, 'doctor');

  const eduNoiseReq = extractAnnouncementRequirements(
    '济南政金投资有限公司公开招聘',
    [
      '应聘人员应提供高等教育阶段学历学位证书、教育部学历证书电子注册备案表及中国高等教育学位在线验证报告。',
      '专业要求详见招聘计划表（附件1），不限专业以岗位表为准。',
    ],
    false
  );
  assert.ok(!eduNoiseReq.majorsMentioned.includes('教育学'));
  assert.equal(eduNoiseReq.unlimitedMajor, false);

  // mergeRequirements 取更低（更宽松）学历
  const mergedReq = mergeRequirements(
    { ...sdhsReq, minEducation: 'doctor', educationText: '限博士' },
    { ...sdhsReq, minEducation: 'bachelor', educationText: '本科及以上' }
  );
  assert.equal(mergedReq.minEducation, 'bachelor');
});

test('v1.2.1 正交多维筛选与多画像矩阵：硕博/大专/有经验/副高/仅排除词全链路验证', () => {
  const masterFresh: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'master',
    professionalTitle: 'none',
    majors: ['工商管理'],
    birthYearMonth: '2000-08',
    gradStatus: 'fresh_grace',
    politicalStatus: 'mass',
    workYears: null,
  };

  const makeAnn = (partial: Partial<Announcement>): Announcement => ({
    id: 'm1',
    fingerprint: '济南::测试',
    title: '2026年山东某单位招聘公告',
    url: 'http://example.gov.cn/m1.html',
    sourceId: 's1',
    sourceName: '测试源',
    sourceLayer: 'provincial',
    city: '济南',
    county: '',
    organization: '测试单位',
    publishDate: '2026-12-14',
    regStartAt: '2026-12-14 09:00',
    regEndAt: '2026-12-28 17:00',
    regRawText: '12月14日至28日',
    status: 'open',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: 5,
    summary: '招5人',
    isExtended: false,
    supplements: [],
    altSources: [],
    positions: [],
    attachments: [],
    enrichmentVersion: 3,
    isBookmarked: false,
    isRead: false,
    isApplied: false,
    userNote: '',
    firstSeenAt: '2026-12-14T00:00:00Z',
    lastCheckedAt: '2026-12-14T00:00:00Z',
    ...partial,
  });

  // 1. 博士1（学历列写“研究生”，其他条件写“博士；...”）必须拦掉硕士
  const phdRowEv = evaluateAnnouncementFit(
    makeAnn({
      positions: [
        {
          rowIndex: 1,
          sourceName: '岗位表.xlsx',
          unit: '济南某院',
          postName: '博士1',
          headcount: 2,
          education: '研究生',
          major: '工商管理',
          age: '40周岁以下',
          gradStatus: '',
          political: '',
          workExp: '',
          other: '博士；具有科研成果',
          rawText: '博士1 研究生 工商管理 博士',
        },
      ],
    }),
    masterFresh
  );
  assert.equal(phdRowEv.displayTier, 'mismatch');

  // 2. 保安 / 校长院长 / 公费师范 / 退役运动员 / 劳务派遣 => 对硕士全部进 low_fit（不谎称硬淘汰）
  for (const title of [
    '淄博市保安服务有限公司招聘公告',
    '校长、院长、系主任、中高层干部招聘',
    '2026年潍坊昌邑市招聘安置退役优秀运动员公告',
    '劳务派遣人员招聘（派遣至某学院）',
    '青岛西海岸新区招聘2027届国家公费师范毕业生公告',
  ]) {
    const ev = evaluateAnnouncementFit(makeAnn({ title }), masterFresh);
    assert.equal(ev.displayTier, 'low_fit', `期望 ${title} 进 low_fit，实际 ${ev.displayTier}`);
  }

  // 3. 大专用户不被挡保安/一线岗；国家电网电工类本科、银行客户经理、科研助理绝不误伤
  const collegeUser: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'college',
    majors: [],
    gradStatus: 'experienced',
    workYears: 3,
  };
  const secForCollege = evaluateAnnouncementFit(
    makeAnn({
      title: '淄博市保安服务有限公司招聘公告',
      requirements: extractAnnouncementRequirements('淄博市保安服务有限公司招聘公告', ['大专及以上学历，专业不限。']),
    }),
    collegeUser
  );
  assert.notEqual(secForCollege.displayTier, 'low_fit');

  const safeRolesEv = evaluateAnnouncementFit(
    makeAnn({
      positions: [
        {
          rowIndex: 1,
          sourceName: '岗位表.xlsx',
          unit: '齐鲁银行',
          postName: '银行客户经理',
          headcount: 5,
          education: '硕士及以上',
          major: '工商管理',
          age: '',
          gradStatus: '',
          political: '',
          workExp: '',
          other: '',
          rawText: '银行客户经理 硕士及以上 工商管理',
        },
      ],
    }),
    masterFresh
  );
  assert.equal(safeRolesEv.displayTier, 'precise');

  // 4. 3年经验岗：应届未填工龄 => low_fit；填写5年工龄 => precise
  const expAnn = makeAnn({
    positions: [
      {
        rowIndex: 1,
        sourceName: '岗位表.xlsx',
        unit: '山东某国企',
        postName: '市场专员',
        headcount: 2,
        education: '硕士及以上',
        major: '工商管理',
        age: '35周岁以下',
        gradStatus: '',
        political: '',
        workExp: '3年及以上销售经验',
        other: '',
        rawText: '市场专员 硕士及以上 工商管理 3年及以上销售经验',
      },
    ],
  });
  assert.equal(evaluateAnnouncementFit(expAnn, masterFresh).displayTier, 'low_fit');
  assert.equal(evaluateAnnouncementFit(expAnn, { ...masterFresh, workYears: 5 }).displayTier, 'precise');

  // 5. 山东高速防公告级误杀 vs 中国海洋大学全表无学历列继承博士门槛
  const sdhsAnn = makeAnn({
    title: '山东高速校园招聘公告',
    requirements: {
      ...extractAnnouncementRequirements('山东高速校园招聘公告', []),
      minEducation: 'doctor',
    },
    positions: [
      {
        rowIndex: 1,
        sourceName: '计划表.xlsx',
        unit: '威海银行',
        postName: '管培生',
        headcount: 5,
        education: '硕士研究生及以上',
        major: '管理学、金融学',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '',
        rawText: '威海银行 管培生 硕士研究生及以上 管理学',
      },
    ],
  });
  assert.equal(evaluateAnnouncementFit(sdhsAnn, masterFresh).displayTier, 'precise');

  const oucAnn = makeAnn({
    title: '中国海洋大学2026年教师招聘启事',
    requirements: {
      ...extractAnnouncementRequirements('中国海洋大学2026年教师招聘启事', []),
      minEducation: 'doctor',
    },
    positions: [
      {
        rowIndex: 1,
        sourceName: '教师简表.xlsx',
        unit: '管理学院',
        postName: '教师岗',
        headcount: 1,
        education: '',
        major: '工商管理',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '',
        rawText: '管理学院 工商管理',
      },
    ],
  });
  assert.equal(evaluateAnnouncementFit(oucAnn, masterFresh).displayTier, 'mismatch');

  // 6. 双向替代：本科 + 副高 通过“博士学位或副高级职称”
  const orTitleAnn = makeAnn({
    title: '某学院高层次人才引进公告',
    requirements: extractAnnouncementRequirements(
      '某学院高层次人才引进公告',
      ['具有博士学位或副高级及以上专业技术职称，不限专业。'],
      false
    ),
  });
  const bachAssoc: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    professionalTitle: 'associate_senior',
    majors: ['工商管理'],
  };
  assert.notEqual(evaluateAnnouncementFit(orTitleAnn, bachAssoc).displayTier, 'mismatch');

  // 7. 拆表覆盖不完整（partial）保护：已拆行全不符时绝不提前判红，保持 pending
  const partialAnn = makeAnn({
    attachments: [
      { title: '表1.xlsx', url: 'http://a/1.xlsx', ext: 'xlsx', isPositionTable: true, parseStatus: 'parsed', parsedRowCount: 1 },
      { title: '表2.pdf', url: 'http://a/2.pdf', ext: 'pdf', isPositionTable: true, parseStatus: 'unsupported', parsedRowCount: 0 },
    ],
    positions: [
      {
        rowIndex: 1,
        sourceName: '表1.xlsx',
        unit: '某医院',
        postName: '临床医师',
        headcount: 2,
        education: '硕士及以上',
        major: '临床医学',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '',
        rawText: '临床医师 硕士及以上 临床医学',
      },
    ],
  });
  assert.equal(evaluateAnnouncementFit(partialAnn, masterFresh).displayTier, 'pending');

  // 8. 仅填排除词未填任何个人资格档案 => pending（绝不判绿）
  const onlyExcludeProfile: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    excludeKeywords: ['劳务派遣'],
  };
  assert.equal(evaluateAnnouncementFit(sdhsAnn, onlyExcludeProfile).displayTier, 'pending');
});

test('v1.2.1 数据库可逆软隐藏、脏数据自愈与岗位表全文搜索', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-v121-db-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const wasmPath = path.resolve(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  const db = new RadarDatabase(dbPath, wasmPath);
  await db.init();

  const baseRow = {
    url: 'http://example.gov.cn/1.html',
    sourceId: 's1',
    sourceName: '测试源',
    sourceLayer: 'city' as const,
    city: '济南',
    county: '',
    organization: '测试单位',
    regStartAt: null,
    regEndAt: null,
    regRawText: '',
    status: 'open' as const,
    categories: ['public_official' as const],
    primaryCategory: 'public_official' as const,
    headcount: 2,
    summary: '测试',
    isExtended: false,
    supplements: [],
    altSources: [],
    isBookmarked: false,
    isRead: false,
    isApplied: false,
    userNote: '',
    firstSeenAt: '2026-12-14T00:00:00Z',
    lastCheckedAt: '2026-12-14T00:00:00Z',
  };

  // 插入 1 条噪音公告 + 1 条已收藏噪音（必须受保护） + 1 条带非法日期与岗位表专业的正常公告
  db.upsertAnnouncement({
    ...baseRow,
    id: 'noise1',
    url: 'http://example.gov.cn/noise1.html',
    fingerprint: '洛阳::蛋糕',
    title: '洛阳市第一人民医院工会会员生日蛋糕供应商遴选公告',
    publishDate: '2026-12-14',
  });
  db.upsertAnnouncement({
    ...baseRow,
    id: 'noise-saved',
    url: 'http://example.gov.cn/noise-saved.html',
    fingerprint: '菏泽::成绩',
    title: '2026年菏泽市国资委所属事业单位公开选聘工作人员综合成绩公告',
    publishDate: '2026-12-14',
    isBookmarked: true,
  });
  db.upsertAnnouncement({
    ...baseRow,
    id: 'good1',
    url: 'http://example.gov.cn/good1.html',
    fingerprint: '济南::正常',
    title: '2026年山东某国企公开招聘公告',
    publishDate: '2026-12-60',
    positions: [
      {
        rowIndex: 1,
        sourceName: '岗位表.xlsx',
        unit: '济南总部',
        postName: '综合管理岗',
        headcount: 2,
        education: '硕士及以上',
        major: '工商管理',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '',
        rawText: '综合管理岗 硕士及以上 工商管理',
      },
    ],
  });

  const hiddenCount = db.cleanupLegacyNoise();
  assert.equal(hiddenCount, 1);

  // noise1 被软隐藏（不物理删除，可从 getAnnouncementById 读到且 isHidden=true），active 列表不可见
  const noiseRow = db.getAnnouncementById('noise1');
  assert.equal(noiseRow?.isHidden, true);
  const activeIds = db.queryAnnouncements({ tab: 'active' }).map((a) => a.id);
  assert.ok(!activeIds.includes('noise1'));
  assert.ok(activeIds.includes('noise-saved'), '用户收藏的记录必须免于软隐藏');
  assert.ok(activeIds.includes('good1'));

  // 非法日期 2026-12-60 已自动修复为合法日期
  const goodRow = db.getAnnouncementById('good1');
  assert.equal(goodRow?.publishDate, '2026-12-14');

  // 搜索岗位表内部专业“工商管理”可命中标题不含该词的公告
  const searchHits = db.queryAnnouncements({ tab: 'active', search: '工商管理' });
  assert.equal(searchHits.length, 1);
  assert.equal(searchHits[0].id, 'good1');

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('v1.2.2 学历筛选全面纠偏：职责防污染回退、空格博士、学位合并、单位简介隔离与脏行过滤', async () => {
  // 1. 空格拆词与“研究生学历，博士学位”必须识别为博士，绝不误判为硕士
  assert.equal(detectMinEducationFromText('博士 研究生').minEdu, 'doctor');
  assert.equal(detectMinEducationFromText('博士研 究生').minEdu, 'doctor');
  assert.equal(detectMinEducationFromText('研究生学历，博士学位').minEdu, 'doctor');
  assert.equal(detectMinEducationFromText('研究生（博士）').minEdu, 'doctor');
  assert.equal(detectMinEducationFromText('硕士研究 生以上').minEdu, 'master');
  assert.equal(detectMinEducationFromText('研究生学历，硕士及以上学位，博士优先').minEdu, 'master');
  assert.equal(detectMinEducationFromText('博士；不限户籍', false).minEdu, 'doctor');
  assert.equal(detectMinEducationFromText('无', true).explicitUnlimited, true);
  assert.equal(detectMinEducationFromText('中专/技校及以上学历', true).belowCollege, true);

  // 2. 真实复现“中国海洋大学2026年教师招聘启事”：全表无学历列，其中体育系 other 含“承担本科和研究生专业课教学”
  //    绝不能破坏公告级 doctor 兜底而把管理学院(工商管理)误推给硕士/本科/大专用户！
  const masterUser: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'master',
    professionalTitle: 'intermediate',
    majors: ['工商管理'],
    birthYearMonth: '2000-08',
    gradStatus: 'fresh_grace',
    politicalStatus: 'mass',
  };
  const oucRealAnn: Announcement = {
    id: 'ouc-real',
    fingerprint: '青岛::中国海洋大学教师招聘',
    title: '中国海洋大学2026年教师招聘启事',
    url: 'https://rsc.ouc.edu.cn/2026/0630/c923a533416/page.htm',
    sourceId: 'univ-ouc',
    sourceName: '中国海洋大学',
    sourceLayer: 'university',
    city: '青岛',
    county: '',
    organization: '中国海洋大学',
    publishDate: '2026-06-30',
    regStartAt: null,
    regEndAt: null,
    regRawText: '长期有效',
    status: 'rolling',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: null,
    summary: '长期招聘',
    isExtended: false,
    supplements: [],
    altSources: [],
    requirements: {
      ...extractAnnouncementRequirements(
        '中国海洋大学2026年教师招聘启事',
        [
          '筑峰人才工程面向理工农医类学科。具有正高级专业技术职务。',
          '预聘青年教师：申请人应取得博士学位，年龄不超过32周岁。',
        ],
        true
      ),
      tableCoverage: 'partial',
    },
    attachments: [
      {
        title: '附件1：2026年教师招聘计划简表.xlsx',
        url: 'https://rsc.ouc.edu.cn/1.xlsx',
        ext: 'xlsx',
        isPositionTable: true,
        parseStatus: 'parsed',
        parsedRowCount: 2,
      },
      {
        title: '附件2：联系方式.xlsx',
        url: 'https://rsc.ouc.edu.cn/2.xlsx',
        ext: 'xlsx',
        isPositionTable: true,
        parseStatus: 'unsupported',
        parsedRowCount: 0,
      },
    ],
    positions: [
      {
        rowIndex: 1,
        sourceName: '附件1：2026年教师招聘计划简表.xlsx',
        unit: '管理学院',
        postName: '英才一',
        headcount: null,
        education: '',
        major: '工商管理',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '按英才工程文件规定',
        rawText: '管理学院 工商管理 英才一',
      },
      {
        rowIndex: 2,
        sourceName: '附件1：2026年教师招聘计划简表.xlsx',
        unit: '基础教学中心（体育系）',
        postName: '教授/副教授/预聘青年教师',
        headcount: null,
        education: '',
        major: '体育学',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '1.承担体育教育训练学本科和研究生专业课教学；2.承担公共体育课教学；',
        rawText: '基础教学中心 体育学 承担体育教育训练学本科和研究生专业课教学',
      },
    ],
    enrichmentVersion: 4,
    isBookmarked: false,
    isRead: false,
    isApplied: false,
    userNote: '',
    firstSeenAt: '2026-12-15T00:00:00Z',
    lastCheckedAt: '2026-12-15T00:00:00Z',
  };
  // 公告级门槛应为博士且不再误标“限正高级职称”
  assert.equal(oucRealAnn.requirements?.minEducation, 'doctor');
  assert.equal(oucRealAnn.requirements?.minTitle, null);
  // 硕士/本科/大专用户必须直接判 mismatch（绝不能进 precise 也不滞留 pending）
  assert.equal(evaluateAnnouncementFit(oucRealAnn, masterUser).displayTier, 'mismatch');
  assert.equal(
    evaluateAnnouncementFit(oucRealAnn, { ...DEFAULT_CANDIDATE_PROFILE, enabled: true, education: 'bachelor' })
      .displayTier,
    'mismatch'
  );
  // 博士用户应能正常匹配
  assert.equal(
    evaluateAnnouncementFit(oucRealAnn, { ...masterUser, education: 'doctor' }).displayTier,
    'precise'
  );

  // 3. 学历列写“研究生” + other 开头为“博士”且后文含“本科阶段需为临床医学专业”必须锁定为博士
  const splitDegAnn: Announcement = {
    ...oucRealAnn,
    id: 'split-deg',
    title: '2026年某医院招聘公告',
    requirements: undefined,
    attachments: [],
    positions: [
      {
        rowIndex: 1,
        sourceName: '岗位表.xlsx',
        unit: '某医院',
        postName: '专业技术岗位',
        headcount: 1,
        education: '研究生',
        major: '工商管理',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '博士；1.本科阶段需为全日制普通高校毕业。',
        rawText: '专业技术岗位 研究生 博士 工商管理',
      },
    ],
  };
  assert.equal(evaluateAnnouncementFit(splitDegAnn, masterUser).displayTier, 'mismatch');
  assert.equal(evaluateAnnouncementFit(splitDegAnn, { ...masterUser, education: 'doctor' }).displayTier, 'precise');

  // 4. 单位简介（医院现有硕士及以上人员/普通本科高校）不污染学历，标题（博士岗位）/（第二批博士）精准识别为博士
  const mchReq = extractAnnouncementRequirements(
    '山东省妇幼保健院 2026年公开招聘博士、高级岗位人员公告',
    [
      '医院现有在职职工1800余人，硕士及以上学位人员600人，其中博士50人，高级职称300人。',
      '177个专科专病门诊。',
      '4.应聘中级岗位年龄应在45周岁以下，高级岗位年龄应在50周岁以下。',
    ],
    false
  );
  assert.equal(mchReq.minEducation, 'doctor');
  assert.equal(mchReq.educationOrTitle, 'associate_senior');

  const sdauReq = extractAnnouncementRequirements(
    '山东农业大学2026年公开招聘人员简章（第二批博士）',
    ['学校现有在校生37941人，其中本科生29501人，博士、硕士研究生8440人。'],
    false
  );
  assert.equal(sdauReq.minEducation, 'doctor');

  // 5. Excel 拆表：合并学历+学位列、过滤重复表头行与跨列公司简介横幅行
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['单位名称', '岗位类别', '学历', '学位', '招聘专业名称', '其他条件'],
    [
      '山东寿比泰山医养管理有限公司成立于2024年4月12日，是泰山医养健康集团旗下全资子公司，注册资本1亿元，致力于打造养老平台。',
      '',
      '',
      '',
      '',
      '',
    ],
    ['单位名称', '岗位类别', '学历', '学位', '招聘专业名称', '其他条件'],
    ['农学院', '专业技术岗位', '研究生', '博士', '作物学', '中共党员'],
  ]);
  ws['!merges'] = [{ s: { r: 1, c: 0 }, e: { r: 1, c: 5 } }];
  XLSX.utils.book_append_sheet(wb, ws, '岗位表');
  const parsed = parseExcelBuffer(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer, '岗位汇总表.xlsx');
  assert.equal(parsed.positions.length, 1);
  assert.equal(parsed.positions[0].unit, '农学院');
  assert.ok(parsed.positions[0].education.includes('博士'));

  // 6. 仅选学历但未标明学历要求的岗位表 => pending，绝不误判 precise
  const noEduAnn: Announcement = {
    ...oucRealAnn,
    id: 'no-edu',
    title: '2026年某区公开招聘工作人员公告',
    requirements: undefined,
    attachments: [],
    positions: [
      {
        rowIndex: 1,
        sourceName: '表.xlsx',
        unit: '某单位',
        postName: '综合岗',
        headcount: 2,
        education: '',
        major: '',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '',
        rawText: '某单位 综合岗 2',
      },
    ],
  };
  assert.equal(
    evaluateAnnouncementFit(noEduAnn, { ...DEFAULT_CANDIDATE_PROFILE, enabled: true, education: 'college' })
      .displayTier,
    'pending'
  );

  // 7. 仅选本科学历（未填职称）面对要求正高级职称岗位 => pending 而非 precise
  const seniorTitleAnn: Announcement = {
    ...noEduAnn,
    positions: [
      {
        rowIndex: 1,
        sourceName: '表.xlsx',
        unit: '某医院',
        postName: '专业技术',
        headcount: 1,
        education: '本科及以上',
        professionalTitle: '正高级',
        major: '临床医学',
        age: '',
        gradStatus: '',
        political: '',
        workExp: '',
        other: '',
        rawText: '专业技术 正高级 本科及以上',
      },
    ],
  };
  assert.equal(
    evaluateAnnouncementFit(seniorTitleAnn, { ...DEFAULT_CANDIDATE_PROFILE, enabled: true, education: 'bachelor' })
      .displayTier,
    'pending'
  );

  // 8. 附件分类拒收同意应聘介绍信/联系方式/报名信息汇总表；脏行与重复块由 DB 自愈清理
  assert.equal(classifyAttachmentDocumentKind('3.同意应聘介绍信.xlsx', 'xlsx'), 'application_form');
  assert.equal(classifyAttachmentDocumentKind('附件2：各学院联系方式.xlsx', 'xlsx'), 'application_form');
  assert.equal(classifyNoticeStage('2026年东昌府区卫生健康事业单位人才引进、公开招聘工作人员报名情况'), 'post_exam_noise');
  assert.equal(classifyNoticeStage('2026年坊子区事业单位公开招聘人员面试资格审查通知'), 'post_exam_noise');
  assert.equal(
    isGarbagePositionRow({
      rowIndex: 1,
      sourceName: 'x',
      unit: '单位名称',
      postName: '岗位类别',
      headcount: null,
      education: '学历',
      major: '招聘专业名称',
      age: '',
      gradStatus: '',
      political: '',
      workExp: '',
      other: '',
      rawText: '',
    }),
    true
  );

  // 9. DB 自愈折叠 3 倍重复追加的岗位表（如 2×3=6 -> 2）
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-v122-db-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const wasmPath = path.resolve(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
  const db = new RadarDatabase(dbPath, wasmPath);
  await db.init();
  const baseTwo = oucRealAnn.positions!;
  db.upsertAnnouncement({
    ...oucRealAnn,
    positions: [...baseTwo, ...baseTwo, ...baseTwo],
  });
  db.cleanupLegacyNoise();
  const healed = db.getAnnouncementById('ouc-real');
  assert.equal(healed?.positions?.length, 2);
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
