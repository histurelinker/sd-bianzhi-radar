import type { EducationLevel, MajorMatchKind } from './types';
import moeMajorsData from './data/moe-majors.json';

/**
 * 教育部官方学科门类、专业类与研究生一级学科/专硕代码对照库（纯本地离线、严格有向、防串类误杀）
 * - 修复 P0-1：严禁把具体专业名剥离“类”塞进 categoryTerms（杜绝 口腔医学 误匹配 临床医学 等兄弟专业互穿）
 * - 修复 P0-4：移除双向 mn.includes(norm) 跨学科泄露；新增 4/6 位国标专业代码精确/前缀匹配；
 *             剥离前缀（专业要求：）与后缀（等）；保护复合专业名后再拆分“与/及/和”；
 *             实现括号平衡深度扫描支持嵌套 `不含/除外` 与 `仅限/限` 收窄
 * - 修复 P0-6：收紧 UNLIMITED_MAJOR_RE，严禁“临床医学（方向：不限）”“计算机类（0809）均可”误判不限专业
 */

export interface MajorItemMeta {
  code: string;
  name: string;
}

export interface MajorCategoryEntry {
  code: string;                // 4位专业类代码，如 "0809"
  disciplineCode: string;      // 2位学科门类代码，如 "08"
  discipline: string;          // 学科门类，如 "工学"
  disciplineAliases: string[]; // 门类常见别名，如 ["理工类", "理工科", "工科"]
  category: string;            // 专业类，如 "计算机类"
  categoryAliases: string[];   // 专业类别名，如 ["计算机科学与技术类", "信息技术类"]
  majors: string[];            // 兼容旧接口：下属具体专业名列表
  majorItems?: MajorItemMeta[]; // 带官方 4/6 位代码的完整列表
}

interface RawMoeEntry {
  code: string;
  disciplineCode: string;
  discipline: string;
  disciplineAliases: string[];
  category: string;
  categoryAliases: string[];
  majors: MajorItemMeta[];
}

export const MOE_CATALOG_VERSION: string = moeMajorsData.version;
export const MOE_CATALOG_META = moeMajorsData.meta;

export const MAJOR_TAXONOMY: MajorCategoryEntry[] = (moeMajorsData.entries as RawMoeEntry[]).map((e) => ({
  code: e.code,
  disciplineCode: e.disciplineCode,
  discipline: e.discipline,
  disciplineAliases: e.disciplineAliases,
  category: e.category,
  categoryAliases: e.categoryAliases,
  majors: [...new Set(e.majors.map((m) => m.name))],
  majorItems: e.majors,
}));

// 所有教育部标准专业中自身含“与/及/和”的复合专名（按长度降序，用于拆分普通并列“汉语言文学和新闻学”前做占位保护）
const COMPOUND_CONNECTOR_MAJORS: string[] = [...new Set(
  MAJOR_TAXONOMY.flatMap((e) => [e.category, ...e.categoryAliases, ...e.majors]).filter((name) =>
    /[与及和]/.test(name)
  )
)].sort((a, b) => b.length - a.length);

// 常见缩写及安全等价简称映射（仅显式安全映射，杜绝截断误穿）
const MAJOR_ALIAS_MAP: Record<string, string> = {
  MBA: '工商管理',
  EMBA: '工商管理',
  MPA: '公共管理',
  MPACC: '会计学',
  MAUD: '审计学',
  MEM: '工程管理',
  JM: '法律',
  会计: '会计学',
  审计: '审计学',
  护理: '护理学',
  助产: '助产学',
  金融: '金融学',
  保险: '保险学',
  税务: '税收学',
  应用统计: '应用统计学',
  应用心理: '应用心理学',
  公共卫生: '预防医学',
  中文: '汉语言文学',
  计算机: '计算机科学与技术',
  机械: '机械工程',
  水利: '水利工程',
  林业: '林学',
  兽医: '兽医学',
  农业: '农学',
  畜牧: '畜牧学',
  体育: '体育学',
  音乐: '音乐学',
  舞蹈: '舞蹈学',
  设计: '设计学',
  中药: '中药学',
  中医: '中医学',
  口腔: '口腔医学',
};

export interface ExpandedMajorProfile {
  rawMajors: string[];
  exactTerms: string[];
  exactSpecs: string[];     // 带括号细分方向的全称（如 "法律(非法学)", "学科教学(语文)"）
  exactCodes: string[];     // 精确 6 位专业代码
  categoryCodes: string[];  // 4 位专业类代码（含匹配到的类代码及 6 位代码前 4 位）
  categoryTerms: string[];  // 仅包含明确的 “XX类 / XX专业类 / XX及相关专业”，绝不含裸具体专业名！
  disciplineTerms: string[];
  displayLabels: string[];
  lawNonLawOnly?: boolean;
  lawLawOnly?: boolean;
}

export interface MajorSuggestion {
  name: string;
  code: string;
  category: string;
  discipline: string;
  isCategory?: boolean;
}

