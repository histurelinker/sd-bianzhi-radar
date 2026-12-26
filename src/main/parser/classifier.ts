import { EmploymentCategory, SourceConfig } from '../../shared/types';
import { FUNCTIONAL_ZONE_ALIASES, SHANDONG_REGIONS } from '../../shared/shandong-regions';

export type NoticeStage = 'recruitment' | 'supplement_extend' | 'cancel_adjust' | 'post_exam_noise' | 'irrelevant';

// 强考后流程噪音词（已修复原 `\|` 转义笔误，并补齐 50 条实测漏网考后通知词）
const POST_EXAM_NOISE_RE =
  /(拟聘用|拟录用|拟聘人员公示|拟招用人员公示|拟录用人员公示|拟进入|拟确定|拟补录|公示名单|成绩公示|综合成绩|笔试成绩|面试成绩|总成绩|考试成绩|成绩公告|笔试合格分数线|体检通知|体检公告|体检有关事项|考察公告|考察及体检|考察体检|考察合格|进入考察|资格复审|资格审查人员|资格审查及考试|现场资格审查|面试资格审查|面试人选资格审查|资格审查通知|资格审查公告|资格审查通过|资格审查|面试时间|面试名单|进入面试|面试范围|面试人员名单|面试安排|面试通知|面试的通知|面试公告|面试方案|面试有关事宜|面试递补|第[一二三四]轮面试|准考证打印|打印准考证|准考证入口|重新笔试|笔试安排|笔试通知|笔试公告|笔试工作有关事项|笔试结束|笔试温馨提醒|考试通知|专业测试通知|技能测试通知|报名情况|递补人员|递补进入|递补体检|递补公告|岗位表下载说明|放弃考察|政审通知|录用公示|聘用公示|入围面试|技能测试成绩|人才公示|新员工报到|岗前培训|公示[（(][一二三四五六七八九十\d]+[）)]$)/;

// 补充 / 延长报名时间公告
const SUPPLEMENT_EXTEND_RE =
  /(延长.{0,8}报名|报名时间延长|延期报名|推迟报名|补充公告|补充通知|更正公告|调整.{0,10}招聘|变更.{0,8}报名|二次报名|补报公告)/;

// 取消 / 核减岗位公告
const CANCEL_ADJUST_RE =
  /(取消.{0,8}岗位|核减.{0,8}岗位|取消、核减|岗位核减|岗位取消|选聘计划核减|计划核减|核减招聘计划)/;

// 真正招考/招聘启动词（收紧“面向社会”避免漏放民生实事征集；补齐“考录/招收”）
const RECRUIT_TRIGGER_RE =
  /(招聘|招考|招录|考录|引才|人才引进|优才|选聘|选调|遴选|诚聘|纳才|招收|校园招聘|社会招聘|公开招聘|专场招聘|博士后招收|面向社会(?:公开)?(?:招聘|招录|选聘|引才|考录)|面向高校(?:毕业生)?(?:招聘|招录|选聘|引才)|急需紧缺|三支一扶|社区工作者|军队文职|特岗教师|公费师范|公费医学|公费农科|大学生乡村医生|名校人才直通车)/;

