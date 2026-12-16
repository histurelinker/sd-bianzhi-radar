import * as cheerio from 'cheerio';
import * as XLSX from 'xlsx';
import yauzl from 'yauzl';
import {
  AttachmentInfo,
  DocumentKind,
  PositionRow,
  TableCoverage,
} from '../../shared/types';
import { collapseCjkSpaces, isGarbagePositionRow } from '../../shared/matcher';
import { smartFetchBinary } from '../crawler/http-client';

// 动态加载纯 JS 文档解析库（绕过 pdf-parse@1.1.1 根入口自测文件读取缺陷）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const WordExtractor = require('word-extractor') as new () => {
  extract(input: Buffer | string): Promise<{ getBody(): string; getHeaders?(): string }>;
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfParse = require('pdf-parse/lib/pdf-parse.js') as (
  buf: Buffer,
  opts?: { max?: number }
) => Promise<{ text: string; numpages: number }>;

// 强非岗位表文档（申请表、登记表、介绍信、简历、联系方式、承诺书、成绩单、名单、核减取消等）— 不可被通用“招聘/简章”词反向覆盖！
const APPLICATION_FORM_RE =
  /(报名登记表|报名信息汇总表|报名表|应聘登记表|信息登记表|人员登记表|登记表|申请表|推荐表|个人简历|应聘(?:人员)?简历|简历模板|简历表|诚信承诺书|承诺书|体检标准|体检表|政审表|考察表|同意报考证明|同意应聘|同意报考|介绍信|单位同意|亲属关系|证明材料模板|联系方式|通讯录|专业参考目录|专业指导目录|学科专业目录|回避|流程图|操作指南|系统说明|照片处理|笔试大纲|考试大纲|准考证)/;

const EXAM_RESULT_DOC_RE =
  /(综合成绩|笔试成绩|面试成绩|总成绩|成绩单|成绩公示|成绩名单|拟聘用|录用名单|公示名单|面试名单|进入面试|入围名单|考察名单|体检名单|面试方案|报名情况|报名人数|报录比)/;

const ADJUSTMENT_DOC_RE = /(核减计划|计划核减|岗位核减|取消岗位|岗位取消|核减汇总|核减表|取消表)/;

const STRICT_POSITION_TABLE_RE =
  /(岗位汇总表|岗位表|岗位需求表|岗位计划表|岗位一览表|岗位目录|岗位明细|招聘岗位表|职位表|职位汇总表|职位目录|引才岗位表|需求汇总表|需求计划表|招聘计划表|岗位信息表)/;

const SOFT_POSITION_DOC_RE =
  /(岗位汇总|岗位需求|岗位计划|岗位一览|招聘岗位|招聘计划|职位汇总|引才岗位|需求汇总|需求计划|计划表|一览表|岗位信息|招聘简章|招聘公告)/;

export function classifyAttachmentDocumentKind(title: string, ext: AttachmentInfo['ext']): DocumentKind {
  const t = (title || '').replace(/\s+/g, '');
  if (EXAM_RESULT_DOC_RE.test(t) && !STRICT_POSITION_TABLE_RE.test(t)) {
    return 'exam_result';
  }
  if (ADJUSTMENT_DOC_RE.test(t) && !STRICT_POSITION_TABLE_RE.test(t)) {
    return 'adjustment';
  }
  if (APPLICATION_FORM_RE.test(t) && !STRICT_POSITION_TABLE_RE.test(t)) {
    return 'application_form';
  }
  if (STRICT_POSITION_TABLE_RE.test(t)) {
    return 'position_table';
  }
  if (SOFT_POSITION_DOC_RE.test(t)) {
    return /(简章|公告)/.test(t) && (ext === 'doc' || ext === 'docx' || ext === 'pdf')
      ? 'recruitment_notice'
      : 'position_table';
  }
  if (ext === 'xlsx' || ext === 'xls') {
    return 'position_table';
  }
  if (ext === 'docx' || ext === 'doc' || ext === 'pdf') {
    return 'recruitment_notice';
  }
  return 'unknown';
}

function detectExtFromUrlOrTitle(url: string, title: string): AttachmentInfo['ext'] {
  const probe = `${url.split('?')[0]} ${title}`.toLowerCase();
  if (/\.xlsx\b/.test(probe)) return 'xlsx';
  if (/\.xls\b/.test(probe)) return 'xls';
  if (/\.docx\b/.test(probe)) return 'docx';
  if (/\.doc\b/.test(probe)) return 'doc';
  if (/\.pdf\b/.test(probe)) return 'pdf';
  if (/\.(zip|rar|7z)\b/.test(probe)) return 'zip';
  if (/\.(png|jpe?g|gif|bmp|webp)\b/.test(probe)) return 'image';
  return 'other';
}