/**
 * 面向前端「我的条件」的专业联想检索：支持专业全称（兼容全/半角括号）、简称（如 MBA/会计）、专业大类及带字母前缀的 4/6 位国标代码，并按专业名去重
 */
export function searchMoeMajors(rawQuery: string, limit = 10): MajorSuggestion[] {
  const q = (rawQuery || '')
    .trim()
    .replace(/（/g, '(')
    .replace(/）/g, ')');
  if (!q) return [];
  const qLower = q.toLowerCase();
  const qCodeProbe = qLower.replace(/^[a-z](?=\d{2,6}$)/, '');
  const qUpper = q.toUpperCase();
  const aliasTarget = MAJOR_ALIAS_MAP[qUpper] || MAJOR_ALIAS_MAP[q] || '';

  const bestByName = new Map<string, { score: number; item: MajorSuggestion }>();

  const pushCandidate = (score: number, item: MajorSuggestion) => {
    const key = `${item.name.replace(/（/g, '(').replace(/）/g, ')')}::${item.isCategory ? 'cat' : 'maj'}`;
    const existing = bestByName.get(key);
    if (!existing || score > existing.score) {
      bestByName.set(key, { score, item });
    }
  };

  for (const entry of MAJOR_TAXONOMY) {
    // 1. 具体专业（含官方 6 位代码）
    const items = entry.majorItems && entry.majorItems.length > 0
      ? entry.majorItems
      : entry.majors.map((name) => ({ name, code: entry.code }));

    for (const mi of items) {
      const nameNorm = mi.name.replace(/（/g, '(').replace(/）/g, ')');
      const nameLower = nameNorm.toLowerCase();
      const codeLower = (mi.code || '').toLowerCase();
      let sc = 0;
      if (nameLower === qLower || (aliasTarget && mi.name === aliasTarget)) sc = 100;
      else if (codeLower === qCodeProbe) sc = 98;
      else if (nameLower.startsWith(qLower)) sc = 85;
      else if (codeLower.startsWith(qCodeProbe) && qCodeProbe.length >= 2) sc = 80;
      else if (nameLower.includes(qLower)) sc = 65;
      else if (aliasTarget && mi.name.includes(aliasTarget)) sc = 62;
      if (sc > 0) {
        pushCandidate(sc, {
          name: mi.name,
          code: mi.code || entry.code,
          category: entry.category,
          discipline: entry.discipline,
        });
      }
    }

    // 2. 一级专业类（4 位代码）
    const catLower = entry.category.replace(/（/g, '(').replace(/）/g, ')').toLowerCase();
    const catCodeLower = entry.code.toLowerCase();
    let catSc = 0;
    if (catLower === qLower) catSc = 92;
    else if (catCodeLower === qCodeProbe) catSc = 90;
    else if (catLower.startsWith(qLower)) catSc = 72;
    else if (entry.categoryAliases.some((a) => a.toLowerCase().includes(qLower))) catSc = 58;
    else if (catLower.includes(qLower)) catSc = 55;
    if (catSc > 0) {
      pushCandidate(catSc, {
        name: entry.category,
        code: entry.code,
        category: `${entry.discipline}门类`,
        discipline: entry.discipline,
        isCategory: true,
      });
    }
  }

  return [...bestByName.values()]
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.item.name.length - b.item.name.length;
    })
    .slice(0, limit)
    .map((s) => s.item);
}

/**
 * 提取文本中的 4~6 位教育部专业代码（兼容 B080901 / A0812 / 0809 / 085404）
 */
