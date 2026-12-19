import assert from 'node:assert/strict';
import test from 'node:test';
import { Announcement, CandidateProfile, PositionRow } from '../shared/types';
import {
  DEFAULT_CANDIDATE_PROFILE,
  evaluateAnnouncementFit,
} from '../shared/matcher';
import { extractAnnouncementRequirements } from '../main/parser/requirements';

function makeBaseAnnouncement(overrides: Partial<Announcement> = {}): Announcement {
  return {
    id: 'm-1',
    fingerprint: 'fp-m-1',
    title: '2026年山东省某事业单位公开招聘工作人员公告',
    url: 'https://hrss.shandong.gov.cn/m1.html',
    sourceId: 'prov-1',
    sourceName: '山东省人社厅',
    sourceLayer: 'provincial',
    city: '济南',
    county: '',
    organization: '省属某单位',
    publishDate: '2026-12-10',
    regStartAt: '2026-12-10 09:00',
    regEndAt: '2026-12-28 17:00',
    regRawText: '2026年12月10日-12月28日',
    status: 'open',
    categories: ['public_official'],
    primaryCategory: 'public_official',
    headcount: 10,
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

function makePos(overrides: Partial<PositionRow> = {}): PositionRow {
  return {
    rowIndex: 1,
    sourceName: '岗位表.xlsx',
    unit: '省直某处',
    postName: '综合业务岗',
    headcount: 2,
    education: '本科及以上',
    major: '计算机类',
    age: '35周岁以下',
    gradStatus: '',
    political: '',
    workExp: '',
    other: '',
    rawText: '',
    ...overrides,
  };
}

test('B07 主列表可见性与确定性解耦：高度匹配 vs 可能符合·需自查(softReminders) vs 信息未完整 vs 不符', () => {
  const user: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    fullTime: true,
    hasDegree: true,
    majors: ['计算机科学与技术'],
    birthYearMonth: '1998-06',
    politicalStatus: 'cpc_unconfirmed',
    gradStatus: 'experienced',
    workYears: 3,
  };

  // 1. 全维度明确通过 -> confirmed_eligible
  const ann1 = makeBaseAnnouncement({
    positions: [makePos({ education: '本科及以上', major: '计算机类', age: '35周岁以下' })],
  });
  const ev1 = evaluateAnnouncementFit(ann1, user);
  assert.equal(ev1.eligibilityStatus, 'confirmed_eligible');
  assert.equal(ev1.topMatchedPositions?.[0]?.postName, '综合业务岗');

  // 2. 硬条件符合，但含四六级/户籍/政治面貌未区分正式预备等软性提示 -> likely_eligible_check + softReminders
  const ann2 = makeBaseAnnouncement({
    positions: [
      makePos({
        education: '本科及以上',
        major: '计算机类',
        political: '中共正式党员',
        other: '通过大学英语六级(CET-6)',
      }),
    ],
  });
  const ev2 = evaluateAnnouncementFit(ann2, user);
  assert.equal(ev2.eligibilityStatus, 'likely_eligible_check');
  assert.ok((ev2.softReminders || []).length >= 1, '应输出至少一条结构化软性自查提醒');

  // 3. 专业不符 -> ineligible
  const ann3 = makeBaseAnnouncement({
    positions: [makePos({ major: '临床医学', education: '本科及以上' })],
  });
  const ev3 = evaluateAnnouncementFit(ann3, user);
  assert.equal(ev3.eligibilityStatus, 'ineligible');

  // 4. 岗位表超限截断(truncated)且当前可见行不符 -> 绝不误判 ineligible，保持 needs_manual_review
  const ann4 = makeBaseAnnouncement({
    requirements: {
      ...extractAnnouncementRequirements('招考公告', []),
      tableCoverage: 'truncated',
    },
    positions: [makePos({ major: '临床医学' })],
  });
  const ev4 = evaluateAnnouncementFit(ann4, user);
  assert.equal(ev4.eligibilityStatus, 'needs_manual_review');
});

test('H02 作用域隔离：公告中“部分博士岗需45岁以下/部分岗位限党员”绝不污染40行岗位表的普通岗', () => {
  const bodyLines = [
    '二、应聘基本条件',
    '1.具有中华人民共和国国籍，年龄在18周岁以上、35周岁以下。',
    '2.招聘岗位中，部分高层次人才岗位要求博士研究生学历，部分党建综合岗位要求中共党员。',
  ];
  const req = extractAnnouncementRequirements('2026年济南市市属事业单位公开招聘简章', bodyLines);
  assert.equal(req.scopeMap?.minEducation, 'partial_position_hint');
  assert.equal(req.scopeMap?.political, 'partial_position_hint');

  // 构造 40 行岗位表：第 1 行是普通本科不限党员岗，其余 39 行是博士岗
  const rows: PositionRow[] = [
    makePos({ rowIndex: 1, postName: '综合信息岗', education: '本科及以上', major: '计算机类', political: '' }),
    ...Array.from({ length: 39 }, (_, i) =>
      makePos({
        rowIndex: i + 2,
        postName: `科研岗${i + 1}`,
        education: '博士研究生',
        major: '物理学',
        political: '中共党员',
      })
    ),
  ];

  const bachelorUser: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['计算机科学与技术'],
    politicalStatus: 'mass',
    birthYearMonth: '1999-05',
  };

  const ev = evaluateAnnouncementFit(
    makeBaseAnnouncement({ requirements: req, positions: rows }),
    bachelorUser
  );
  assert.equal(ev.matchedPositionCount, 1, '第 1 行本科群众岗绝不能被公告中 partial 博士/党员要求误杀');
  assert.equal(ev.eligibilityStatus, 'confirmed_eligible');
});

