import { EmploymentCategory, SourceConfig } from '../../shared/types';
import { SHANDONG_REGIONS } from '../../shared/shandong-regions';

export type NoticeStage = 'recruitment' | 'supplement_extend' | 'cancel_adjust' | 'post_exam_noise' | 'irrelevant';

// 强考后流程噪音词（实测占政府招考栏目约 70%）
const POST_EXAM_NOISE_RE =
  /(拟聘用|拟录用|拟进入|拟确定|公示名单|成绩公示|笔试成绩|面试成绩|总成绩|考试成绩|体检通知|体检公告|考察公告|考察体检|资格复审|面试通知|面试公告|面试方案|准考证打印|笔试通知|笔试公告|递补人员|递补进入|递补体检|递补公告|岗位表下载说明|放弃考察|政审通知|录用公示|聘用公示|入围面试|技能测试成绩|人才公示|公示[（(][一二三四五六七八九十\d]+[）)]$)/;

// 补充 / 延长报名时间公告
const SUPPLEMENT_EXTEND_RE =
  /(延长.{0,8}报名|报名时间延长|延期报名|推迟报名|补充公告|补充通知|更正公告|调整.{0,10}招聘|变更.{0,8}报名|二次报名|补报公告)/;

// 取消 / 核减岗位公告
const CANCEL_ADJUST_RE = /(取消.{0,8}岗位|核减.{0,8}岗位|取消、核减|岗位核减|岗位取消)/;

// 真正招考/招聘启动词
const RECRUIT_TRIGGER_RE =
  /(招聘|招考|招录|引才|人才引进|优才|选聘|选调|遴选|诚聘|纳才|校园招聘|社会招聘|公开招聘|专场招聘|博士后招收|面向社会|面向高校|急需紧缺|三支一扶|社区工作者|军队文职|特岗教师|公费师范|公费医学|公费农科|大学生乡村医生|名校人才直通车)/;

// 明显非招聘政务新闻与纯导航栏标题黑名单
const IRRELEVANT_TITLE_RE =
  /(培训机构|职业技能等级认定|职称评审|薪资调查|薪酬调查|停机升级|党建|支部共建|座谈会|调研|签约仪式|表彰名单|先进个人|补贴公示|助学金|招标公告|中标公示|采购公告|竞争性磋商|拍卖公告|行政处罚|招聘会圆满|招聘会成功举办|招聘会顺利举办|招聘会在.{1,16}举办|专场招聘会在.{1,18}举办|招聘会落幕|圆满收官|招聘月活动|新闻发布会|记者见面会|工作要点|政府工作报告|预算公开|决算公开|考点材料|考场分布|求职招聘服务|人事招聘和人才服务|结果公示|推荐名单公示|资源征集|评选结果|最美基层|承办单位|技能大赛|失业保险|养老保险|医保待遇|管理服务(?:的通知|办法)|紧缺职业(?:（工种）)?目录|需求分布|政策解读|宣传片|征集志愿|区县联播|主阵地|满盘棋)/;

// 栏目导航短标签黑名单（防止抓到列表页自身的分类链接）
const GENERIC_NAV_TITLE_RE =
  /^(\[?招聘公告\]?|\[?招考公告\]?|\[?招聘信息\]?|\[?事业单位招聘\]?|\[?国企招聘\]?|\[?教师招聘\]?|\[?医疗招聘\]?|.{2,6}事业单位公开招聘|.{2,6}公开招聘|机关事业单位招聘|企业招聘|人才招聘|招聘专栏|招考录用)$/;

/**
 * 判断 URL 本身是否是栏目目录页而非具体公告文章
 */