function resolveAttachmentUrl(href: string, baseUrl: string): string | null {
  const trimmed = (href || '').trim();
  if (!trimmed || /^(javascript:|mailto:|tel:|#)/i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed, baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * 从公告网页 HTML 中提取所有附件链接，通过 DocumentKind 精准过滤报名表/申请表/简历/成绩表
 */
export function extractAttachmentLinks(html: string, pageUrl: string): AttachmentInfo[] {
  const $ = cheerio.load(html);
  const containers = [
    '.TRS_Editor',
    '#zoom',
    '.article-content',
    '.art-content',
    '.v_news_content',
    '.news_con',
    '.content-body',
    'article',
    'body',
  ];
  let $scope: ReturnType<typeof $> = $('body');
  for (const sel of containers) {
    const found = $(sel).first();
    if (found.length && found.text().trim().length >= 60) {
      $scope = found;
      break;
    }
  }

  const seen = new Set<string>();
  const results: AttachmentInfo[] = [];

  $scope.find('a[href]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const title = ($(el).text() || $(el).attr('title') || '').replace(/\s+/g, ' ').trim();
    const absUrl = resolveAttachmentUrl(href, pageUrl);
    if (!absUrl || seen.has(absUrl)) return;

    const ext = detectExtFromUrlOrTitle(absUrl, title);
    const looksLikeFile =
      ext !== 'other' ||
      /download|attach|file|upload|fj|down|appendix/i.test(absUrl) ||
      /(附件|岗位表|职位表|汇总表|计划表|需求表|简章)/.test(title);
    if (!looksLikeFile) return;

    if (ext === 'other' && !/(岗位|职位|计划表|需求表|汇总表|一览表|附件)/.test(title)) {
      return;
    }

    seen.add(absUrl);
    const displayTitle = title || decodeURIComponent(absUrl.split('/').pop() || '招聘附件').slice(0, 60);
    const documentKind = classifyAttachmentDocumentKind(displayTitle, ext);
    const isPositionTable = documentKind === 'position_table' || documentKind === 'recruitment_notice';

    const parseStatus: AttachmentInfo['parseStatus'] = !isPositionTable
      ? 'skipped'
      : ext === 'zip' || ext === 'image' || ext === 'other'
      ? 'unsupported'
      : 'pending';

    results.push({
      title: displayTitle,
      url: absUrl,
      ext,
      documentKind,
      isPositionTable,
      parseStatus,
      parsedRowCount: 0,
      errorHint:
        parseStatus === 'unsupported'
          ? ext === 'zip'
            ? '压缩包附件请点击直接下载查看'
            : ext === 'image'
            ? '图片格式岗位表无法直接识字，请点击查看原图'
            : '非标准表格链接，请点击直接查看'
          : undefined,
    });
  });

  const scoreAtt = (a: AttachmentInfo): number => {
    let sc = 0;
    if (a.documentKind === 'position_table') sc += 60;
    else if (a.documentKind === 'recruitment_notice') sc += 30;
    if (STRICT_POSITION_TABLE_RE.test(a.title)) sc += 30;
    if (a.ext === 'xlsx' || a.ext === 'xls') sc += 25;
    else if (a.ext === 'docx') sc += 15;
    else if (a.ext === 'doc' || a.ext === 'pdf') sc += 10;
    return sc;
  };
  results.sort((a, b) => scoreAtt(b) - scoreAtt(a));
  return results.slice(0, 16);
}

// ==================== 通用二维表格 -> PositionRow[] 标准化映射 ====================

interface MajorColSpec {
  idx: number;
  branch: 'all' | 'college' | 'bachelor' | 'master' | 'doctor';
}

interface ColumnMap {
  unit: number;
  postName: number;
  headcount: number;
  education: number;
  degree: number;
  professionalTitle: number;
  majorCols: MajorColSpec[];
  age: number;
  gradStatus: number;
  political: number;
  workExp: number;
  other: number[];
}

function cleanCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function parseHeadcountCell(s: string): number | null {
  const m = s.match(/(\d{1,4})/);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 && n <= 5000 ? n : null;
}

function scoreHeaderCell(cell: string): string | null {
  const c = cell.replace(/\s+/g, '');
  if (!c || c.length > 28) return null;
  // 排除明显非岗位表字段（成绩、核减、个人简历字段）
  if (/(准考证|笔试成绩|面试成绩|总成绩|综合成绩|成绩$|名次|排名|原计划|核减|取消计划|身份证|家庭成员|手机|电话|邮箱|出生日期|婚否|籍贯|民族)/.test(c)) {
    return null;
  }
  if (/(岗位名称|职位名称|招聘岗位|岗位及代码|拟聘岗位|岗位类别|岗位$|职位$|工种|招聘职位)/.test(c)) return 'postName';
  if (/(招聘单位|用人单位|单位名称|招录机关|主管部门|用人部门|所属部门|部门|院系|学院|科室|单位$)/.test(c)) return 'unit';
  if (/(招聘人数|计划数|招录人数|人数|计划$|名额|拟聘人数|招聘数量)/.test(c)) return 'headcount';
  if (/(专业要求|所需专业|专业名称|学科专业|专业大类|本科专业|硕士专业|研究生专业|博士专业|大专专业|专科专业|专业$|学科$|专业方向)/.test(c)) {
    return 'major';
  }
  if (/^(?:学位|学位要求|最高学位|所需学位|相应学位)$/.test(c)) return 'degree';
  if (/(学历|学位|文化程度)/.test(c)) return 'education';
  if (/(岗位等级|职称要求|职称|专业技术职务|专业技术职称|职务等级|岗位级别|职级)/.test(c)) return 'professionalTitle';
  if (/(年龄|出生年月)/.test(c)) return 'age';
  if (/(应届|毕业生类型|招聘对象|招录对象|人员范围|身份)/.test(c)) return 'gradStatus';
  if (/(政治面貌|党员)/.test(c)) return 'political';
  if (/(工作经历|工作年限|基层工作|从业经历|任职经历|行业经验|相关经验|工作经验|资历要求)/.test(c)) return 'workExp';
  if (/(其他条件|资格条件|岗位条件|其他要求|备注|说明|证书|外语|户籍|性别|岗位职责|任职要求|任职条件|招聘条件|应聘条件)/.test(c)) {
    return 'other';
  }
  return null;
}

function inferMajorBranchFromHeader(headerText: string): MajorColSpec['branch'] {
  const h = headerText.replace(/\s+/g, '');
  if (/(博士)/.test(h) && !/(硕士|本科|大专)/.test(h)) return 'doctor';
  if (/(硕士|研究生)/.test(h) && !/(本科|大专|博士)/.test(h)) return 'master';
  if (/(本科|学士)/.test(h) && !/(硕士|研究生|博士|大专)/.test(h)) return 'bachelor';
  if (/(大专|专科)/.test(h) && !/(本科|硕士|研究生)/.test(h)) return 'college';
  return 'all';
}

/**
 * 解析单格内带学历前缀的分段专业文本（如 “本科：工商管理类、经济学类 研究生：不限专业”）
 */
export function extractInlineMajorByEducation(
  majorText: string
): PositionRow['majorByEducation'] | undefined {
  const s = (majorText || '').trim();
  if (!s) return undefined;
  const markerRe = /(大专|专科|本科|大学本科|硕士|硕士研究生|研究生|博士|博士研究生)\s*(?:专业)?\s*[：:]/g;
  const matches = [...s.matchAll(markerRe)];
  if (matches.length === 0) return undefined;

  const out: NonNullable<PositionRow['majorByEducation']> = {};
  for (let i = 0; i < matches.length; i++) {
    const label = matches[i][1];
    const start = (matches[i].index || 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index || s.length : s.length;
    const seg = s
      .slice(start, end)
      .replace(/^[；;、,，\s]+|[；;、,，\s]+$/g, '')
      .trim();
    if (!seg) continue;
    if (/博士/.test(label)) out.doctor = out.doctor ? `${out.doctor}；${seg}` : seg;
    else if (/硕士|研究生/.test(label)) out.master = out.master ? `${out.master}；${seg}` : seg;
    else if (/本科/.test(label)) out.bachelor = out.bachelor ? `${out.bachelor}；${seg}` : seg;
    else if (/大专|专科/.test(label)) out.college = out.college ? `${out.college}；${seg}` : seg;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 表级文档类型验证：强力拒收成绩表、核减/取消表、个人报名申请表/履历表
 */
function detectMatrixDocumentKind(
  sourceName: string,
  headerText: string,
  sampleRowsText: string
): DocumentKind {
  const titleKind = classifyAttachmentDocumentKind(sourceName, 'other');
  if (titleKind === 'exam_result' || titleKind === 'adjustment' || titleKind === 'application_form') {
    return titleKind;
  }

  // 表头强负证据：成绩单 / 拟聘名单 / 报名情况统计表
  if (
    /(准考证号|综合成绩|笔试成绩|面试成绩|总成绩|考试总分|名次|排名|体检结果|考察结果|报名人数|报考人数|通过人数|缴费人数|报录比)/.test(
      headerText
    ) ||
    (/姓名/.test(headerText) && /(成绩|笔试|面试|考察|体检|准考证|拟聘|录用)/.test(headerText))
  ) {
    return 'exam_result';
  }

  // 表头强负证据：核减 / 取消计划表
  if (/(原计划|核减计划|核减人数|核减后|取消原因|核减情况|取消招聘计划)/.test(headerText)) {
    return 'adjustment';
  }

  // 内容强负证据：个人报名表 / 申请表 / 履历表（键值表结构）
  const formSignals = [
    /家庭主要成员|主要社会关系/,
    /奖惩情况|何时何地受过何种奖励/,
    /个人简历|学习及工作经历|学习经历.*工作经历/,
    /身份证号(?:码)?/,
    /授奖单位及国别|主要学术成果|代表性论著/,
    /婚姻状况|健康状况|政治面貌.*民族|户籍地址/,
    /本人承诺|诚信承诺|单位审核意见|贴照片处/,
  ];
  let formHits = 0;
  const fullProbe = `${headerText} ${sampleRowsText}`;
  for (const re of formSignals) {
    if (re.test(fullProbe)) formHits += 1;
  }
  if (formHits >= 2) {
    return 'application_form';
  }

  return 'position_table';
}

/**
 * 将任意二维网格（来自 HTML table / Excel sheet / Word docx table）智能识别表头并转换为标准 PositionRow[]
 * 自动兼容：顶部标题行、双行合并表头、多专业列、单位列纵向合并空单元格、底部合计行过滤，以及非岗位表硬拒收
 */
export function parseMatrixToPositions(
  matrix: string[][],
  sourceName: string,
  maxRows = 500
): PositionRow[] {
  if (!matrix || matrix.length < 2) return [];

  // 先做整表级个人申请表/成绩表/核减表预检
  const topSampleText = matrix
    .slice(0, 14)
    .map((r) => (r || []).map(cleanCell).filter(Boolean).join(' '))
    .join('\n');
  const preKind = detectMatrixDocumentKind(sourceName, topSampleText.slice(0, 600), topSampleText);
  if (preKind !== 'position_table') {
    return [];
  }

  let bestHeaderIdx = -1;
  let bestScore = 0;
  let bestColMap: ColumnMap | null = null;
  let headerSpan = 1;

  const limit = Math.min(10, matrix.length - 1);
  for (let r = 0; r < limit; r++) {
    const row = matrix[r] || [];
    const nextRow = matrix[r + 1] || [];
    const maxCols = Math.max(row.length, nextRow.length);

    for (const span of [1, 2]) {
      if (span === 2 && r + 1 >= matrix.length) continue;
      if (span === 2 && /^(1|01|A01|G01)$/i.test(cleanCell(nextRow[0]))) continue;

      const headerJoined = [
        ...row.map(cleanCell),
        ...(span === 2 ? nextRow.map(cleanCell) : []),
      ].join(' ');
      if (detectMatrixDocumentKind(sourceName, headerJoined, '') !== 'position_table') {
        continue;
      }

      const map: ColumnMap = {
        unit: -1,
        postName: -1,
        headcount: -1,
        education: -1,
        degree: -1,
        professionalTitle: -1,
        majorCols: [],
        age: -1,
        gradStatus: -1,
        political: -1,
        workExp: -1,
        other: [],
      };
      let hits = 0;
      let hasCore = 0;
      let hasQualOrPlan = 0;

      for (let c = 0; c < maxCols; c++) {
        const c1 = cleanCell(row[c]);
        const c2 = span === 2 ? cleanCell(nextRow[c]) : '';
        const merged = span === 2 && c2 && c2 !== c1 ? `${c1}${c2}` : c1 || c2;
        const kind = (c2 && scoreHeaderCell(c2)) || scoreHeaderCell(merged);
        if (!kind) continue;

        if (kind === 'major') {
          const branch = inferMajorBranchFromHeader(merged);
          if (!map.majorCols.some((m) => m.idx === c)) {
            if (map.majorCols.length === 0) hasCore += 1;
            map.majorCols.push({ idx: c, branch });
            hits += 1;
            hasQualOrPlan += 1;
          }
        } else if (kind === 'other') {
          if (!map.other.includes(c)) map.other.push(c);
          hits += 1;
          hasQualOrPlan += 1;
        } else if (map[kind as keyof Omit<ColumnMap, 'other' | 'majorCols'>] === -1) {
          (map[kind as keyof Omit<ColumnMap, 'other' | 'majorCols'>] as number) = c;
          hits += 1;
          if (kind === 'postName' || kind === 'education' || kind === 'unit') {
            hasCore += 1;
          }
          if (
            kind === 'education' ||
            kind === 'degree' ||
            kind === 'headcount' ||
            kind === 'professionalTitle' ||
            kind === 'age' ||
            kind === 'workExp'
          ) {
            hasQualOrPlan += 1;
          }
        } else if (kind === 'education' && !map.other.includes(c)) {
          map.other.push(c);
          hasQualOrPlan += 1;
        } else if (kind === 'workExp' && !map.other.includes(c)) {
          map.other.push(c);
          hasQualOrPlan += 1;
        }
      }

      // 必须是真正岗位表：至少命中 2 个核心列，且必须至少有 1 个资格/计划列（杜绝“单位+岗位+准考证+成绩”冒充岗位表！）
      const valid =
        hasCore >= 2 &&
        hasQualOrPlan >= 1 &&
        (map.majorCols.length > 0 || map.education !== -1 || map.postName !== -1);
      const score = valid
        ? hits * 10 + hasCore * 5 + hasQualOrPlan * 4 + (span === 1 ? 2 : 0)
        : 0;
      if (score > bestScore) {
        bestScore = score;
        bestHeaderIdx = r;
        bestColMap = map;
        headerSpan = span;
      }
    }
  }

  if (bestHeaderIdx === -1 || !bestColMap) return [];

  const positions: PositionRow[] = [];
  let lastUnit = '';
  let lastPost = '';

  for (let r = bestHeaderIdx + headerSpan; r < matrix.length && positions.length < maxRows; r++) {
    const row = matrix[r] || [];
    const cells = row.map(cleanCell);
    const joined = cells.filter(Boolean).join(' ');
    if (!joined || joined.length < 4) continue;
    if (/^(合\s*计|总\s*计|小\s*计|注[：:]|说明[：:]|备注[：:])/.test(joined)) continue;
    // 跳过跨页/分段重复出现的精确表头行（严格整格锚定，避免把“农学院 + 专业技术岗位”误当表头）
    const isExactHeaderCell = (val: string, re: RegExp) => re.test(val.replace(/\s+/g, ''));
    let repeatedHeaderHits = 0;
    if (
      bestColMap.unit !== -1 &&
      isExactHeaderCell(
        cells[bestColMap.unit] || '',
        /^(?:招聘单位|用人单位|单位名称|招录机关|主管部门|用人部门|所属部门|部门|院系|学院|科室|单位)$/
      )
    ) {
      repeatedHeaderHits++;
    }
    if (
      bestColMap.postName !== -1 &&
      isExactHeaderCell(
        cells[bestColMap.postName] || '',
        /^(?:岗位名称|职位名称|招聘岗位|岗位及代码|拟聘岗位|岗位类别|岗位|职位|工种|招聘职位)$/
      )
    ) {
      repeatedHeaderHits++;
    }
    if (
      bestColMap.education !== -1 &&
      isExactHeaderCell(cells[bestColMap.education] || '', /^(?:学历|学历要求|学历及学位|学历学位|文化程度)$/)
    ) {
      repeatedHeaderHits++;
    }
    if (
      bestColMap.majorCols.length > 0 &&
      isExactHeaderCell(
        cells[bestColMap.majorCols[0].idx] || '',
        /^(?:专业|专业要求|所需专业|专业名称|招聘专业名称|学科专业|专业大类|本科专业|硕士专业|研究生专业|博士专业|专业方向)$/
      )
    ) {
      repeatedHeaderHits++;
    }
    if (repeatedHeaderHits >= 2) continue;

    let unit = bestColMap.unit !== -1 ? cells[bestColMap.unit] || '' : '';
    let postName = bestColMap.postName !== -1 ? cells[bestColMap.postName] || '' : '';
    const headcountStr = bestColMap.headcount !== -1 ? cells[bestColMap.headcount] || '' : '';
    let education = bestColMap.education !== -1 ? cells[bestColMap.education] || '' : '';
    const degree = bestColMap.degree !== -1 ? cells[bestColMap.degree] || '' : '';
    if (degree && !/^(?:无|不限|-|—|\/)$/.test(degree)) {
      const eduC = collapseCjkSpaces(education);
      const degC = collapseCjkSpaces(degree);
      if (!education) {
        education = degree;
      } else if (!eduC.includes(degC.replace(/学位$/, ''))) {
        education = `${education}（${degree}）`;
      }
    }
    const professionalTitle =
      bestColMap.professionalTitle !== -1 ? cells[bestColMap.professionalTitle] || '' : '';
    let age = bestColMap.age !== -1 ? cells[bestColMap.age] || '' : '';
    const gradStatus = bestColMap.gradStatus !== -1 ? cells[bestColMap.gradStatus] || '' : '';
    const political = bestColMap.political !== -1 ? cells[bestColMap.political] || '' : '';
    let workExp = bestColMap.workExp !== -1 ? cells[bestColMap.workExp] || '' : '';
    const other = bestColMap.other
      .map((ci) => cells[ci] || '')
      .filter(Boolean)
      .join('；');

    // 合并多专业列 + 提取学历专属专业分支
    let major = '';
    const majorByEducation: NonNullable<PositionRow['majorByEducation']> = {};
    if (bestColMap.majorCols.length === 1) {
      major = cells[bestColMap.majorCols[0].idx] || '';
      const inlineBranches = extractInlineMajorByEducation(major);
      if (inlineBranches) Object.assign(majorByEducation, inlineBranches);
      else if (bestColMap.majorCols[0].branch !== 'all' && major) {
        majorByEducation[bestColMap.majorCols[0].branch] = major;
      }
    } else if (bestColMap.majorCols.length > 1) {
      const parts: string[] = [];
      for (const mc of bestColMap.majorCols) {
        const val = cells[mc.idx] || '';
        if (!val || /^[-—/无]$/.test(val)) continue;
        if (mc.branch !== 'all') {
          majorByEducation[mc.branch] = majorByEducation[mc.branch]
            ? `${majorByEducation[mc.branch]}；${val}`
            : val;
          const label =
            mc.branch === 'doctor'
              ? '博士'
              : mc.branch === 'master'
              ? '研究生'
              : mc.branch === 'bachelor'
              ? '本科'
              : '大专';
          parts.push(`${label}：${val}`);
        } else {
          const inline = extractInlineMajorByEducation(val);
          if (inline) Object.assign(majorByEducation, inline);
          parts.push(val);
        }
      }
      major = parts.join('；');
    }

    // 针对国企“任职资格”打包单列（如 1.学历学位：... 2.专业：... 3.工作经验：...），自动拆分回填对应结构化字段
    const packedSource = other || joined;
    if (!education && packedSource) {
      const mEdu = packedSource.match(/(?:^|\s|\d[.、])学历(?:学位)?(?:要求)?[：:]([^；;\n。]{2,40})/);
      if (mEdu) education = mEdu[1].trim();
    }
    if (!major && packedSource) {
      const mMaj = packedSource.match(/(?:^|\s|\d[.、])专业(?:要求)?[：:]([^；;\n。]{2,150})/);
      if (mMaj) major = mMaj[1].trim();
    }
    if (!workExp && packedSource) {
      const mWork = packedSource.match(/(?:^|\s|\d[.、])工作经[历验](?:要求)?[：:]([^；;\n。]{2,120})/);
      if (mWork) workExp = mWork[1].trim();
    }
    if (!age && packedSource) {
      const mAge = packedSource.match(/(?:^|\s|\d[.、])年龄(?:要求)?[：:]([^；;\n。]{2,40})/);
      if (mAge) age = mAge[1].trim();
    }

    // 纵向合并单位列/岗位列兜底继承（即便原表未显式写合并元数据也能准确继承）
    if (unit) lastUnit = unit;
    else if (lastUnit && (postName || major || education)) unit = lastUnit;

    if (postName) lastPost = postName;
    else if (!unit && lastPost && (major || education)) postName = lastPost;

    // 过滤空壳无效行与表单键值碎片行（如学历列居然是“性别/工作单位/授奖单位”）
    if (!postName && !major && !education) continue;
    if (!postName && !unit && joined.length > 180) continue;
    if (/^(性别|民族|出生年月|身份证号|工作单位|授奖单位|家庭成员|联系电话)$/.test(education)) continue;
    if (/^\d{9,16}$/.test(postName)) continue; // 拦截准考证号冒充岗位名

    const candidateRow: PositionRow = {
      rowIndex: positions.length + 1,
      sourceName,
      unit: unit.slice(0, 80),
      postName: (postName || `岗位${positions.length + 1}`).slice(0, 80),
      headcount: parseHeadcountCell(headcountStr),
      education: education.slice(0, 120),
      professionalTitle: professionalTitle.slice(0, 80),
      major: major.slice(0, 500),
      ...(Object.keys(majorByEducation).length > 0 ? { majorByEducation } : {}),
      age: age.slice(0, 80),
      gradStatus: gradStatus.slice(0, 100),
      political: political.slice(0, 60),
      workExp: workExp.slice(0, 200),
      other: other.slice(0, 1200),
      rawText: joined.slice(0, 1500),
    };
    if (isGarbagePositionRow(candidateRow)) continue;
    positions.push(candidateRow);
  }

  return positions;
}

/**
 * 1. 从网页正文 HTML 直接提取内嵌 <table> 岗位表（完整支持 rowspan + colspan 二维还原）
 */
export function extractHtmlPositionTables(html: string): PositionRow[] {
  const $ = cheerio.load(html);
  const allRows: PositionRow[] = [];
  let tableIdx = 0;

  $('table').each((_, tbl) => {
    // 跳过嵌套外层大布局表（含内嵌子 table 且行数极少）
    const trList = $(tbl).find('tr').filter((__, tr) => $(tr).closest('table')[0] === tbl);
    if (trList.length < 2) return;

    const grid: string[][] = [];
    const occupied: boolean[][] = [];
    const ensureRow = (r: number) => {
      if (!grid[r]) grid[r] = [];
      if (!occupied[r]) occupied[r] = [];
    };

    trList.each((rIdx, tr) => {
      ensureRow(rIdx);
      let colCursor = 0;
      $(tr)
        .children('th, td')
        .each((__, cell) => {
          while (occupied[rIdx][colCursor]) colCursor += 1;
          const text = $(cell).text().replace(/\s+/g, ' ').trim();
          const colspan = Math.min(12, Math.max(1, Number($(cell).attr('colspan') || 1)));
          const rowspan = Math.min(50, Math.max(1, Number($(cell).attr('rowspan') || 1)));

          for (let dr = 0; dr < rowspan; dr++) {
            const rr = rIdx + dr;
            ensureRow(rr);
            for (let dc = 0; dc < colspan; dc++) {
              const cc = colCursor + dc;
              occupied[rr][cc] = true;
              // 纵向 rowspan 还原单元格值防列错位；横向 colspan 在表头前 4 行同步文字，数据行仅首格保留
              if (dc === 0) {
                grid[rr][cc] = text;
              } else {
                grid[rr][cc] = rIdx <= 3 ? text : '';
              }
            }
          }
          colCursor += colspan;
        });
    });

    const matrix = grid
      .map((row) => row.map((c) => c || ''))
      .filter((row) => row.some((c) => c.length > 0));

    if (matrix.length >= 2) {
      tableIdx += 1;
      const parsed = parseMatrixToPositions(matrix, `网页岗位表${tableIdx}`);
      allRows.push(...parsed);
    }
  });

  return allRows.slice(0, 500);
}

/**
 * 2. 解析 Excel (.xlsx / .xls) 缓冲区（完整读取 ws['!merges'] 还原纵向与表头合并单元格）
 */
export function parseExcelBuffer(
  buf: Buffer,
  sourceName: string
): { positions: PositionRow[]; textLines: string[] } {
  const wb = XLSX.read(buf, { type: 'buffer', cellDates: false });
  const positions: PositionRow[] = [];
  const textLines: string[] = [];

  for (const sheetName of wb.SheetNames.slice(0, 8)) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' }) as unknown[][];
    const strMatrix = rawMatrix.map((row) => (Array.isArray(row) ? row.map(cleanCell) : []));

    // 还原 Excel 合并单元格（ws['!merges']）
    const merges = (ws['!merges'] || []) as XLSX.Range[];
    for (const mg of merges) {
      const sr = mg.s.r;
      const sc = mg.s.c;
      const er = Math.min(mg.e.r, strMatrix.length - 1);
      const ec = mg.e.c;
      if (sr < 0 || sr >= strMatrix.length) continue;
      const val = cleanCell(strMatrix[sr]?.[sc]);
      if (!val) continue;

      // 纵向合并：向下完整填充；表头区（前 8 行）仅对短表头文字（≤24字）做横向填充，避免跨列公司简介横幅污染所有列！
      for (let r = sr; r <= er; r++) {
        if (!strMatrix[r]) strMatrix[r] = [];
        for (let c = sc; c <= ec; c++) {
          if (r === sr && c === sc) continue;
          if (c === sc) {
            if (!strMatrix[r][c]) strMatrix[r][c] = val;
          } else if (sr <= 8 && r === sr && val.length <= 24) {
            if (!strMatrix[r][c]) strMatrix[r][c] = val;
          }
        }
      }
    }

    const label = wb.SheetNames.length > 1 ? `${sourceName}·${sheetName}` : sourceName;
    const rows = parseMatrixToPositions(strMatrix, label);
    positions.push(...rows);

    for (const r of strMatrix.slice(0, 40)) {
      const line = r.filter(Boolean).join(' ');
      if (line.length >= 6) textLines.push(line);
    }
  }

  return { positions: positions.slice(0, 600), textLines };
}

/**
 * 读取 .docx ZIP 包中的 word/document.xml
 */
function readDocxDocumentXml(buf: Buffer): Promise<string | null> {
  return new Promise((resolve) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        resolve(null);
        return;
      }
      let settled = false;
      const finish = (val: string | null) => {
        if (settled) return;
        settled = true;
        try {
          zipfile.close();
        } catch {
          // ignore
        }
        resolve(val);
      };

      zipfile.on('error', () => finish(null));
      zipfile.on('end', () => finish(null));
      zipfile.on('entry', (entry) => {
        if (entry.fileName === 'word/document.xml') {
          zipfile.openReadStream(entry, (openErr, stream) => {
            if (openErr || !stream) {
              finish(null);
              return;
            }
            const chunks: Buffer[] = [];
            stream.on('data', (c: Buffer) => chunks.push(c));
            stream.on('end', () => finish(Buffer.concat(chunks).toString('utf-8')));
            stream.on('error', () => finish(null));
          });
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.readEntry();
    });
  });
}

/**
 * 3. 解析新版 Word (.docx) 表格与正文文本（同时支持 w:gridSpan 横向合并与 w:vMerge 纵向合并！）
 */
export async function parseDocxBuffer(
  buf: Buffer,
  sourceName: string
): Promise<{ positions: PositionRow[]; textLines: string[] }> {
  const xml = await readDocxDocumentXml(buf);
  const positions: PositionRow[] = [];
  const textLines: string[] = [];

  if (xml) {
    const $ = cheerio.load(xml, { xmlMode: true });
    $('w\\:tbl').each((idx, tbl) => {
      const matrix: string[][] = [];
      const activeVMergeText: string[] = [];

      $(tbl)
        .children('w\\:tr')
        .each((rIdx, tr) => {
          const row: string[] = [];
          let colIdx = 0;
          $(tr)
            .children('w\\:tc')
            .each((__, tc) => {
              const cellText = $(tc)
                .find('w\\:t')
                .map((___, t) => $(t).text())
                .get()
                .join('')
                .replace(/\s+/g, ' ')
                .trim();
              const tcPr = $(tc).children('w\\:tcPr');
              const gridSpan = Math.min(
                12,
                Math.max(1, Number(tcPr.find('w\\:gridSpan').attr('w:val') || 1))
              );
              const vMergeEl = tcPr.find('w\\:vMerge');
              const hasVMerge = vMergeEl.length > 0;
              const vMergeVal = vMergeEl.attr('w:val') || '';

              let effectiveText = cellText;
              if (hasVMerge) {
                if (vMergeVal === 'restart') {
                  activeVMergeText[colIdx] = cellText;
                } else {
                  // <w:vMerge/> 或 w:val="continue"：继承上方合并单元格文本
                  effectiveText = cellText || activeVMergeText[colIdx] || '';
                }
              } else {
                activeVMergeText[colIdx] = cellText;
              }

              row.push(effectiveText);
              for (let k = 1; k < gridSpan; k++) {
                row.push(rIdx <= 3 ? effectiveText : '');
                if (!hasVMerge) activeVMergeText[colIdx + k] = '';
              }
              colIdx += gridSpan;
            });
          if (row.some((c) => c.length > 0)) matrix.push(row);
        });
      if (matrix.length >= 2) {
        const parsed = parseMatrixToPositions(matrix, idx > 0 ? `${sourceName}·表${idx + 1}` : sourceName);
        positions.push(...parsed);
      }
    });

    $('w\\:p').each((_, p) => {
      const line = $(p)
        .find('w\\:t')
        .map((__, t) => $(t).text())
        .get()
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (line.length >= 4) textLines.push(line);
    });
  }

  return { positions: positions.slice(0, 600), textLines: textLines.slice(0, 400) };
}

/**
 * 从纯文本（.doc / .pdf）中尝试拆出 Tab/多空格分隔的表格行
 */
function parseStructuredLinesToPositions(lines: string[], sourceName: string): PositionRow[] {
  const matrix: string[][] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cols = trimmed.includes('\t')
      ? trimmed.split('\t').map(cleanCell)
      : trimmed.split(/\s{2,}/).map(cleanCell);
    if (cols.length >= 3) {
      matrix.push(cols);
    }
  }
  return parseMatrixToPositions(matrix, sourceName);
}

/**
 * 4. 解析老版 Word (.doc) 缓冲区（纯 JS word-extractor）
 */
export async function parseDocBuffer(
  buf: Buffer,
  sourceName: string
): Promise<{ positions: PositionRow[]; textLines: string[] }> {
  const extractor = new WordExtractor();
  const doc = await extractor.extract(buf);
  const body = doc.getBody() || '';
  const textLines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 2);
  const positions = parseStructuredLinesToPositions(textLines, sourceName);
  return { positions: positions.slice(0, 500), textLines: textLines.slice(0, 400) };
}

/**
 * 5. 解析文字版 PDF (.pdf) 缓冲区（扫描件自动检测并返回 isScanned=true）
 */
export async function parsePdfBuffer(
  buf: Buffer,
  sourceName: string
): Promise<{ positions: PositionRow[]; textLines: string[]; isScanned: boolean }> {
  const parsed = await pdfParse(buf, { max: 35 });
  const raw = (parsed.text || '').trim();
  const chineseOrAlnum = raw.replace(/[\s\p{P}]/gu, '');
  if (chineseOrAlnum.length < 40) {
    return { positions: [], textLines: [], isScanned: true };
  }
  const textLines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 2);
  const positions = parseStructuredLinesToPositions(textLines, sourceName);
  return { positions: positions.slice(0, 500), textLines: textLines.slice(0, 400), isScanned: false };
}