test('H03 多学历跨专业匹配（本科计算机 + 硕士工商管理）：可同时命中本科计算机岗与硕士工商管理岗', () => {
  const crossMajorUser: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'master',
    fullTime: true,
    hasDegree: true,
    majors: ['工商管理'],
    birthYearMonth: '1997-04',
    priorEducations: [
      {
        level: 'bachelor',
        major: '计算机科学与技术',
        fullTime: true,
        hasDegree: true,
        gradYear: 2019,
      },
    ],
  };

  const ann = makeBaseAnnouncement({
    positions: [
      makePos({ rowIndex: 1, postName: '信息化专员', education: '本科及以上', major: '计算机类' }),
      makePos({ rowIndex: 2, postName: '企业运营岗', education: '硕士及以上', major: '工商管理' }),
      makePos({ rowIndex: 3, postName: 'AI算法研发岗', education: '硕士及以上', major: '计算机类' }),
    ],
  });

  const ev = evaluateAnnouncementFit(ann, crossMajorUser);
  // 岗位 1（本科计算机类）用本科学历段匹配成功；岗位 2（硕士工商管理）用硕士学历段匹配成功；
  // 岗位 3（硕士+计算机类）不能跨学历把本科计算机和硕士学位拼在一起作弊！
  const statuses = ev.positionResults.map((r) => r.eligibilityStatus);
  assert.equal(statuses[0], 'confirmed_eligible');
  assert.equal(statuses[1], 'confirmed_eligible');
  assert.equal(statuses[2], 'ineligible', '禁止用本科专业 + 硕士学历拼凑满足“硕士及以上+计算机类”');
});

test('H04 山东五档年龄口径、博士放宽条件守卫、独立性别列与显式缺失证书精准拦截', () => {
  // 1. 精确出生日期红线（1988年1月1日以后出生）
  const reqBirth = extractAnnouncementRequirements('2026年省直招考', [
    '年龄在18周岁以上、38周岁以下（1988年1月1日以后出生）。',
  ]);
  assert.equal(reqBirth.minAge, 18);
  assert.equal(reqBirth.birthDateAfter, '1988-01-01');

  const user1987: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['计算机科学与技术'],
    birthYearMonth: '1987-10',
  };
  const evOld = evaluateAnnouncementFit(
    makeBaseAnnouncement({ requirements: reqBirth, positions: [makePos({ age: '' })] }),
    user1987
  );
  assert.equal(evOld.eligibilityStatus, 'ineligible');

  // 2. 独立性别列拦截
  const maleUser: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['计算机科学与技术'],
    gender: 'male',
    birthYearMonth: '1998-01',
  };
  const evGender = evaluateAnnouncementFit(
    makeBaseAnnouncement({ positions: [makePos({ gender: '女' })] }),
    maleUser
  );
  assert.equal(evGender.eligibilityStatus, 'ineligible');

  // 3. 显式标注“未持有该证书”立即硬拦截
  const userMissingCert: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['法学'],
    birthYearMonth: '1998-01',
    explicitMissingCerts: ['法律职业资格证'],
  };
  const evCert = evaluateAnnouncementFit(
    makeBaseAnnouncement({
      positions: [makePos({ major: '法学', other: '须取得国家统一法律职业资格证书（A证）' })],
    }),
    userMissingCert
  );
  assert.equal(evCert.eligibilityStatus, 'ineligible');

  // 4. 服务期年限不误当工作经验要求（“最低服务年限5年”不应挡住0年应届生）
  const freshUser: CandidateProfile = {
    ...DEFAULT_CANDIDATE_PROFILE,
    enabled: true,
    education: 'bachelor',
    majors: ['计算机科学与技术'],
    birthYearMonth: '2003-06',
    gradStatus: 'fresh_current',
    workYears: 0,
  };
  const evService = evaluateAnnouncementFit(
    makeBaseAnnouncement({
      positions: [makePos({ other: '录用后须签订聘用合同，最低服务年限5年（含试用期）' })],
    }),
    freshUser
  );
  assert.notEqual(evService.eligibilityStatus, 'ineligible');
});