export function isDirectoryIndexUrl(url: string): boolean {
  return /\/col\/col\d+\/index\.html?(?:[?#].*)?$/i.test(url) || /\/list(?:_\d+)?\.html?$/i.test(url);
}

/**
 * 公告阶段初筛：剔除 70% 考后公示与无关新闻，精准识别“招生简章”和“补充延期公告”
 */
export function classifyNoticeStage(title: string): NoticeStage {
  const clean = title.replace(/\s+/g, '');
  if (!clean || clean.length < 7) return 'irrelevant';
  if (GENERIC_NAV_TITLE_RE.test(clean)) return 'irrelevant';
  if (IRRELEVANT_TITLE_RE.test(clean)) return 'irrelevant';

  // 自动排除明显历史旧年份公告（早于去年，例如 2020~2024 在 2026 年绝无可能在报）
  const curYear = new Date().getFullYear();
  const yearMatches = [...clean.matchAll(/(20[12]\d)(?:年|年度|届|“|")/g)].map((m) => Number(m[1]));
  if (yearMatches.length > 0 && Math.max(...yearMatches) < curYear - 1) {
    return 'irrelevant';
  }

  // 优先识别延期/补充公告（即使包含部分调整词也必须保留并关联原公告）
  if (SUPPLEMENT_EXTEND_RE.test(clean) && /(招聘|招考|招录|引才|人才|选聘|选调|岗位|报名)/.test(clean)) {
    return 'supplement_extend';
  }
  if (CANCEL_ADJUST_RE.test(clean) && /(招聘|招考|招录|引才|岗位)/.test(clean)) {
    return 'cancel_adjust';
  }

  // 排除考后流程噪音（除非标题明确说“重新招聘/补充招聘/再次招聘”）
  if (POST_EXAM_NOISE_RE.test(clean) && !/(补充招聘|重新招聘|二次招聘|补录公告)/.test(clean)) {
    return 'post_exam_noise';
  }

  if (RECRUIT_TRIGGER_RE.test(clean)) {
    return 'recruitment';
  }
  return 'irrelevant';
}

/**
 * 7 类编制性质本地打标器（精准区分正式编、山东特色控制总量备案制、人才引进、央国企直签、基层专项与编外劳务派遣）
 */
export function classifyEmploymentCategories(
  title: string,
  bodyText: string,
  source?: Partial<SourceConfig>
): { categories: EmploymentCategory[]; primaryCategory: EmploymentCategory } {
  const text = `${title}\n${bodyText.slice(0, 6000)}`;
  const scores: Record<EmploymentCategory, number> = {
    civil_servant: 0,
    public_official: 0,
    control_quota: 0,
    talent_intro: 0,
    soe_direct: 0,
    grassroots: 0,
    contract_dispatch: 0,
  };

  // 1. 公务员 / 选调生
  if (/(公务员|选调生|参照公务员法|参公|公务员遴选|公开遴选|考试录用公务员)/.test(title)) {
    scores.civil_servant += 10;
  } else if (/(录用公务员|公务员法|行政编制|选调生)/.test(text)) {
    scores.civil_servant += 6;
  }
  if (source?.id === 'prov-dtdjzx-gwy') scores.civil_servant += 6;

  // 2. 山东特色：控制总量备案制
  if (/(人员控制总量|控制总量备案制|备案制管理|纳入控制总量|实行人员控制总量)/.test(text)) {
    scores.control_quota += 11;
  } else if (/(控制总量|备案制)/.test(text) && /(医院|卫生|高校|学院|大学|学校)/.test(text)) {
    scores.control_quota += 8;
  }

  // 3. 编外 / 合同制 / 劳务派遣（高权重防误判为正式编！）
  const strongNonPerm =
    /(劳务派遣|第三方派遣|人才派遣|劳务外包|政府购买服务|编外人员|编外聘用|非在编|不纳入编制|不占编制|无编制|辅警|警务辅助|司法辅助|协管员|临聘人员|临时聘用|合同制工作人员|聘用制书记员|代课教师|编外教师|合同制护士)/;
  if (strongNonPerm.test(title)) {
    scores.contract_dispatch += 12;
  } else if (strongNonPerm.test(text)) {
    scores.contract_dispatch += 11;
  }
  // 排除“非编外”或“签订聘用合同（事业单位常规表述）”误伤
  if (/签订.{0,6}事业单位聘用合同/.test(text) && !/(劳务派遣|编外|非在编|不纳入编制)/.test(text)) {
    scores.contract_dispatch = Math.max(0, scores.contract_dispatch - 6);
  }

  // 4. 人才引进 / 优才计划
  if (/(人才引进|青年优秀人才|优才计划|名校人才直通车|泉优计划|烟台优才|沂蒙优才|天衢英才|水城优才|智耀滨州|榴枣归乡|才聚潍坊|急需紧缺人才|高层次人才引进|人才特招)/.test(title)) {
    scores.talent_intro += 10;
  } else if (/(青年优秀人才引进|高层次人才引进|急需紧缺人才|优才)/.test(text)) {
    scores.talent_intro += 5;
  }

  // 5. 央企 / 国企直签
  const soeTitleRe =
    /(国有企业|省属企业|市属国企|国资|集团有限公司|投资集团|城投|交投|水发|建投|产投|农发|文旅集团|能源集团|高速集团|山钢|浪潮|黄金集团|港口集团|铁投|中泰证券|财金集团|国家电网|中国烟草|中烟|中国石化|中国石油|中国移动|中国联通|中国电信|中国邮政|齐鲁银行|青岛银行|恒丰银行|商业银行|农村商业银行|农商行|国企招聘|才聚齐鲁)/;
  if (soeTitleRe.test(title)) {
    scores.soe_direct += 10;
  } else if (soeTitleRe.test(text) && !/(事业单位公开招聘|纳入事业编制)/.test(text)) {
    scores.soe_direct += 5;
  }
  if (source?.layer === 'soe' || source?.id === 'prov-gzw-soe' || source?.id?.includes('-gzw')) {
    scores.soe_direct += 6;
  }
  // 若国企公告明确为劳务派遣，降权直签、提权派遣
  if (/(劳务派遣|外包用工|与第三方劳务公司签订)/.test(text) && scores.soe_direct > 0) {
    scores.contract_dispatch += 9;
    scores.soe_direct -= 5;
  }

  // 6. 基层专项（区分标题强命中与正文命中，防止聚合站侧栏导航误触发）
  const grassrootsRe =
    /(三支一扶|社区工作者|专职网格员|军队文职|特岗教师|大学生乡村医生|西部计划|基层治理专干|乡村振兴协理员|公费师范生|公费医学生|公费农科生)/;
  if (grassrootsRe.test(title)) {
    scores.grassroots += 11;
  } else if (grassrootsRe.test(bodyText.slice(0, 2200))) {
    scores.grassroots += 5;
  }

  // 7. 正式事业编
  if (/(事业单位公开招聘|事业单位工作人员|事业编制|纳入编制管理|全额拨款|差额拨款|公开招聘教师|公开招聘卫生专业技术|中小学教师招聘|公办学校教师|公开招聘人员公告|公开招聘工作人员公告|公开招聘工作人员简章|博士研究生公开招聘)/.test(title)) {
    scores.public_official += 10;
  } else if (/(事业单位公开招聘|纳入.{0,6}事业(?:单位)?编|使用事业编制|事业单位聘用合同|事业编制)/.test(text)) {
    scores.public_official += 8;
  }
  // 如果明确是编外或纯国企，压低正式事业编权重
  if (scores.contract_dispatch >= 8 && !/(纳入.{0,6}事业(?:单位)?编|正式编制)/.test(text)) {
    scores.public_official = Math.max(0, scores.public_official - 8);
  }
  if (scores.soe_direct >= 10 && !/(事业编|事业单位)/.test(title)) {
    scores.public_official = Math.max(0, scores.public_official - 6);
  }
  // 若明确是控制总量备案制，避免被纯“事业单位”盖过
  if (scores.control_quota >= 10 && scores.public_official > 0) {
    scores.public_official = Math.min(scores.public_official, 7);
  }

  // 收集命中的类别（分数 >= 5）
  const ranked = (Object.entries(scores) as [EmploymentCategory, number][])
    .filter(([, sc]) => sc >= 5)
    .sort((a, b) => b[1] - a[1]);

  if (ranked.length === 0) {
    const fallback: EmploymentCategory = source?.defaultCategory || 'public_official';
    return { categories: [fallback], primaryCategory: fallback };
  }

  const primaryCategory = ranked[0][0];
  // 保留主类与次要高相关类（最多 2~3 个标签，避免标签泛滥）
  const categories = ranked
    .filter(([, sc], i) => i === 0 || sc >= 8)
    .slice(0, 3)
    .map(([k]) => k);

  return { categories, primaryCategory };
}

/**
 * 自动从标题与正文中推断所属地市与区县（补充跨区聚合源和省级源的地域归属）
 */
export function inferCityAndCounty(
  title: string,
  bodyHead: string,
  sourceCity: string,
  sourceCounty?: string
): { city: string; county: string } {
  if (sourceCity && sourceCity !== '省直' && sourceCounty) {
    return { city: sourceCity, county: sourceCounty };
  }

  const probe = `${title} ${bodyHead.slice(0, 500)}`;

  // 特殊新区别名优先映射（青岛西海岸新区 = 黄岛区）
  if (probe.includes('西海岸新区') || probe.includes('黄岛')) {
    return { city: '青岛', county: '黄岛区' };
  }

  // 先匹配具体区县（注意避免“市中区”在济南/枣庄重名，优先结合地市名）
  for (const reg of SHANDONG_REGIONS) {
    if (sourceCity && sourceCity !== '省直' && reg.city !== sourceCity) continue;
    for (const c of reg.counties) {
      const shortC = c.replace(/(区|市|县)$/, '');
      if (probe.includes(c) || (shortC.length >= 2 && shortC !== '市中' && shortC !== '河东' && probe.includes(shortC))) {
        if (c === '市中区' && !probe.includes(reg.city)) continue;
        return { city: reg.city, county: c };
      }
    }
  }

  // 再匹配地市
  if (sourceCity && sourceCity !== '省直') {
    return { city: sourceCity, county: sourceCounty || '' };
  }
  for (const reg of SHANDONG_REGIONS) {
    if (probe.includes(reg.city)) {
      // 再次扫描该市下辖区县
      for (const c of reg.counties) {
        if (probe.includes(c)) {
          return { city: reg.city, county: c };
        }
      }
      return { city: reg.city, county: '' };
    }
  }

  // 西海岸新区别名映射
  if (probe.includes('西海岸新区') || probe.includes('黄岛')) {
    return { city: '青岛', county: '黄岛区' };
  }

  return { city: sourceCity || '省直', county: sourceCounty || '' };
}

/**
 * 提取招录总人数（如“公开招聘工作人员45名”“拟招录120人”）
 */
export function extractHeadcount(title: string, bodyText: string): number | null {
  const probe = `${title}\n${bodyText.slice(0, 2500)}`;
  const patterns = [
    /(?:共|拟|计划|公开)?(?:招聘|招录|引进|选聘|招收|录用)[^。；\n]{0,20}?(\d{1,5})\s*(?:名|人|个岗位)/,
    /招聘人数[：:]\s*(\d{1,5})\s*(?:名|人)?/,
    /总计\s*(\d{1,5})\s*(?:名|人)/,
  ];
  for (const re of patterns) {
    const m = probe.match(re);
    if (m) {
      const n = Number(m[1]);
      if (n > 0 && n <= 30000) return n;
    }
  }
  return null;
}

/**
 * 提取招聘单位名称
 */
export function extractOrganization(title: string, fallbackSourceName: string): string {
  const m = title.match(
    /(?:关于)?(?:202[4-9]年(?:度)?(?:“[^”]+”|【[^】]+】)?)?([\u4e00-\u9fa5（）()]{3,28}?(?:有限公司|集团|医院|大学|学院|中学|小学|幼儿园|研究院|研究所|中心|管理局|人社局|教育局|卫健委|委员会|人民政府|银行|证券|电视台))/
  );
  if (m && m[1]) return m[1];
  return fallbackSourceName.replace(/（.*?）/g, '');
}

/**
 * 生成公告去重指纹（同地市 + 同核心标题归并，优先保留官方源）
 */
export function buildNoticeFingerprint(title: string, city: string): string {
  const normalized = title
    .replace(/【[^】]*】|\[[^\]]*\]|「[^」]*」/g, '')
    .replace(/关于|的通知|的公告|的简章|公告|简章|通知|！|!|（.*?）|\(.*?\)/g, '')
    .replace(/[\s\-—–_·:：,，。、“”"‘’'《》]/g, '')
    .toLowerCase();
  return `${city || '省直'}::${normalized.slice(0, 36)}`;
}