/**
 * 计算当前公告的岗位表解析覆盖完整性（防止仅拆了部分附件就对整篇公告误判“全部不符合”）
 */
export function computeTableCoverage(
  attachments: AttachmentInfo[],
  positions: PositionRow[],
  hasTableInBody = false
): TableCoverage {
  const posAtts = (attachments || []).filter((a) => a.isPositionTable);
  if (posAtts.length === 0) {
    if (positions.length > 0 && hasTableInBody) return 'complete';
    return positions.length > 0 ? 'complete' : 'unknown';
  }

  const hasUnresolved = posAtts.some(
    (a) =>
      a.parseStatus === 'pending' ||
      a.parseStatus === 'failed' ||
      a.parseStatus === 'unsupported' ||
      (a.documentKind === 'position_table' && a.parseStatus === 'parsed' && a.parsedRowCount === 0)
  );
  if (positions.length >= 600) return 'partial';
  if (hasUnresolved) {
    return positions.length > 0 ? 'partial' : 'unknown';
  }
  return positions.length > 0 ? 'complete' : 'unknown';
}

export interface AttachmentParseResult {
  attachments: AttachmentInfo[];
  positions: PositionRow[];
  extraTextLines: string[];
  coverage: TableCoverage;
}

/**
 * 下载并解析公告中的岗位表附件（最多解析前 5 个高优先级岗位表附件，失败绝不抛异常影响主流程）
 */