export function extractMajorCodes(text: string): string[] {
  const out: string[] = [];
  const matches = (text || '').matchAll(/(?<![0-9])[A-Za-z]?((?:0[1-9]|1[0-4]|4[1-9]|5[0-9]|6[0-9])\d{2}(?:\d{2})?)(?![0-9])/g);
  for (const m of matches) {
    const code = m[1];
    // 排除年份 2020-2035（前缀已限定 01-14 / 41-69，天然排除 20xx）
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * 提取带方向括号的规范化标识（如 "学科教学（语文）" -> "学科教学(语文)"，"法律（非法学）" -> "法律(非法学)"）
 */
export function extractSpecializationKey(raw: string): string | null {
  const s = (raw || '').trim().replace(/（/g, '(').replace(/）/g, ')');
  const m = s.match(/(法律|学科教学|汉语国际教育|临床医学|护理|音乐|美术|设计)\(([\u4e00-\u9fa5]{1,10})\)/);
  if (!m) return null;
  const inner = m[2];
  if (/^(?:不限|均可|师范|非师范|含|不含|专业代码)/.test(inner)) return null;
  return `${m[1]}(${inner})`;
}

/**
 * 规范化单个专业词：剥离字段前缀、括号代码/注释、末尾“等/专业/方向/及以上”，保留安全映射
 */
export function normalizeMajorToken(s: string): string {
  const preCleaned = (s || '')
    .trim()
    .replace(/^(?:招聘|所需|要求|限|仅限|拟招)?(?:所学)?(?:学科)?专业(?:要求|名称|范围|方向|代码)?[：:\s]*/g, '')
    .replace(/^[0-9]{1,2}[.、）)]\s*/g, '')
    .trim();

  const upper = preCleaned.toUpperCase();
  if (MAJOR_ALIAS_MAP[upper]) return MAJOR_ALIAS_MAP[upper];

  // 先识别剥离括号/代码后的英文简称别名（如 "MBA（125100）" -> "MBA" -> "工商管理"）
  const noParenUpper = preCleaned
    .replace(/[（(][^)）]{0,28}[)）]/g, '')
    .replace(/\s+/g, '')
    .replace(/(?:专业|硕士|方向)+$/g, '')
    .toUpperCase();
  if (MAJOR_ALIAS_MAP[noParenUpper]) return MAJOR_ALIAS_MAP[noParenUpper];

  const stripped = preCleaned
    .replace(/[（(][^)）]{0,28}[)）]/g, '')
    .replace(/[A-Za-z0-9.\-_]+/g, '')
    .replace(/\s+/g, '')
    .replace(/(?:等)?(?:及|等)?相关(?:专业|学科)?$/g, '')
    .replace(/(?:等专业|等学科|专业|方向|及以上|以上|均可|等)+$/g, '')
    .trim();

  if (MAJOR_ALIAS_MAP[stripped]) return MAJOR_ALIAS_MAP[stripped];
  return stripped;
}

function normalizeForLookup(name: string): string {
  return name.replace(/[（(][^)）]*[)）]/g, '').replace(/\s+/g, '').trim();
}

// 统计在本科/研究生目录间重号的 6 位专业代码（如 030103 同时是本科监狱学与硕士宪法学），匹配时须校验同行文字防串台
const COLLIDING_SIX_DIGIT_CODES = (() => {
  const namesByCode = new Map<string, Set<string>>();
  for (const entry of MAJOR_TAXONOMY) {
    for (const item of entry.majorItems || []) {
      if (item.code.length === 6 && !item.code.endsWith('00')) {
        const set = namesByCode.get(item.code) || new Set<string>();
        set.add(normalizeForLookup(item.name));
        namesByCode.set(item.code, set);
      }
    }
  }
  const dup = new Set<string>();
  for (const [code, names] of namesByCode.entries()) {
    if (names.size > 1) dup.add(code);
  }
  return dup;
})();

/**
 * 保护复合专名（如“计算机科学与技术”“汉语言文学”）后按连接词及多字换行空格拆分专业列表
 */
export function splitMajorClauseTokens(text: string): string[] {
  if (!text) return [];
  const placeholders: string[] = [];
  let working = text;

  for (const compound of COMPOUND_CONNECTOR_MAJORS) {
    if (working.includes(compound)) {
      const idx = placeholders.length;
      placeholders.push(compound);
      working = working.split(compound).join(`__CMP${idx}__`);
    }
  }

  const parts = working
    .split(
      /[、,，;；。\n\r/|]+|以及|或者|或|(?<=[\u4e00-\u9fa5_])(?:与|及|和)(?=[\u4e00-\u9fa5_])|(?<=[\u4e00-\u9fa5]{2}|[0-9\u4e00-\u9fa5][)）]|__)\s+(?=[\u4e00-\u9fa5]{2}|__CMP\d+__|[A-Za-z]?\d{4,6})/
    )
    .map((part) => {
      let restored = part;
      for (let i = 0; i < placeholders.length; i += 1) {
        if (restored.includes(`__CMP${i}__`)) {
          restored = restored.split(`__CMP${i}__`).join(placeholders[i]);
        }
      }
      return restored.trim();
    })
    .filter(Boolean);

  return parts;
}

/**
 * 平衡括号深度扫描器：提取顶层括号组（支持嵌套如 `工学类（不含计算机类（0809）、软件工程）`）
 */
function extractTopLevelParenGroups(text: string): Array<{ full: string; inner: string; start: number; end: number }> {
  const groups: Array<{ full: string; inner: string; start: number; end: number }> = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(' || ch === '（') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === ')' || ch === '）') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          groups.push({
            full: text.slice(start, i + 1),
            inner: text.slice(start + 1, i),
            start,
            end: i + 1,
          });
          start = -1;
        }
      }
    }
  }
  return groups;
}

/**
 * 将用户填写的 1~3 个专业名自动展开为：精确专业名 + 方向键 + 官方代码 + 所属专业类 + 所属学科门类
 * 严格单向，杜绝裸具体专业名污染 categoryTerms 及跨学科子串泄露（P0-1 / P0-4）
 */