// 明显非招聘政务新闻、采购招标、引才活动、招聘会宣传与纯导航栏标题黑名单
const IRRELEVANT_TITLE_RE =
  /(培训机构|职业技能等级认定|职称评审|薪资调查|薪酬调查|停机升级|党建|支部共建|座谈会|调研|签约仪式|表彰名单|先进个人|补贴公示|助学金|招标公告|中标公示|采购公告|竞争性磋商|供应商遴选|服务商遴选|代理机构遴选|供应商入围|培育机构遴选|评估机构遴选|中介机构遴选|备选库|法律顾问|工会会员.{0,8}(?:采购|遴选|蛋糕|慰问品)|拍卖公告|行政处罚|民生实事|征集.{0,10}(?:意见|建议|项目)|结果反馈|调查问卷|招聘会圆满|招聘会成功举办|招聘会顺利举办|招聘会举行|招聘会举办|招聘会在.{1,16}举办|专场招聘会在.{1,18}举办|专场招聘会$|网络招聘会|校园招聘会|招聘会邀请|招聘活动|职业指导\+|招聘会落幕|圆满收官|招聘月活动|金秋招聘月|引才活动|引才结硕果|校长之约|带队参加|组织企业参加|赴.{1,8}(?:开展|参加).{0,12}(?:引才|招聘会)|招聘会&|新闻发布会|记者见面会|工作要点|政府工作报告|预算公开|决算公开|考点材料|考场分布|求职招聘服务|人事招聘和人才服务|结果公示|推荐名单公示|资源征集|评选结果|最美基层|承办单位|技能大赛|失业保险|养老保险|医保待遇|管理服务(?:的通知|办法)|管理办法|违纪违规行为处理规定|奖励申报工作|实施意见》的通知|特训题库|考试题库|笔试真题|面试真题|紧缺职业(?:（工种）)?目录|需求分布|政策解读|宣传片|征集志愿|区县联播|主阵地|满盘棋|服务指南$|计划专栏$|报名入口$|报名平台入口|招聘系统登录$|就业招聘$|网站链接$|^附件\d*[：:]|\.(?:xlsx?|docx?|pdf)$)/i;

// 明显外省地市/省份抬头且不含山东任何地市锚点的误抓公告（放宽为非锚定检测，挡住“百万英才汇南粤——广东省平远县…”）
const NON_SD_REGION_RE =
  /(?:(?:洛阳|郑州|开封|南阳|新乡|许昌|商丘|南京|苏州|无锡|徐州|杭州|宁波|温州|武汉|成都|重庆|北京|上海|天津|广州|深圳|梅州|西安|合肥|长沙|太原|运城|石家庄|沈阳|长春|哈尔滨|昆明|贵阳|南宁|福州|厦门|南昌|兰州|银川|西宁|海口)市|(?:平远县|南粤)|(?:新疆|西藏|青海|宁夏|甘肃|陕西|山西|河北|河南|湖北|湖南|江西|安徽|江苏|浙江|福建|广东|广西|海南|四川|贵州|云南|辽宁|吉林|黑龙江|内蒙古)(?:省|自治区)?(?:电力|烟草|电网|能源|移动|联通|电信|邮政|银行|平远|运城|人民|事业|卫生|教育|中烟))/;

const SD_ANCHOR_RE =
  /(山东|齐鲁|济南|青岛|淄博|枣庄|东营|烟台|潍坊|济宁|泰安|威海|日照|临沂|德州|聊城|滨州|菏泽)/;

// 栏目导航短标签黑名单
const GENERIC_NAV_TITLE_RE =
  /^(\[?招聘公告\]?|\[?招考公告\]?|\[?招聘信息\]?|\[?事业单位招聘\]?|\[?国企招聘\]?|\[?教师招聘\]?|\[?医疗招聘\]?|.{2,6}事业单位公开招聘|.{2,6}公开招聘|机关事业单位招聘|企业招聘|人才招聘|高层次人才引进|招聘专栏|招考录用|所属单位招聘公告|交易机构招聘公告|双一流院校人才招聘|本科院校人才招聘|高职高专人才招聘)$/;

// 已知省直/特定高校医院归属地纠偏锚点（防止正文提“泰山学者/惠民/平原”误归外市）
const FIXED_INSTITUTION_CITY: Array<{ re: RegExp; city: string; county?: string }> = [
  { re: /山东中医药大学附属医院|山东省中医院|山东省中医药研究院|山东省立医院|山东省立第三医院|山东省肿瘤医院|山东省千佛山医院|山东第一医科大学第一附属医院|山东大学齐鲁医院|山东大学第二医院|山东职业学院|山东省水利勘测设计院|山东重工集团|山东高速集团|山东能源集团|山东钢铁集团|浪潮集团|山东省科创集团/, city: '济南' },
  { re: /青岛大学附属医院|青大附院|中国海洋大学|中国石油大学（华东）/, city: '青岛' },
  { re: /山东第二医科大学附属医院|山二医附院|潍坊医学院附属医院/, city: '潍坊' },
  { re: /滨州医学院附属医院/, city: '滨州' },
  { re: /济宁医学院附属医院/, city: '济宁' },
];