export async function downloadAndParseAttachments(
  attachments: AttachmentInfo[],
  pageUrl: string,
  bypassProxy: boolean,
  hasTableInBody = false
): Promise<AttachmentParseResult> {
  const updated: AttachmentInfo[] = attachments.map((a) => ({ ...a }));
  const allPositions: PositionRow[] = [];
  const extraTextLines: string[] = [];

  let parsedCount = 0;
  for (const att of updated) {
    if (!att.isPositionTable || att.parseStatus !== 'pending') continue;
    if (parsedCount >= 5) break;
    parsedCount += 1;

    try {
      const resp = await smartFetchBinary(att.url, {
        timeoutMs: 14000,
        maxBytes: 6_500_000,
        referer: pageUrl,
        bypassProxy,
      });

      if (resp.status < 200 || resp.status >= 400 || resp.buffer.length < 128) {
        att.parseStatus = 'failed';
        att.errorHint = `附件下载返回 HTTP ${resp.status}，请点原文直接下载`;
        continue;
      }

      const headAscii = resp.buffer.subarray(0, 128).toString('utf-8').toLowerCase();
      if (/^\s*<(?:!doctype|html|head|script)/i.test(headAscii)) {
        att.parseStatus = 'failed';
        att.errorHint = '附件需要从官网页面点击下载，无法后台直下';
        continue;
      }

      let realExt = att.ext;
      const magicHex = resp.buffer.subarray(0, 4).toString('hex');
      if (magicHex === '25504446') realExt = 'pdf';
      else if (magicHex === 'd0cf11e0') {
        if (realExt !== 'xls' && realExt !== 'doc') realExt = att.title.toLowerCase().includes('xls') ? 'xls' : 'doc';
      } else if (magicHex === '504b0304') {
        if (realExt !== 'xlsx' && realExt !== 'docx') realExt = att.title.toLowerCase().includes('doc') ? 'docx' : 'xlsx';
      }

      if (realExt === 'xlsx' || realExt === 'xls') {
        const res = parseExcelBuffer(resp.buffer, att.title);
        allPositions.push(...res.positions);
        extraTextLines.push(...res.textLines);
        att.parseStatus = res.positions.length > 0 ? 'parsed' : 'unsupported';
        att.parsedRowCount = res.positions.length;
        if (res.positions.length === 0) {
          att.errorHint = '未识别为标准分列岗位表（或属非岗位表格），建议点原件核对';
        }
      } else if (realExt === 'docx') {
        const res = await parseDocxBuffer(resp.buffer, att.title);
        allPositions.push(...res.positions);
        extraTextLines.push(...res.textLines);
        att.parseStatus = res.positions.length > 0 || res.textLines.length > 10 ? 'parsed' : 'unsupported';
        att.parsedRowCount = res.positions.length;
        if (res.positions.length === 0 && res.textLines.length > 10) {
          att.errorHint = '已读取文档正文门槛，未发现标准分列岗位表';
        }
      } else if (realExt === 'doc') {
        const res = await parseDocBuffer(resp.buffer, att.title);
        allPositions.push(...res.positions);
        extraTextLines.push(...res.textLines);
        att.parseStatus = res.positions.length > 0 || res.textLines.length > 10 ? 'parsed' : 'unsupported';
        att.parsedRowCount = res.positions.length;
        if (res.positions.length === 0) {
          att.errorHint =
            res.textLines.length > 10
              ? '已提取旧版 Word 正文门槛，复杂表格建议点开原文档核对'
              : '旧版 .doc 排版较复杂，建议点开原文档核对';
        }
      } else if (realExt === 'pdf') {
        const res = await parsePdfBuffer(resp.buffer, att.title);
        if (res.isScanned) {
          att.parseStatus = 'unsupported';
          att.errorHint = '该 PDF 为扫描图片，无法自动识字，请点击直接打开查看';
        } else {
          allPositions.push(...res.positions);
          extraTextLines.push(...res.textLines);
          att.parseStatus = 'parsed';
          att.parsedRowCount = res.positions.length;
          if (res.positions.length === 0) {
            att.errorHint = '已提取 PDF 文字门槛，分列岗位明细建议打开原件查看';
          }
        }
      } else {
        att.parseStatus = 'unsupported';
        att.errorHint = '该附件格式暂不支持自动拆表，请直接点击下载查看';
      }
    } catch (e) {
      att.parseStatus = 'failed';
      const msg = e instanceof Error ? e.message : String(e);
      att.errorHint = msg.slice(0, 60);
    }
  }

  const finalPositions = allPositions.slice(0, 600);
  return {
    attachments: updated,
    positions: finalPositions,
    extraTextLines: extraTextLines.slice(0, 400),
    coverage: computeTableCoverage(updated, finalPositions, hasTableInBody),
  };
}