export function expandUserMajors(rawMajors: string[]): ExpandedMajorProfile {
  const cleanInputs = rawMajors
    .flatMap((m) => m.split(/[、,，;；/|]+/))
    .map((m) => m.trim())
    .filter((m) => m.length >= 2);

  const exactSet = new Set<string>();
  const specSet = new Set<string>();
  const exactCodeSet = new Set<string>();
  const categoryCodeSet = new Set<string>();
  const categorySet = new Set<string>();
  const disciplineSet = new Set<string>();
  const displaySet = new Set<string>();
  let lawNonLawOnly = false;
  let lawLawOnly = false;

  for (const input of cleanInputs) {
    if (/法律[（(]非法学[)）]/.test(input)) lawNonLawOnly = true;
    if (/法律[（(]法学[)）]/.test(input)) lawLawOnly = true;

    const specKey = extractSpecializationKey(input);
    if (specKey) specSet.add(specKey);

    const inputCodes = extractMajorCodes(input);
    const matchedSixDigitInputCodes = new Set<string>();
    for (const c of inputCodes) {
      if (c.length === 6) {
        exactCodeSet.add(c);
      } else if (c.length === 4) {
        categoryCodeSet.add(c);
      }
    }

    const norm = normalizeMajorToken(input);
    if (norm) {
      exactSet.add(norm);
      if (MAJOR_ALIAS_MAP[norm]) {
        exactSet.add(MAJOR_ALIAS_MAP[norm]);
      }
    }

    // 反向别名：若用户输入 "会计学"，同步支持职位表写 "会计"（专硕）；但不截断 "医学影像学/口腔医学/临床医学/药学/中药学/中医学/护理学" 防误穿
    const safeShortPairs: Record<string, string> = {
      会计学: '会计',
      审计学: '审计',
      应用统计学: '应用统计',
      应用心理学: '应用心理',
      新闻与传播: '新闻传播',
      护理学: '护理',
      助产学: '助产',
    };
    if (norm && safeShortPairs[norm]) {
      exactSet.add(safeShortPairs[norm]);
    }

    for (const entry of MAJOR_TAXONOMY) {
      let hitMajor = false;
      for (const item of entry.majorItems || []) {
        const mn = normalizeForLookup(item.name);
        const aliasTarget = MAJOR_ALIAS_MAP[norm] || norm;
        const nameHit = Boolean(norm && (mn === norm || mn === aliasTarget));
        const rawCodeHit = inputCodes.some((ic) => ic === item.code || (ic.length === 6 && item.code === ic));
        // 若为本硕重号 6 位代码（如 040201 体育教育 vs 基础心理学）且用户同时填写了中文名，中文名不一致时绝不跨类误认
        const codeHit =
          rawCodeHit &&
          !(COLLIDING_SIX_DIGIT_CODES.has(item.code) && norm.length >= 2 && !nameHit);
        if (nameHit || codeHit) {
          hitMajor = true;
          if (codeHit && item.code.length === 6) matchedSixDigitInputCodes.add(item.code);
          if (item.code.length === 6 && !item.code.endsWith('00')) {
            exactCodeSet.add(item.code);
            // 仅当 4 位前缀与所属大类代码一致时加入 categoryCodeSet，防止研究生代码 040201 跨类污染本科 0402 体育学类
            if (item.code.slice(0, 4) === entry.code) {
              categoryCodeSet.add(item.code.slice(0, 4));
            }
          } else if (item.code.length >= 4 && item.code.slice(0, 4) === entry.code) {
            categoryCodeSet.add(item.code.slice(0, 4));
          }
        }
      }

      const hitCategory =
        Boolean(norm && (entry.category === norm || entry.categoryAliases.includes(norm))) ||
        inputCodes.includes(entry.code);

      if (hitMajor || hitCategory) {
        categoryCodeSet.add(entry.code);
        // P0-1：仅把明确以“类/相关专业/专业类”结尾的类别名放进 categoryTerms，绝不放裸专业名（如“临床医学/药学/法学/计算机”）！
        categorySet.add(entry.category);
        for (const alias of entry.categoryAliases) {
          if (/(?:类|相关专业|专业类)$/.test(alias)) {
            categorySet.add(alias);
          }
        }
        disciplineSet.add(entry.discipline);
        for (const da of entry.disciplineAliases) {
          disciplineSet.add(da);
        }
        displaySet.add(`${entry.category}（${entry.discipline}）`);
      }
    }

    // 仅当 6 位输入代码未命中内置目录任何条目时，才保守兜底取其前 4 位类码
    for (const c of inputCodes) {
      if (c.length === 6 && !matchedSixDigitInputCodes.has(c)) {
        categoryCodeSet.add(c.slice(0, 4));
      }
    }
  }

  return {
    rawMajors: cleanInputs,
    exactTerms: [...exactSet],
    exactSpecs: [...specSet],
    exactCodes: [...exactCodeSet],
    categoryCodes: [...categoryCodeSet],
    categoryTerms: [...categorySet],
    disciplineTerms: [...disciplineSet],
    displayLabels: [...displaySet],
    lawNonLawOnly,
    lawLawOnly,
  };
}

export interface MajorMatchOutcome {
  status: 'match' | 'uncertain' | 'mismatch';
  kind: MajorMatchKind;
  reason: string;
}