// 易被普通词汇误命中的 2 字区县简称（严禁无后缀匹配，必须带“区/县/市”后缀）
const AMBIGUOUS_COUNTY_SHORTS = new Set([
  '市中', '河东', '泰山', '惠民', '东港', '福山', '高密', '平原',
  '东平', '河口', '天桥', '牡丹', '市南', '市北', '钢城', '山亭',
  '莱山', '东昌', '德城', '陵城', '滨城', '岚山', '临港', '东营',
]);

// 正文防误归因噪音词（剥离后再做地市扫描）
const GEO_FALSE_POSITIVE_PHRASES_RE =
  /(?:泰山学者|泰山产业|泰山领军|泰山青年|惠民政策|惠民工程|医疗惠民|便民惠民|黄河平原|华北平原|平原地区|山东港口|幸福山东|高密度|入海河口|东方红|面向山东|援疆|喀什地区)/g;

export function isDirectoryIndexUrl(url: string): boolean {
  return /\/col\/col\d+\/index\.html?(?:[?#].*)?$/i.test(url) || /\/list(?:_\d+)?\.html?$/i.test(url);
}

/**
 * 识别对“已报名公告”极具价值的后续考务通知（准考证/笔试/面试/时间调整，O02）
 */
export function classifyFollowupNotice(title: string): boolean {
  const clean = (title || '').replace(/\s+/g, '');
  if (!clean || clean.length < 8) return false;
  return /(准考证|打印准考证|笔试时间|笔试安排|笔试工作|笔试通知|面试通知|面试的通知|面试安排|面试时间|面试公告|面试有关事宜|资格复审|面试资格审查|延期|推迟|变更)/.test(
    clean
  );
}

/**
 * 公告阶段初筛（支持注入 now 基准时间避免测试时间炸弹）
 */
export function classifyNoticeStage(title: string, now: Date = new Date()): NoticeStage {
  const clean = (title || '').replace(/\s+/g, '');
  if (!clean || clean.length < 7) return 'irrelevant';
  if (GENERIC_NAV_TITLE_RE.test(clean)) return 'irrelevant';
  if (IRRELEVANT_TITLE_RE.test(clean)) return 'irrelevant';
  if (NON_SD_REGION_RE.test(clean) && !SD_ANCHOR_RE.test(clean)) return 'irrelevant';

  // 排除历史旧年份公告（早于去年；但允许“2026年...2024届择业期”因 maxYear=2026 不误杀）
  const curYear = now.getFullYear();
  const yearMatches = [...clean.matchAll(/(20[12]\d)(?:年|年度|届|“|")/g)].map((m) => Number(m[1]));
  if (yearMatches.length > 0 && Math.max(...yearMatches) < curYear - 1) {
    return 'irrelevant';
  }

  if (SUPPLEMENT_EXTEND_RE.test(clean) && /(招聘|招考|招录|考录|引才|人才|选聘|选调|岗位|报名)/.test(clean)) {
    return 'supplement_extend';
  }
  if (CANCEL_ADJUST_RE.test(clean) && /(招聘|招考|招录|考录|引才|选聘|岗位|计划)/.test(clean)) {
    return 'cancel_adjust';
  }

  if (POST_EXAM_NOISE_RE.test(clean) && !/(补充招聘|重新招聘|二次招聘|补录公告)/.test(clean)) {
    return 'post_exam_noise';
  }

  if (RECRUIT_TRIGGER_RE.test(clean)) {
    return 'recruitment';
  }
  return 'irrelevant';
}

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

  if (/(公务员|选调生|参照公务员法|参公|公务员遴选|公开遴选|考试录用公务员)/.test(title)) {
    scores.civil_servant += 10;
  } else if (/(录用公务员|公务员法|行政编制|选调生)/.test(text)) {
    scores.civil_servant += 6;
  }
  if (source?.id === 'prov-dtdjzx-gwy') scores.civil_servant += 6;

  if (/(人员控制总量|控制总量备案制|备案制管理|纳入控制总量|实行人员控制总量)/.test(text)) {
    scores.control_quota += 11;
  } else if (/(控制总量|备案制)/.test(text) && /(医院|卫生|高校|学院|大学|学校)/.test(text)) {
    scores.control_quota += 8;
  }

  const textForNonPerm = text
    .replace(/(?:非|不是|不属于|无|绝非|并非)(?:劳务派遣|第三方派遣|派遣制|编外|临聘)/g, '')
    .replace(/(?:劳务派遣人员|合同制工作人员|编外人员)(?:报考|应聘|报名)[^。；;\n]{0,24}/g, '');
  const titleForNonPerm = title.replace(/(?:非|不是)(?:劳务派遣|编外)/g, '');
  const strongNonPerm =
    /(劳务派遣|第三方派遣|人才派遣|劳务外包|政府购买服务|编外人员|编外聘用|非在编|不纳入(?:事业)?编制|不占编制|无编制|辅警|警务辅助|司法辅助|协管员|临聘人员|临时聘用|合同制工作人员|聘用制书记员|代课教师|编外教师|合同制护士)/;
  if (strongNonPerm.test(titleForNonPerm)) {
    scores.contract_dispatch += 12;
  } else if (strongNonPerm.test(textForNonPerm)) {
    scores.contract_dispatch += 11;
  }
  if (/签订.{0,6}事业单位聘用合同/.test(text) && !/(劳务派遣|编外|非在编|不纳入(?:事业)?编制)/.test(textForNonPerm)) {
    scores.contract_dispatch = Math.max(0, scores.contract_dispatch - 6);
  }

  if (/(人才引进|青年优秀人才|优才计划|名校人才直通车|泉优计划|烟台优才|沂蒙优才|天衢英才|水城优才|智耀滨州|榴枣归乡|才聚潍坊|急需紧缺人才|高层次人才引进|人才特招)/.test(title)) {
    scores.talent_intro += 10;
  } else if (/(青年优秀人才引进|高层次人才引进|急需紧缺人才|优才)/.test(text)) {
    scores.talent_intro += 5;
  }

  const stripUnivNames = (s: string) =>
    s.replace(/(?:中国石油大学|中国海洋大学|中国地质大学|中国矿业大学|中国农业大学|石油大学|邮电大学|电力大学)/g, '');
  const titleForSoe = stripUnivNames(title);
  const textForSoe = stripUnivNames(text);
  const soeTitleRe =
    /(国有企业|省属企业|市属国企|国资|集团有限公司|投资集团|城投|交投|水发|建投|产投|农发|文旅集团|能源集团|高速集团|山钢|浪潮|黄金集团|港口集团|铁投|中泰证券|财金集团|国家电网|中国烟草|中烟|中国石化|中国石油|中国移动|中国联通|中国电信|中国邮政|齐鲁银行|青岛银行|恒丰银行|商业银行|农村商业银行|农商行|国企招聘|才聚齐鲁)/;
  if (soeTitleRe.test(titleForSoe)) {
    scores.soe_direct += 10;
  } else if (soeTitleRe.test(textForSoe) && !/(事业单位公开招聘|纳入事业编制)/.test(text)) {
    scores.soe_direct += 5;
  }
  if (source?.layer === 'soe' || source?.id === 'prov-gzw-soe' || source?.id?.includes('-gzw')) {
    scores.soe_direct += 6;
  }
  if (/(劳务派遣|外包用工|与第三方劳务公司签订)/.test(textForNonPerm) && scores.soe_direct > 0) {
    scores.contract_dispatch += 9;
    scores.soe_direct -= 5;
  }

  const grassrootsRe =
    /(三支一扶|社区工作者|专职网格员|军队文职|特岗教师|大学生乡村医生|西部计划|基层治理专干|乡村振兴协理员|公费师范生|公费医学生|公费农科生)/;
  if (grassrootsRe.test(title)) {
    scores.grassroots += 11;
  } else if (grassrootsRe.test(bodyText.slice(0, 2200))) {
    scores.grassroots += 5;
  }

  const textForPerm = text.replace(/(?:不纳入|非|无|不占).{0,4}事业(?:单位)?编(?:制)?/g, '');
  if (/(事业单位公开招聘|事业单位工作人员|事业编制|纳入编制管理|全额拨款|差额拨款|公开招聘教师|公开招聘卫生专业技术|中小学教师招聘|公办学校教师|公开招聘人员公告|公开招聘工作人员公告|公开招聘工作人员简章|博士研究生公开招聘|教师和博士后招聘|教师招聘)/.test(title)) {
    scores.public_official += 10;
  } else if (/(事业单位公开招聘|纳入.{0,6}事业(?:单位)?编|使用事业编制|事业单位聘用合同|事业编制)/.test(textForPerm)) {
    scores.public_official += 8;
  }
  if (scores.contract_dispatch >= 8 && !/(纳入.{0,6}事业(?:单位)?编|正式编制)/.test(textForPerm)) {
    scores.public_official = Math.max(0, scores.public_official - 8);
  }
  if (scores.soe_direct >= 10 && !/(事业编|事业单位|大学|学院|医院)/.test(title)) {
    scores.public_official = Math.max(0, scores.public_official - 6);
  }
  if (scores.control_quota >= 10 && scores.public_official > 0) {
    scores.public_official = Math.min(scores.public_official, 7);
  }

  const ranked = (Object.entries(scores) as [EmploymentCategory, number][])
    .filter(([, sc]) => sc >= 5)
    .sort((a, b) => b[1] - a[1]);

  if (ranked.length === 0) {
    const fallback: EmploymentCategory = source?.defaultCategory || 'public_official';
    return { categories: [fallback], primaryCategory: fallback };
  }

  const primaryCategory = ranked[0][0];
  const categories = ranked
    .filter(([, sc], i) => i === 0 || sc >= 8)
    .slice(0, 3)
    .map(([k]) => k);

  return { categories, primaryCategory };
}

/**
 * 精准推断公告归属地市与区县（修复“泰山学者/惠民/平原/山东港口”误归外市 & 补全山东全部功能区别名）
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

  const cleanTitle = (title || '').replace(GEO_FALSE_POSITIVE_PHRASES_RE, '');
  const cleanBody = (bodyHead || '').slice(0, 450).replace(GEO_FALSE_POSITIVE_PHRASES_RE, '');

  // 0. 省级全省统发公告（如“山东省卫生健康系统重点引才/山东省属事业单位/喀什面向山东”）保持省直，严禁被正文里随机地市词带偏
  if (
    sourceCity === '省直' &&
    /(?:山东省(?:卫生健康系统|属事业单位|考试录用公务员|选调生|高校毕业生)|面向山东招录|全省.{0,6}招聘)/.test(title) &&
    !SHANDONG_REGIONS.some((r) => cleanTitle.includes(r.city))
  ) {
    return { city: '省直', county: '' };
  }

  // 1. 已知重点驻济/驻青/驻潍高校医院单位精确归属
  for (const inst of FIXED_INSTITUTION_CITY) {
    if (inst.re.test(title)) {
      return { city: inst.city, county: inst.county || '' };
    }
  }

  // 2. 高频功能区/新区别名（标题优先，其次正文）
  for (const text of [cleanTitle, cleanBody]) {
    for (const fz of FUNCTIONAL_ZONE_ALIASES) {
      if (sourceCity && sourceCity !== '省直' && fz.city !== sourceCity) continue;
      if (text.includes(fz.keyword)) {
        return { city: fz.city, county: fz.county };
      }
    }
  }

  // 3. 标题精准匹配具体区县（带行政后缀优先，安全非歧义 2 字简称仅限标题内匹配）
  for (const reg of SHANDONG_REGIONS) {
    if (sourceCity && sourceCity !== '省直' && reg.city !== sourceCity) continue;
    for (const c of reg.counties) {
      const shortC = c.replace(/(区|市|县)$/, '');
      if (cleanTitle.includes(c)) {
        if (c === '市中区' && sourceCity !== reg.city && !cleanTitle.includes(reg.city)) continue;
        return { city: reg.city, county: c };
      }
      if (shortC.length >= 2 && shortC !== reg.city && !AMBIGUOUS_COUNTY_SHORTS.has(shortC) && cleanTitle.includes(shortC)) {
        return { city: reg.city, county: c };
      }
    }
  }

  // 4. 标题匹配地市（市属/市直/全市公告不从正文通讯地址误推断到单一区县 R2-B9）
  const isMunicipalWideTitle = /(?:市属|市直|全市|市.{0,6}(?:局|委|办|政府|院|中心))/.test(cleanTitle);
  if (sourceCity && sourceCity !== '省直') {
    if (!isMunicipalWideTitle) {
      const reg = SHANDONG_REGIONS.find((r) => r.city === sourceCity);
      if (reg) {
        for (const c of reg.counties) {
          if (cleanBody.includes(c)) return { city: sourceCity, county: c };
        }
      }
    }
    return { city: sourceCity, county: sourceCounty || '' };
  }

  for (const reg of SHANDONG_REGIONS) {
    if (cleanTitle.includes(reg.city)) {
      for (const c of reg.counties) {
        if (cleanTitle.includes(c) || (!isMunicipalWideTitle && cleanBody.includes(c))) {
          return { city: reg.city, county: c };
        }
      }
      return { city: reg.city, county: '' };
    }
  }

  // 5. 正文兜底：仅在非多地市汇总正文时，匹配带完整“区/县/市”行政后缀的唯一归属
  const bodyCityHits = SHANDONG_REGIONS.filter((r) => cleanBody.includes(`${r.city}市`));
  if (bodyCityHits.length === 1) {
    const reg = bodyCityHits[0];
    for (const c of reg.counties) {
      if (cleanBody.includes(c)) return { city: reg.city, county: c };
    }
    return { city: reg.city, county: '' };
  }
  const bodyCountyHits: Array<{ city: string; county: string }> = [];
  for (const reg of SHANDONG_REGIONS) {
    for (const c of reg.counties) {
      if (c === '市中区' || c === '河东区') continue;
      if (cleanBody.includes(c)) {
        bodyCountyHits.push({ city: reg.city, county: c });
      }
    }
  }
  if (bodyCountyHits.length === 1) {
    return bodyCountyHits[0];
  }

  return { city: sourceCity || '省直', county: sourceCounty || '' };
}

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

export function extractOrganization(title: string, fallbackSourceName: string): string {
  const m = title.match(
    /(?:关于)?(?:202[4-9]年(?:度)?(?:“[^”]+”|【[^】]+】)?)?([\u4e00-\u9fa5（）()]{3,28}?(?:有限公司|集团|医院|大学|学院|中学|小学|幼儿园|研究院|研究所|中心|管理局|人社局|教育局|卫健委|委员会|人民政府|银行|证券|电视台))/
  );
  if (m && m[1]) return m[1];
  return fallbackSourceName.replace(/（.*?）/g, '');
}

function normalizeCoreTitleForFingerprint(title: string): string {
  // 保留批次词（第X批）与具体院系（派遣至XX学院），仅剥离装饰性括号（如“（8名）”“（转发）”“（置顶）”）
  const kept = (title || '')
    .replace(/<[^>]*$/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/【[^】]*】|\[[^\]]*\]|「[^」]*」/g, '')
    .replace(/[（(](?:转发|置顶|推荐|热|新|\d+\s*[名人岗]|[一二三四五六七八九十\d]+[名人岗]|转载|汇总)[）)]/g, '')
    .replace(/\s*\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\s*$/g, '')
    .replace(/\s*\d{1,2}月\d{1,2}日\s*$/g, '')
    .replace(/\.{2,}|…+$/g, '')
    .replace(/关于|的通知|的公告|的简章|公告|简章|通知|！|!/g, '')
    .replace(/[\s\-—–_·:：,，。、“”"‘’'《》（）()]/g, '')
    .toLowerCase();
  return kept.slice(0, 48);
}

/**
 * 生成公告去重指纹（保留批次与院系词防海大7学院/齐鲁工大多批次过度合并 P0-7）
 */
export function buildNoticeFingerprint(title: string, city: string): string {
  return `${city || '省直'}::${normalizeCoreTitleForFingerprint(title)}`;
}

/**
 * 无地市前缀的核心标题指纹（用于辅助合并同一公告在“省直转发源”与“济南医院官网”两处重复出现）
 */
export function buildCrossCityCoreFingerprint(title: string): string {
  return normalizeCoreTitleForFingerprint(title);
}