// P0-6：严格收紧不限专业判定！避免“临床医学（方向：不限）”“计算机类（0809）均可”误判为 unlimited
const EXPLICIT_UNLIMITED_PHRASE_RE =
  /(?:专业不限|不限专业|无专业限制|专业无限制|不限制专业|不限学科|所有专业|各专业|全部专业)/;
const BARE_UNLIMITED_ONLY_RE = /^(?:不限|无要求|均可|无限制|不限制|专业不限|不限专业)$/;

const REFER_TABLE_RE = /(详见|见|按|参照).{0,8}(岗位表|职位表|附件|汇总表|需求表|计划表|目录)/;

const SPECIFIC_MAJOR_SIGNAL_RE =
  /(类|专业|学|工程|技术|管理|医学|护理|教育|师范|法律|法学|会计|财务|审计|金融|经济|中文|汉语|新闻|英语|数学|物理|化学|生物|地理|计算机|软件|网络|电子|通信|自动化|电气|机械|土木|建筑|水利|测绘|化工|材料|能源|交通|环境|食品|安全|临床|口腔|药学|中药|中医|检验|影像|康复|预防|农学|园艺|园林|林学|兽医|艺术|音乐|美术|舞蹈|体育|设计|播音|历史|哲学|心理|统计|物流|电商|旅游|档案|公安|思政|政法|机电|土建|文秘|财会|财经|税务|作物|畜牧)/;

export function selectMajorTextForEducation(
  rawRequirement: string,
  userEdu?: EducationLevel | '',
  majorByEducation?: { college?: string; bachelor?: string; master?: string; doctor?: string }
): string {
  if (majorByEducation && userEdu) {
    if (userEdu === 'doctor' && (majorByEducation.doctor || majorByEducation.master)) {
      return majorByEducation.doctor || majorByEducation.master || rawRequirement;
    }
    if (userEdu === 'master' && majorByEducation.master) {
      return majorByEducation.master;
    }
    if (userEdu === 'bachelor' && majorByEducation.bachelor) {
      return majorByEducation.bachelor;
    }
    if (userEdu === 'college' && majorByEducation.college) {
      return majorByEducation.college;
    }
  }

  const s = (rawRequirement || '').trim();
  if (!s || !userEdu) return s;

  const markerRe = /(大专|专科|本科|大学本科|硕士|硕士研究生|研究生|博士|博士研究生)\s*(?:专业)?\s*[：:]/g;
  const matches = [...s.matchAll(markerRe)];
  if (matches.length === 0) return s;

  const branches: Partial<Record<EducationLevel, string>> = {};
  for (let i = 0; i < matches.length; i++) {
    const label = matches[i][1];
    const start = (matches[i].index || 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index || s.length : s.length;
    const seg = s.slice(start, end).replace(/^[；;、,，\s]+|[；;、,，\s]+$/g, '').trim();
    if (!seg) continue;
    if (/博士/.test(label)) branches.doctor = seg;
    else if (/硕士|研究生/.test(label)) branches.master = seg;
    else if (/本科/.test(label)) branches.bachelor = seg;
    else if (/大专|专科/.test(label)) branches.college = seg;
  }

  if (userEdu === 'doctor') return branches.doctor || branches.master || s;
  if (userEdu === 'master') return branches.master || branches.bachelor || s;
  if (userEdu === 'bachelor') return branches.bachelor || s;
  if (userEdu === 'college') return branches.college || s;
  return s;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesExclusionSegment(excludedSeg: string, expanded: ExpandedMajorProfile): string | null {
  // 1) 代码排除（如 不含0809 / 不含080902）
  const exclCodes = extractMajorCodes(excludedSeg);
  for (const ec of exclCodes) {
    if (ec.length === 6 && expanded.exactCodes.includes(ec)) {
      return `代码 ${ec}`;
    }
    if (ec.length === 4 && (expanded.categoryCodes.includes(ec) || expanded.exactCodes.some((c) => c.startsWith(ec)))) {
      return `代码 ${ec} 类`;
    }
  }
  // 2) 带方向括号的精准排除（如 不含法律(非法学) / 不含学科教学(语文)）——含方向键的词仅按方向键精确比对，绝不退化匹配裸词“法律”误伤法律(法学)
  const rawExclParts = splitMajorClauseTokens(excludedSeg);
  const exclSpecs = rawExclParts
    .map((t) => extractSpecializationKey(t))
    .filter((x): x is string => Boolean(x));
  for (const sp of expanded.exactSpecs) {
    if (exclSpecs.includes(sp)) return sp;
  }
  // 3) 具体专业名或大类名排除（跳过已带细分方向键的条目，防“不含法律(非法学)”误杀“法律(法学)”）
  const exclTokens = rawExclParts
    .filter((t) => !extractSpecializationKey(t))
    .map((t) => normalizeMajorToken(t))
    .filter((t) => t.length >= 2);
  for (const et of exclTokens) {
    if (expanded.exactTerms.includes(et)) return et;
    if (et.endsWith('类') && expanded.categoryTerms.includes(et)) return et;
  }
  return null;
}

/**
 * 判断一条岗位或公告的“专业要求原文”是否与用户所学专业匹配（带严格有向校验、代码匹配、嵌套括号排除/收窄与方向区分）
 */
export function matchMajorRequirement(
  requirementText: string,
  expanded: ExpandedMajorProfile,
  isFromPositionTable = false,
  userEdu?: EducationLevel | '',
  majorByEducation?: { college?: string; bachelor?: string; master?: string; doctor?: string }
): MajorMatchOutcome {
  if (!expanded.rawMajors.length) {
    return { status: 'uncertain', kind: 'unknown', reason: '你尚未填写所学专业' };
  }

  const selected = selectMajorTextForEducation(requirementText, userEdu, majorByEducation);
  const clean = (selected || '').replace(/\s+/g, ' ').trim();
  if (!clean || /^[-—/\\无\s]+$/.test(clean)) {
    return {
      status: 'uncertain',
      kind: 'unknown',
      reason: isFromPositionTable ? '岗位表未写明专业要求，建议核对原文' : '正文未写明专业要求，请查看岗位表',
    };
  }

  // 1. 平衡括号扫描：区分 `不含/除外`（排除条款）与 `仅限/限`（仅收窄紧邻前置大类，不误抹掉并列兄弟专业与非专业限定词如“限全日制/限普通高等教育全日制本科”）
  const NON_MAJOR_LIMITER_RE =
    /^(?:普通高等教育|国民教育|国家承认|高等院校|高校|全日制|非全日制|应届|应届生|应届毕业生|往届|男性|女性|男|女|中共党员|党员|团员|本科|硕士|博士|大专|专科|研究生|学历|学位|第一学历|户籍|生源|山东|本省|本市|本县|具有|取得|持有|年龄|以上|以下|定向|退役|基层|工作经历|资格|证书|执业|英语|四级|六级|双一流|985|211|省属|市属|部属|公办|民办)/;
  const looksLikeMajorOrCode = (s: string): boolean => {
    if (extractMajorCodes(s).length > 0) return true;
    const tokens = splitMajorClauseTokens(s);
    for (const rawTok of tokens) {
      const norm = normalizeMajorToken(rawTok);
      if (!norm || norm.length < 2) continue;
      if (NON_MAJOR_LIMITER_RE.test(norm)) continue;
      if (norm.endsWith('类') || /(?:工程|技术|科学|医学|护理|教育|管理|经济|金融|法律|法学|会计|审计|设计|文学|语言|软件|网络|信息|数学|物理|化学|生物|地理|历史|政治|体育|音乐|美术|新闻|传播|心理|哲学|农学|林学|建筑|土木|机械|电气|电子|通信|自动化|材料|环境|能源|化工|药学|口腔|中医|临床|统计|财政|税务|工商|行政|公共|社会|档案|图书|旅游|物流|电商|测绘|地质|矿业|水利|交通|航空|航天|兵器|核|公安|安全|食品|纺织|轻工|海洋|水产|动物|植物|草业|园艺|艺术|戏剧|影视|舞蹈|播音|方向)$/.test(norm)) {
        return true;
      }
      for (const entry of MAJOR_TAXONOMY) {
        if (entry.category === norm || entry.categoryAliases.includes(norm) || entry.majors.includes(norm)) {
          return true;
        }
      }
    }
    return false;
  };
  const parenGroups = extractTopLevelParenGroups(clean);
  let effectiveClean = clean;

  // 从右向左处理，确保替换索引不漂移
  for (let gi = parenGroups.length - 1; gi >= 0; gi -= 1) {
    const grp = parenGroups[gi];
    const inner = grp.inner.trim();
    if (/^(?:不含|不包括|除去|不含以下|仅限非)/.test(inner) || /(?:除外|不招)$/.test(inner)) {
      const seg = inner
        .replace(/^(?:不含|不包括|除去|不含以下|仅限非)[：:\s]*/, '')
        .replace(/(?:除外|不招)$/, '')
        .trim();
      const hitExcl = matchesExclusionSegment(seg, expanded);
      if (hitExcl) {
        return {
          status: 'mismatch',
          kind: 'conflict',
          reason: `岗位明确排除「${hitExcl}」`,
        };
      }
      effectiveClean = effectiveClean.slice(0, grp.start) + ' ' + effectiveClean.slice(grp.end);
    } else if (/^(?:仅限|限|只限|限招)[：:\s]*/.test(inner) && !/方向[：:]?不限/.test(inner)) {
      const innerList = inner.replace(/^(?:仅限|限|只限|限招)[：:\s]*/, '').trim();
      if (NON_MAJOR_LIMITER_RE.test(innerList) || !looksLikeMajorOrCode(innerList)) {
        // 非专业约束括号（如 “法学类（限普通高等教育全日制本科）”）：剥离括号本身，保留外层专业大类！
        effectiveClean = effectiveClean.slice(0, grp.start) + ' ' + effectiveClean.slice(grp.end);
      } else if (innerList.length >= 2) {
        // 仅用收窄后的子专业替换紧邻该括号之前的单个并列专业项，保留同列其他兄弟专业（兼容 或/和/与/及/空白 且保护复合专名）
        const before = effectiveClean.slice(0, grp.start);
        let maskedBefore = before;
        for (const compound of COMPOUND_CONNECTOR_MAJORS) {
          if (maskedBefore.includes(compound)) {
            maskedBefore = maskedBefore.split(compound).join('x'.repeat(compound.length));
          }
        }
        let lastSepIdx = -1;
        const sepRe = /[、，,；;/|或和与及\s]/g;
        let sm: RegExpExecArray | null;
        while ((sm = sepRe.exec(maskedBefore)) !== null) {
          lastSepIdx = sm.index;
        }
        const keptPrefix = lastSepIdx >= 0 ? before.slice(0, lastSepIdx + 1) : '';
        effectiveClean = keptPrefix + innerList + effectiveClean.slice(grp.end);
      }
    }
  }

  const evalText = effectiveClean.trim();

  // 2. 严格区分带方向的专业（如 法律(非法学) vs 法律(法学)、学科教学(语文) vs 学科教学(数学)）
  if (expanded.lawNonLawOnly && /法律[（(]法学[)）]/.test(evalText) && !/法律[（(]非法学[)）]|法学类|法律硕士|法律(?![（(])/.test(evalText)) {
    return {
      status: 'mismatch',
      kind: 'conflict',
      reason: '岗位限法律（法学），不含法律（非法学）',
    };
  }
  if (expanded.lawLawOnly && /法律[（(]非法学[)）]/.test(evalText) && !/法律[（(]法学[)）]|法学类|法律硕士|法律(?![（(])/.test(evalText)) {
    return {
      status: 'mismatch',
      kind: 'conflict',
      reason: '岗位限法律（非法学），不含法律（法学）',
    };
  }
  const reqSpecs = splitMajorClauseTokens(evalText)
    .map((t) => extractSpecializationKey(t))
    .filter((x): x is string => Boolean(x));
  if (reqSpecs.length > 0 && expanded.exactSpecs.length > 0) {
    // 若双方都属于同一基础词（如“学科教学”）且岗位明确指定了细分方向，则必须方向一致！
    for (const userSpec of expanded.exactSpecs) {
      const base = userSpec.split('(')[0];
      const sameBaseReqs = reqSpecs.filter((rs) => rs.startsWith(`${base}(`));
      if (sameBaseReqs.length > 0) {
        if (sameBaseReqs.includes(userSpec)) {
          return { status: 'match', kind: 'exact', reason: `精准命中方向「${userSpec}」` };
        }
        // 若同列里没有其他大类兜底，直接判不符
        const hasOtherToken = splitMajorClauseTokens(evalText).some(
          (t) => !extractSpecializationKey(t)?.startsWith(`${base}(`)
        );
        if (!hasOtherToken) {
          return {
            status: 'mismatch',
            kind: 'conflict',
            reason: `方向不符：要求「${sameBaseReqs.join('/')}」，你为「${userSpec}」`,
          };
        }
      }
    }
  }

  // 3. 严格“专业不限”判断（P0-6：杜绝“临床医学（方向：不限）”“计算机类（0809）均可”误判不限！）
  const strippedOuter = evalText
    .replace(/^(?:专业(?:要求)?[：:\s]*)/, '')
    .replace(/[。；;，,\s]+$/g, '')
    .trim();
  const isUnlimited =
    (EXPLICIT_UNLIMITED_PHRASE_RE.test(evalText) && !/部分岗位不限专业/.test(evalText)) ||
    BARE_UNLIMITED_ONLY_RE.test(strippedOuter);
  if (isUnlimited) {
    return { status: 'match', kind: 'unlimited', reason: '明确注明专业不限' };
  }

  if (REFER_TABLE_RE.test(evalText) && evalText.length < 36) {
    return { status: 'uncertain', kind: 'unknown', reason: '专业要求写在附件岗位表中' };
  }

  // 4. 保护复合专名后拆分独立专业项
  const rawSegments = splitMajorClauseTokens(evalText);
  const rawTokens = rawSegments
    .map((t) => normalizeMajorToken(t))
    .filter((t) => t.length >= 2);

  // 4.1 精确 6 位国标专业代码匹配（对本硕重号代码需校验同行中文名不冲突，防止本科监狱学 030103 误中硕士宪法学 030103）
  const reqCodes = extractMajorCodes(evalText);
  for (const rc of reqCodes) {
    if (rc.length === 6 && expanded.exactCodes.includes(rc)) {
      if (COLLIDING_SIX_DIGIT_CODES.has(rc)) {
        const segWithCode = rawSegments.find((seg) => seg.includes(rc));
        const segNorm = segWithCode ? normalizeMajorToken(segWithCode) : '';
        if (segNorm.length >= 2 && !expanded.exactTerms.includes(segNorm)) {
          continue;
        }
      }
      return { status: 'match', kind: 'exact', reason: `国标专业代码精准匹配（${rc}）` };
    }
  }

  // 4.2 精确专业名匹配（严格等值 + 方向防穿 + 绝不把 “XX类” 当具体专业）
  for (const exact of expanded.exactTerms) {
    const hitSeg = rawSegments.find((seg) => {
      const tk = normalizeMajorToken(seg);
      if (!tk || tk.endsWith('类') || tk.endsWith('门类')) return false;
      if (tk !== exact) return false;
      // 若岗位段带具体方向（如 学科教学(语文)）而用户填了不同方向（学科教学(数学)），严禁退化命中裸词“学科教学”
      const segSpec = extractSpecializationKey(seg);
      if (segSpec && expanded.exactSpecs.length > 0 && !expanded.exactSpecs.includes(segSpec)) {
        const base = segSpec.split('(')[0];
        if (expanded.exactSpecs.some((us) => us.startsWith(`${base}(`))) return false;
      }
      return true;
    });
    if (hitSeg) {
      return { status: 'match', kind: 'exact', reason: `直接命中专业「${exact}」` };
    }
  }

  // 5. 专业大类匹配（仅当岗位写明 “XX类 / XX专业类 / XX及相关专业” 或 4 位专业类代码，严禁裸专业名互穿！P0-1）
  for (const rc of reqCodes) {
    if (rc.length === 4 && expanded.categoryCodes.includes(rc)) {
      // 若岗位段同时写明了中文类别名（如“0402 体育学类”），确认中文类别名未与用户归属大类冲突（防本硕 4 位重号误中）
      const segWithCode = rawSegments.find((seg) => seg.includes(rc));
      const segNorm = segWithCode ? normalizeMajorToken(segWithCode) : '';
      if (
        segNorm.length >= 3 &&
        segNorm.endsWith('类') &&
        expanded.categoryTerms.length > 0 &&
        !expanded.categoryTerms.includes(segNorm)
      ) {
        continue;
      }
      return { status: 'match', kind: 'category', reason: `符合专业类代码（${rc}）` };
    }
  }
  for (const cat of expanded.categoryTerms) {
    if (cat.length < 2) continue;
    const catCore = cat.replace(/(?:及相关专业|相关专业|专业类|类)$/, '');
    if (catCore.length < 2) continue;
    const escapedCore = escapeRegExp(catCore);
    const catPattern = new RegExp(
      `(?:^|[、,，;；\\s(（/与及和])${escapedCore}(?:类|专业类|及相关专业|相关专业|门类)(?:$|[、,，;；\\s)）/|（(])`
    );
    const tokenHit = rawTokens.some(
      (tk) => tk === `${catCore}类` || tk === `${catCore}专业类` || tk === `${catCore}相关`
    );
    if (catPattern.test(evalText) || tokenHit) {
      return {
        status: 'match',
        kind: 'category',
        reason: `符合大类「${catCore}类」`,
      };
    }
  }

  // 6. 学科门类放宽匹配（如“工学门类”“理工类”“经管类”“医药卫生类”）
  for (const disc of expanded.disciplineTerms) {
    if (disc.length < 2) continue;
    const discCore = disc.replace(/(?:门类|类|科)$/, '');
    if (discCore.length < 2) continue;
    const escapedDisc = escapeRegExp(discCore);
    const isBroadToken = rawTokens.some(
      (tk) => tk === disc || tk === `${discCore}类` || tk === `${discCore}门类` || tk === `${discCore}科`
    );
    const broadRe = new RegExp(
      `(?:^|[、,，;；\\s(（/])${escapedDisc}(?:门类|类|科)(?:$|[、,，;；\\s)）/|（(])`
    );
    if (isBroadToken || broadRe.test(evalText)) {
      return { status: 'match', kind: 'discipline', reason: `符合学科门类「${disc}」` };
    }
  }

  // 7. 未命中时，确认原文确实明确列出了其他具体专业才判 conflict；否则保守标 unknown 防误杀
  if (
    (/相关专业$/.test(evalText) && evalText.length <= 8) ||
    /符合岗位|满足岗位|与岗位相符|详见/.test(evalText)
  ) {
    return {
      status: 'uncertain',
      kind: 'unknown',
      reason: `专业表述较宽泛（${evalText.slice(0, 22)}），建议人工核对`,
    };
  }

  if (SPECIFIC_MAJOR_SIGNAL_RE.test(evalText) && (isFromPositionTable || rawTokens.length > 0)) {
    const shortReq = evalText.length > 26 ? `${evalText.slice(0, 26)}…` : evalText;
    return { status: 'mismatch', kind: 'conflict', reason: `要求专业「${shortReq}」` };
  }

  return { status: 'uncertain', kind: 'unknown', reason: '专业要求未完全识别，建议核对原文' };
}
