import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import * as XLSX from 'xlsx';
import yauzl from 'yauzl';
import { buildPositionKey } from '../../shared/constants';
import {
  AttachmentInfo,
  DocumentKind,
  PositionRow,
  TableCoverage,
} from '../../shared/types';
import { collapseCjkSpaces, isGarbagePositionRow } from '../../shared/matcher';
import { smartFetchBinary } from '../crawler/http-client';
import {
  runIsolatedAttachmentWorker,
  WorkerDocResult,
  WorkerDocxResult,
  WorkerExcelResult,
  WorkerPdfResult,
  WorkerZipResult,
} from './worker-client';

// 仅在单元测试/无 worker 兜底时使用的纯 JS Word 解析器
// eslint-disable-next-line @typescript-eslint/no-var-requires
const WordExtractor = require('word-extractor') as new () => {
  extract(input: Buffer | string): Promise<{ getBody(): string; getHeaders?(): string }>;
};

const MAX_POSITIONS_PER_NOTICE = 2000;
const MAX_SHEETS_PER_WORKBOOK = 20;

// 强非岗位表文档（补齐“报名汇总表” P1-3）
const APPLICATION_FORM_RE =
  /(报名登记表|报名信息汇总表|报名汇总表|报名表|应聘登记表|信息登记表|人员登记表|登记表|申请表|推荐表|个人简历|应聘(?:人员)?简历|简历模板|简历表|诚信承诺书|承诺书|体检标准|体检表|政审表|考察表|同意报考证明|同意应聘|同意报考|介绍信|单位同意|亲属关系|证明材料模板|联系方式|通讯录|专业参考目录|专业指导目录|学科专业目录|回避|流程图|操作指南|系统说明|照片处理|笔试大纲|考试大纲|准考证)/;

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
  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'et') {
    return 'position_table';
  }
  if (ext === 'docx' || ext === 'doc' || ext === 'pdf' || ext === 'wps') {
    return 'recruitment_notice';
  }
  return 'unknown';
}

function detectExtFromUrlOrTitle(url: string, title: string): AttachmentInfo['ext'] {
  const probe = `${url.split('?')[0]} ${title}`.toLowerCase();
  if (/\.xlsx\b/.test(probe)) return 'xlsx';
  if (/\.xls\b/.test(probe)) return 'xls';
  if (/\.csv\b/.test(probe)) return 'csv';
  if (/\.docx\b/.test(probe)) return 'docx';
  if (/\.doc\b/.test(probe)) return 'doc';
  if (/\.wps\b/.test(probe)) return 'wps';
  if (/\.et\b/.test(probe)) return 'et';
  if (/\.pdf\b/.test(probe)) return 'pdf';
  if (/\.(zip|rar|7z)\b/.test(probe)) return 'zip';
  if (/\.(png|jpe?g|gif|bmp|webp)\b/.test(probe)) return 'image';
  return 'other';
}

function resolveAttachmentUrl(href: string, baseUrl: string): string | null {
  const trimmed = (href || '').trim();
  if (!trimmed || /^(javascript:|mailto:|tel:|#|data:)/i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed, baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * 从公告网页 HTML 中提取全部附件、外层兄弟附件栏、内嵌招聘长图与外部网盘链接（修复 P0-6 / P1-3）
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

  // 同时纳入兄弟/外层常见独立附件区（如 .attachment / #fj / .fujian / .file-list，P1-3）
  const $extraAttachAreas = $(
    '.attachment, .attachments, .fujian, .fj, #fujian, #fj, .file-list, .appendix, .down-list, .article-attach'
  );

  const seen = new Set<string>();
  const results: AttachmentInfo[] = [];

  const collectAnchor = (_: number, el: unknown) => {
    const $el = $(el as Parameters<typeof $>[0]);
    const href = $el.attr('href') || '';
    const title = ($el.text() || $el.attr('title') || '').replace(/\s+/g, ' ').trim();
    const absUrl = resolveAttachmentUrl(href, pageUrl);
    if (!absUrl || seen.has(absUrl)) return;

    const ext = detectExtFromUrlOrTitle(absUrl, title);
    const isDynamicDownloadUrl =
      /download|attach|downfile|wbfileid|fileid|appendix|getfile|fujian|upload/i.test(absUrl);
    const isNetdiskUrl = /(pan\.baidu\.com|pan\.quark\.cn|alipan\.com|aliyundrive\.com|docs\.qq\.com|kdocs\.cn)/i.test(
      absUrl
    );
    const looksLikeFile =
      ext !== 'other' ||
      isDynamicDownloadUrl ||
      isNetdiskUrl ||
      /(附件|岗位表|职位表|汇总表|计划表|需求表|简章)/.test(title);
    if (!looksLikeFile) return;

    if (ext === 'other' && !isNetdiskUrl && !/(岗位|职位|计划表|需求表|汇总表|一览表|附件|下载)/.test(title)) {
      return;
    }

    seen.add(absUrl);
    const displayTitle =
      title ||
      (isNetdiskUrl
        ? '外部网盘岗位附件（点击前往下载）'
        : decodeURIComponent(absUrl.split('/').pop() || '招聘附件').slice(0, 60));
    const documentKind = classifyAttachmentDocumentKind(displayTitle, ext);
    const isPositionTable = documentKind === 'position_table' || documentKind === 'recruitment_notice';

    // 修复 P0-6：对动态无后缀下载链接（ext='other' 且命中下载路径）和 .zip 放行 pending，进入魔数嗅探与解压！
    const canTryParse =
      isPositionTable &&
      !isNetdiskUrl &&
      (ext === 'xlsx' ||
        ext === 'xls' ||
        ext === 'csv' ||
        ext === 'docx' ||
        ext === 'doc' ||
        ext === 'pdf' ||
        ext === 'zip' ||
        ext === 'wps' ||
        ext === 'et' ||
        (ext === 'other' && isDynamicDownloadUrl));

    const parseStatus: AttachmentInfo['parseStatus'] = !isPositionTable
      ? 'skipped'
      : canTryParse
      ? 'pending'
      : 'unsupported';

    results.push({
      title: displayTitle,
      url: absUrl,
      ext,
      documentKind,
      isPositionTable,
      parseStatus,
      parsedRowCount: 0,
      sourcePageUrl: pageUrl,
      errorHint: isNetdiskUrl
        ? '外部网盘链接，请点开按正文提取码下载'
        : parseStatus === 'unsupported'
        ? ext === 'image'
          ? '图片型公告/岗位表，可在详情页放大预览或使用本地识图'
          : '非标准表格链接，请点击直接查看'
        : undefined,
    });
  };

  $scope.find('a[href]').each(collectAnchor);
  $extraAttachAreas.find('a[href]').each(collectAnchor);

  // 收集正文内嵌招聘长图/图片岗位表（支持 data-src 懒加载，过滤小图标/二维码/装饰图 H08）
  const imgUrls: AttachmentInfo[] = [];
  $scope.find('img').each((idx, el) => {
    const $img = $(el);
    const rawSrc = $img.attr('data-src') || $img.attr('data-original') || $img.attr('src') || '';
    const absUrl = resolveAttachmentUrl(rawSrc, pageUrl);
    if (!absUrl || seen.has(absUrl)) return;
    const alt = ($img.attr('alt') || $img.attr('title') || '').trim();
    if (/(logo|icon|banner|qrcode|erweima|wechat|weixin|avatar|arrow|button|divider|spacer|bg\.|print|share|close)/i.test(`${absUrl} ${alt}`)) {
      return;
    }
    const wAttr = Number($img.attr('width') || 0);
    const hAttr = Number($img.attr('height') || 0);
    if ((wAttr > 0 && wAttr < 160) || (hAttr > 0 && hAttr < 120)) return;
    if (/\.gif(\?|$)/i.test(absUrl)) return;
    seen.add(absUrl);
    imgUrls.push({
      title: alt || `公告内嵌图片 ${idx + 1}`,
      url: absUrl,
      ext: 'image',
      documentKind: 'unknown',
      isPositionTable: false,
      parseStatus: 'skipped',
      parsedRowCount: 0,
      sourcePageUrl: pageUrl,
      isInlineImage: true,
    });
  });

  const scoreAtt = (a: AttachmentInfo): number => {
    let sc = 0;
    if (a.documentKind === 'position_table') sc += 60;
    else if (a.documentKind === 'recruitment_notice') sc += 30;
    if (STRICT_POSITION_TABLE_RE.test(a.title)) sc += 30;
    if (a.ext === 'xlsx' || a.ext === 'xls' || a.ext === 'csv') sc += 25;
    else if (a.ext === 'docx') sc += 15;
    else if (a.ext === 'doc' || a.ext === 'pdf' || a.ext === 'zip') sc += 12;
    else if (a.ext === 'other' && a.parseStatus === 'pending') sc += 10;
    return sc;
  };
  results.sort((a, b) => scoreAtt(b) - scoreAtt(a));

  return [...results.slice(0, 14), ...imgUrls.slice(0, 8)];
}

// ==================== 通用二维表格 -> PositionRow[] 标准化映射 ====================

interface MajorColSpec {
  idx: number;
  branch: 'all' | 'college' | 'bachelor' | 'master' | 'doctor';
}

interface ColumnMap {
  positionCode: number;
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
  gender: number;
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
  if (/(准考证|笔试成绩|面试成绩|总成绩|综合成绩|成绩$|名次|排名|原计划|核减|取消计划|身份证|家庭成员|手机|电话|邮箱|出生日期|婚否|籍贯|民族)/.test(c)) {
    return null;
  }
  if (/^(?:岗位代码|职位代码|岗位编号|职位编号|招聘代码|代码)$/.test(c)) return 'positionCode';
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
  if (/^(?:性别|性别要求)$/.test(c)) return 'gender';
  if (/(其他条件|资格条件|岗位条件|其他要求|备注|说明|证书|外语|户籍|岗位职责|任职要求|任职条件|招聘条件|应聘条件)/.test(c)) {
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
 * 表级文档类型验证：严格区分“真正表头行”与“表外说明/数据行”，根治 P0-6 官方岗位汇总表被误拒！
 */
function detectMatrixDocumentKind(
  sourceName: string,
  headerRowOnlyText: string,
  sampleRowsText: string
): DocumentKind {
  const titleKind = classifyAttachmentDocumentKind(sourceName, 'other');
  if (titleKind === 'exam_result' || titleKind === 'adjustment' || titleKind === 'application_form') {
    return titleKind;
  }

  if (headerRowOnlyText) {
    if (
      /(准考证号|综合成绩|笔试成绩|面试成绩|总成绩|考试总分|名次|排名|体检结果|考察结果|报名人数|报考人数|通过人数|缴费人数|报录比)/.test(
        headerRowOnlyText
      ) ||
      (/姓名/.test(headerRowOnlyText) && /(成绩|笔试|面试|考察|体检|准考证|拟聘|录用)/.test(headerRowOnlyText))
    ) {
      return 'exam_result';
    }
    if (/(原计划|核减计划|核减人数|核减后|取消原因|核减情况|取消招聘计划)/.test(headerRowOnlyText)) {
      return 'adjustment';
    }
  }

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
  const fullProbe = `${headerRowOnlyText} ${sampleRowsText}`;
  for (const re of formSignals) {
    if (re.test(fullProbe)) formHits += 1;
  }
  if (formHits >= 2) {
    return 'application_form';
  }

  return 'position_table';
}

export interface MatrixParseDetail {
  positions: PositionRow[];
  preHeaderNotes: string[];
  truncated: boolean;
}

export function parseMatrixWithMeta(
  matrix: string[][],
  sourceName: string,
  maxRows = MAX_POSITIONS_PER_NOTICE
): MatrixParseDetail {
  if (!matrix || matrix.length < 2) {
    return { positions: [], preHeaderNotes: [], truncated: false };
  }

  // 修复 P0-6：预检阶段只传入 sampleRowsText 检测个人申请表，严禁把前 14 行说明/数据行当成 headerText 触发核减/成绩误杀！
  const topSampleText = matrix
    .slice(0, 14)
    .map((r) => (r || []).map(cleanCell).filter(Boolean).join(' '))
    .join('\n');
  const preKind = detectMatrixDocumentKind(sourceName, '', topSampleText);
  if (preKind !== 'position_table') {
    return { positions: [], preHeaderNotes: [], truncated: false };
  }

  let bestHeaderIdx = -1;
  let bestScore = 0;
  let bestColMap: ColumnMap | null = null;
  let headerSpan = 1;

  const limit = Math.min(12, matrix.length - 1);
  for (let r = 0; r < limit; r++) {
    const row = matrix[r] || [];
    const nextRow = matrix[r + 1] || [];
    const nextRow2 = matrix[r + 2] || [];
    const maxCols = Math.max(row.length, nextRow.length, nextRow2.length);

    // 支持 1 / 2 / 3 行多级合并表头（P1-3）
    for (const span of [1, 2, 3]) {
      if (r + span >= matrix.length) continue;
      if (span >= 2 && /^(1|01|A01|G01)$/i.test(cleanCell(nextRow[0]))) continue;
      if (span === 3 && /^(1|01|A01|G01)$/i.test(cleanCell(nextRow2[0]))) continue;

      const headerJoined = [
        ...row.map(cleanCell),
        ...(span >= 2 ? nextRow.map(cleanCell) : []),
        ...(span === 3 ? nextRow2.map(cleanCell) : []),
      ].join(' ');
      if (detectMatrixDocumentKind(sourceName, headerJoined, '') !== 'position_table') {
        continue;
      }

      const map: ColumnMap = {
        positionCode: -1,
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
        gender: -1,
        other: [],
      };
      let hits = 0;
      let hasCore = 0;
      let hasQualOrPlan = 0;

      for (let c = 0; c < maxCols; c++) {
        const c1 = cleanCell(row[c]);
        const c2 = span >= 2 ? cleanCell(nextRow[c]) : '';
        const c3 = span === 3 ? cleanCell(nextRow2[c]) : '';
        const parts = [c1, c2 !== c1 ? c2 : '', c3 !== c2 && c3 !== c1 ? c3 : ''].filter(Boolean);
        const merged = parts.join('');
        const leaf = c3 || c2 || c1;
        const kind = (leaf && scoreHeaderCell(leaf)) || scoreHeaderCell(merged);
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
        } else if ((kind === 'education' || kind === 'workExp') && !map.other.includes(c)) {
          map.other.push(c);
          hasQualOrPlan += 1;
        }
      }

      const valid =
        hasCore >= 2 &&
        hasQualOrPlan >= 1 &&
        (map.majorCols.length > 0 || map.education !== -1 || map.postName !== -1);
      const score = valid
        ? hits * 10 + hasCore * 5 + hasQualOrPlan * 4 + (span === 1 ? 2 : span === 2 ? 1 : 0)
        : 0;
      if (score > bestScore) {
        bestScore = score;
        bestHeaderIdx = r;
        bestColMap = map;
        headerSpan = span;
      }
    }
  }

  if (bestHeaderIdx === -1 || !bestColMap) {
    return { positions: [], preHeaderNotes: [], truncated: false };
  }

  // 仅收集表头之前的标题/说明行（严禁把数据行塞回公告级条件 H02！）
  const preHeaderNotes = matrix
    .slice(0, bestHeaderIdx)
    .map((r) => (r || []).map(cleanCell).filter(Boolean).join(' '))
    .filter((s) => s.length >= 6);

  const positions: PositionRow[] = [];
  let lastUnit = '';
  let lastPost = '';
  let truncated = false;

  for (let r = bestHeaderIdx + headerSpan; r < matrix.length; r++) {
    if (positions.length >= maxRows) {
      truncated = true;
      break;
    }
    const row = matrix[r] || [];
    const cells = row.map(cleanCell);
    const joined = cells.filter(Boolean).join(' ');
    if (!joined || joined.length < 4) continue;
    if (/^(合\s*计|总\s*计|小\s*计|注[：:]|说明[：:]|备注[：:])/.test(joined)) continue;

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

    const positionCode = bestColMap.positionCode !== -1 ? cells[bestColMap.positionCode] || '' : '';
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
    const gender = bestColMap.gender !== -1 ? cells[bestColMap.gender] || '' : '';
    const other = bestColMap.other
      .map((ci) => cells[ci] || '')
      .filter(Boolean)
      .join('；');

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

    const origUnitEmpty = !unit;
    if (unit) lastUnit = unit;
    else if (lastUnit && (postName || major || education)) unit = lastUnit;

    if (postName) lastPost = postName;
    else if (origUnitEmpty && lastPost && (major || education)) postName = lastPost;

    if (!postName && !major && !education) continue;
    if (!postName && !unit && joined.length > 180) continue;
    if (/^(性别|民族|出生年月|身份证号|工作单位|授奖单位|家庭成员|联系电话)$/.test(education)) continue;
    if (/^\d{9,16}$/.test(postName)) continue;

    const candidateRow: PositionRow = {
      rowIndex: positions.length + 1,
      ...(positionCode ? { positionCode: positionCode.slice(0, 40) } : {}),
      sourceName,
      unit: unit.slice(0, 80),
      postName: (postName || `岗位${positions.length + 1}`).slice(0, 80),
      headcount: parseHeadcountCell(headcountStr),
      education: education.slice(0, 120),
      ...(degree ? { degree: degree.slice(0, 60) } : {}),
      professionalTitle: professionalTitle.slice(0, 80),
      major: major.slice(0, 500),
      ...(Object.keys(majorByEducation).length > 0 ? { majorByEducation } : {}),
      age: age.slice(0, 80),
      gradStatus: gradStatus.slice(0, 100),
      political: political.slice(0, 60),
      workExp: workExp.slice(0, 200),
      ...(gender ? { gender: gender.slice(0, 24) } : {}),
      other: other.slice(0, 1200),
      rawText: joined.slice(0, 1500),
    };
    candidateRow.positionKey = buildPositionKey(candidateRow);
    if (isGarbagePositionRow(candidateRow)) continue;
    positions.push(candidateRow);
  }

  return { positions, preHeaderNotes, truncated };
}

export function parseMatrixToPositions(
  matrix: string[][],
  sourceName: string,
  maxRows = MAX_POSITIONS_PER_NOTICE
): PositionRow[] {
  return parseMatrixWithMeta(matrix, sourceName, maxRows).positions;
}

export function sanitizeStoredPositions(rows: PositionRow[]): PositionRow[] {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const cleaned: PositionRow[] = [];
  const seenExact = new Set<string>();
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    if (isGarbagePositionRow(r)) continue;
    const exactKey = [
      r.sourceName || '',
      r.positionCode || '',
      r.unit || '',
      r.postName || '',
      r.headcount ?? '',
      r.education || '',
      r.degree || '',
      r.major || '',
      r.age || '',
      r.gradStatus || '',
      r.political || '',
      r.workExp || '',
      r.other || '',
    ].join('\u0001');
    if (seenExact.has(exactKey)) continue;
    seenExact.add(exactKey);
    cleaned.push({
      ...r,
      rowIndex: cleaned.length + 1,
      positionKey: r.positionKey || buildPositionKey(r),
    });
  }
  return cleaned;
}

/**
 * 1. 从公告 HTML 正文直接抽取内嵌 `<table>` 岗位表（支持二维 rowspan/colspan 展开）
 */
export function extractHtmlTablesPositions(html: string): PositionRow[] {
  const $ = cheerio.load(html);
  const all: PositionRow[] = [];

  $('table').each((tblIdx, tbl) => {
    const grid: string[][] = [];
    const occupied: boolean[][] = [];
    // 仅取当前表格直属行（不把嵌套子表格行拉平污染外层表）
    const $rows = $(tbl).children('thead, tbody, tfoot').children('tr').add($(tbl).children('tr'));
    if ($rows.length < 2) return;

    $rows.each((rIdx, tr) => {
      if (!grid[rIdx]) grid[rIdx] = [];
      if (!occupied[rIdx]) occupied[rIdx] = [];
      let colCursor = 0;

      $(tr)
        .children('th, td')
        .each((_, cell) => {
          while (occupied[rIdx][colCursor]) colCursor += 1;
          const text = cleanCell($(cell).text());
          const rowspan = Math.max(1, Math.min(30, Number($(cell).attr('rowspan')) || 1));
          const colspan = Math.max(1, Math.min(20, Number($(cell).attr('colspan')) || 1));

          for (let dr = 0; dr < rowspan; dr += 1) {
            const rr = rIdx + dr;
            if (!grid[rr]) grid[rr] = [];
            if (!occupied[rr]) occupied[rr] = [];
            for (let dc = 0; dc < colspan; dc += 1) {
              const cc = colCursor + dc;
              occupied[rr][cc] = true;
              grid[rr][cc] = text;
            }
          }
          colCursor += colspan;
        });
    });

    const parsed = parseMatrixToPositions(grid, `正文表格${tblIdx + 1}`);
    all.push(...parsed);
  });

  return all.slice(0, MAX_POSITIONS_PER_NOTICE);
}

/**
 * 2. 同步解析 Excel（用于单测或快速调用，修复 !merges 相对 !ref 偏移，不再把数据行塞入公告级门槛）
 */
export function parseExcelBuffer(
  buf: Buffer,
  sourceName: string
): { positions: PositionRow[]; textLines: string[]; truncated?: boolean } {
  const wb = XLSX.read(buf, { type: 'buffer', cellDates: false, cellText: true, sheetRows: 2600 });
  const positions: PositionRow[] = [];
  const textLines: string[] = [];
  let truncated = wb.SheetNames.length > MAX_SHEETS_PER_WORKBOOK;

  for (const sheetName of wb.SheetNames.slice(0, MAX_SHEETS_PER_WORKBOOK)) {
    const ws = wb.Sheets[sheetName];
    if (!ws || !ws['!ref']) continue;

    const range = XLSX.utils.decode_range(ws['!ref']);
    const startR = range.s.r;
    const startC = range.s.c;
    const rowCount = Math.min(range.e.r - startR + 1, 2600);
    const colCount = Math.min(range.e.c - startC + 1, 60);
    if (range.e.r - startR + 1 > 2600) truncated = true;
    if (rowCount < 2 || colCount < 2) continue;

    const strMatrix: string[][] = Array.from({ length: rowCount }, () => Array(colCount).fill(''));
    for (let r = 0; r < rowCount; r += 1) {
      for (let c = 0; c < colCount; c += 1) {
        const addr = XLSX.utils.encode_cell({ r: startR + r, c: startC + c });
        const cell = ws[addr];
        if (!cell) continue;
        strMatrix[r][c] = cleanCell(cell.w !== undefined ? cell.w : cell.v);
      }
    }

    const merges = ws['!merges'] || [];
    for (const m of merges) {
      const mr1 = m.s.r - startR;
      const mc1 = m.s.c - startC;
      const mr2 = Math.min(m.e.r - startR, rowCount - 1);
      const mc2 = Math.min(m.e.c - startC, colCount - 1);
      if (mr1 < 0 || mc1 < 0 || mr1 >= rowCount || mc1 >= colCount) continue;
      const val = strMatrix[mr1][mc1];
      if (!val || (mr2 - mr1 + 1) * (mc2 - mc1 + 1) > 300) continue;
      for (let r = Math.max(0, mr1); r <= mr2; r += 1) {
        for (let c = Math.max(0, mc1); c <= mc2; c += 1) {
          if (!strMatrix[r][c]) strMatrix[r][c] = val;
        }
      }
    }

    const nonEmpty = strMatrix.filter((row) => row.some(Boolean));
    const label = wb.SheetNames.length > 1 ? `${sourceName}·${sheetName}` : sourceName;
    const detail = parseMatrixWithMeta(nonEmpty, label, MAX_POSITIONS_PER_NOTICE - positions.length);
    positions.push(...detail.positions);
    // H02：仅把表头之前的说明行收集进 textLines，绝不把岗位数据行塞入公告级门槛！
    textLines.push(...detail.preHeaderNotes);
    if (detail.truncated) truncated = true;
    if (positions.length >= MAX_POSITIONS_PER_NOTICE) {
      truncated = true;
      break;
    }
  }

  return { positions: positions.slice(0, MAX_POSITIONS_PER_NOTICE), textLines, truncated };
}

function readDocxDocumentXml(buf: Buffer): Promise<string | null> {
  return new Promise((resolve) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        resolve(null);
        return;
      }
      // 关键修复：yauzl.fromBuffer 不会触发 'close'，必须在 stream 'end' / zipfile 'end' 立即结算，防止永久挂起死锁！
      let settled = false;
      const done = (xml: string | null) => {
        if (settled) return;
        settled = true;
        try {
          zipfile.close();
        } catch {
          // ignore
        }
        resolve(xml);
      };
      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        if (settled) return;
        if (entry.fileName === 'word/document.xml') {
          zipfile.openReadStream(entry, (sErr, stream) => {
            if (sErr || !stream) {
              done(null);
              return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            stream.on('data', (c: Buffer) => {
              if (settled) return;
              size += c.length;
              if (size > 12 * 1024 * 1024) {
                stream.destroy();
                done(null);
                return;
              }
              chunks.push(c);
            });
            stream.on('end', () => {
              done(Buffer.concat(chunks).toString('utf-8'));
            });
            stream.on('error', () => done(null));
          });
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.on('end', () => done(null));
      zipfile.on('error', () => done(null));
    });
  });
}

function isWorkerSpawnUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /ENOENT|Cannot find module.*attachment-worker|worker script.*not found/i.test(msg);
}

export async function parseDocxBuffer(
  buf: Buffer,
  sourceName: string
): Promise<{ positions: PositionRow[]; textLines: string[]; truncated?: boolean }> {
  try {
    const wRes = await runIsolatedAttachmentWorker<WorkerDocxResult>('docx', buf, sourceName);
    if (!wRes.ok) {
      throw new Error(wRes.error || 'DOCX 隔离子进程解析失败');
    }
    const positions: PositionRow[] = [];
    let truncated = false;
    for (const matrix of wRes.matrices || []) {
      const d = parseMatrixWithMeta(matrix, sourceName, MAX_POSITIONS_PER_NOTICE - positions.length);
      positions.push(...d.positions);
      if (d.truncated) truncated = true;
    }
    return { positions, textLines: (wRes.textLines || []).slice(0, 400), truncated };
  } catch (err) {
    // R2-B1：仅在隔离 worker 脚本缺失/无法拉起时回退主进程；超时/强杀/输出超限/恶意解析异常严禁回落主进程！
    if (!isWorkerSpawnUnavailableError(err)) throw err;
  }

  const xml = await readDocxDocumentXml(buf);
  const positions: PositionRow[] = [];
  const textLines: string[] = [];
  if (xml) {
    const $ = cheerio.load(xml, { xmlMode: true });
    $('w\\:tbl').each((_, tbl) => {
      const matrix: string[][] = [];
      const prevRowVals: string[] = [];
      $(tbl)
        .children('w\\:tr')
        .each((__, tr) => {
          const row: string[] = [];
          let colIdx = 0;
          $(tr)
            .children('w\\:tc')
            .each((___, tc) => {
              const $tc = $(tc);
              const $tcPr = $tc.children('w\\:tcPr').first();
              const gridSpan = Math.max(1, Math.min(20, Number($tcPr.children('w\\:gridSpan').attr('w:val')) || 1));
              const $vMerge = $tcPr.children('w\\:vMerge');
              const isVMergeContinue = $vMerge.length > 0 && ($vMerge.attr('w:val') || '') !== 'restart';
              const pTexts = $tc
                .children('w\\:p')
                .map((____, p) =>
                  $(p)
                    .find('w\\:t')
                    .map((_____, t) => $(t).text())
                    .get()
                    .join('')
                )
                .get()
                .map(cleanCell)
                .filter(Boolean);
              let cellText = cleanCell(pTexts.join(' '));
              if (!cellText && isVMergeContinue && prevRowVals[colIdx]) {
                cellText = prevRowVals[colIdx];
              }
              for (let k = 0; k < gridSpan; k += 1) {
                row.push(cellText);
                prevRowVals[colIdx + k] = cellText;
              }
              colIdx += gridSpan;
            });
          if (row.some(Boolean)) matrix.push(row);
        });
      positions.push(...parseMatrixToPositions(matrix, sourceName));
    });

    $('w\\:p').each((_, p) => {
      if ($(p).parents('w\\:tbl').length > 0) return;
      const line = cleanCell(
        $(p)
          .find('w\\:t')
          .map((__, t) => $(t).text())
          .get()
          .join('')
      );
      if (line.length >= 4) textLines.push(line);
    });
  }
  return { positions: positions.slice(0, MAX_POSITIONS_PER_NOTICE), textLines: textLines.slice(0, 400) };
}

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

export async function parseDocBuffer(
  buf: Buffer,
  sourceName: string
): Promise<{ positions: PositionRow[]; textLines: string[] }> {
  try {
    const wRes = await runIsolatedAttachmentWorker<WorkerDocResult>('doc', buf, sourceName);
    if (!wRes.ok || !wRes.textLines) {
      throw new Error(wRes.error || 'DOC 隔离子进程解析失败');
    }
    const positions = parseStructuredLinesToPositions(wRes.textLines, sourceName);
    return { positions: positions.slice(0, MAX_POSITIONS_PER_NOTICE), textLines: wRes.textLines.slice(0, 400) };
  } catch (err) {
    if (!isWorkerSpawnUnavailableError(err)) throw err;
  }
  const extractor = new WordExtractor();
  const doc = await extractor.extract(buf);
  const body = doc.getBody() || '';
  const textLines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 2);
  const positions = parseStructuredLinesToPositions(textLines, sourceName);
  return { positions: positions.slice(0, MAX_POSITIONS_PER_NOTICE), textLines: textLines.slice(0, 400) };
}

/**
 * 5. 解析文字版 PDF（通过独立 ESM 子进程 pdfjs-dist 坐标聚类还原跨页表格 H07）
 */
export async function parsePdfBuffer(
  buf: Buffer,
  sourceName: string
): Promise<{ positions: PositionRow[]; textLines: string[]; isScanned: boolean; truncated?: boolean }> {
  const wRes = await runIsolatedAttachmentWorker<WorkerPdfResult>('pdf', buf, sourceName, 25000);
  if (!wRes.ok) {
    throw new Error(wRes.error || 'PDF 解析失败');
  }
  if (wRes.isScanned) {
    return { positions: [], textLines: [], isScanned: true, truncated: Boolean(wRes.truncated) };
  }
  const matrix = wRes.matrix || [];
  const textLines = wRes.textLines || [];
  const detail = parseMatrixWithMeta(matrix, sourceName);
  const positions =
    detail.positions.length > 0 ? detail.positions : parseStructuredLinesToPositions(textLines, sourceName);
  return {
    positions: positions.slice(0, MAX_POSITIONS_PER_NOTICE),
    textLines: textLines.slice(0, 400),
    isScanned: false,
    truncated: Boolean(wRes.truncated || detail.truncated),
  };
}

/**
 * 6. 隔离进程解析 Excel（防止恶意超大稀疏表拖死主进程 H06）
 */
async function parseExcelIsolated(
  buf: Buffer,
  sourceName: string
): Promise<{ positions: PositionRow[]; textLines: string[]; truncated: boolean }> {
  try {
    const wRes = await runIsolatedAttachmentWorker<WorkerExcelResult>('excel', buf, sourceName, 20000);
    if (!wRes.ok || !Array.isArray(wRes.sheets)) {
      throw new Error(wRes.error || 'Excel 隔离子进程解析失败');
    }
    const positions: PositionRow[] = [];
    const textLines: string[] = [];
    let truncated = Boolean(wRes.truncated);
    for (const sh of wRes.sheets) {
      const d = parseMatrixWithMeta(sh.matrix, sh.label, MAX_POSITIONS_PER_NOTICE - positions.length);
      positions.push(...d.positions);
      textLines.push(...d.preHeaderNotes);
      if (d.truncated) truncated = true;
      if (positions.length >= MAX_POSITIONS_PER_NOTICE) {
        truncated = true;
        break;
      }
    }
    return { positions, textLines, truncated };
  } catch (err) {
    if (!isWorkerSpawnUnavailableError(err)) throw err;
  }
  const fallback = parseExcelBuffer(buf, sourceName);
  return { positions: fallback.positions, textLines: fallback.textLines, truncated: Boolean(fallback.truncated) };
}

/**
 * 计算岗位表解析覆盖完整度（修复 P1-3 / H05）：
 * 1) 仅统计真正的 documentKind === 'position_table' 附件（避免已拆完 Excel 却因简章 PDF 不可解析强拉入 partial）；
 * 2) 超限截断独立返回 'truncated'（明确表示信息未完整，不判全表不符，同时避免无限重拆死循环）。
 */
export function computeTableCoverage(
  attachments: AttachmentInfo[],
  positions: PositionRow[],
  hasTableInBody = false,
  wasTruncated = false
): TableCoverage {
  const strictPosAtts = (attachments || []).filter(
    (a) => a.documentKind === 'position_table' || (!a.documentKind && a.isPositionTable)
  );
  const anyTruncated = wasTruncated || strictPosAtts.some((a) => a.truncated);

  if (strictPosAtts.length === 0) {
    if (anyTruncated) return 'truncated';
    if (positions.length > 0 && hasTableInBody) return 'complete';
    return positions.length > 0 ? 'complete' : 'unknown';
  }

  const hasUnresolved = strictPosAtts.some(
    (a) =>
      a.parseStatus === 'pending' ||
      a.parseStatus === 'failed' ||
      a.parseStatus === 'retryable_failure' ||
      a.parseStatus === 'unsupported' ||
      (a.parseStatus === 'parsed' && a.parsedRowCount === 0)
  );

  if (anyTruncated) return 'truncated';
  if (hasUnresolved) {
    return positions.length > 0 ? 'partial' : 'unknown';
  }
  return positions.length > 0 ? 'complete' : 'unknown';
}

function parseFilenameFromContentDisposition(headerVal?: string): string {
  if (!headerVal) return '';
  const mStar = headerVal.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
  if (mStar) {
    try {
      return decodeURIComponent(mStar[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return mStar[1];
    }
  }
  const mSimple = headerVal.match(/filename\s*=\s*"?([^";\r\n]+)"?/i);
  return mSimple ? mSimple[1].trim() : '';
}

function detectRealExtFromBufferAndHeaders(
  buf: Buffer,
  fallbackExt: AttachmentInfo['ext'],
  titleHint: string,
  contentDisposition?: string
): AttachmentInfo['ext'] {
  const dispName = parseFilenameFromContentDisposition(contentDisposition);
  if (dispName) {
    const extFromDisp = detectExtFromUrlOrTitle(dispName, dispName);
    if (extFromDisp !== 'other') return extFromDisp;
  }

  const magicHex = buf.subarray(0, 4).toString('hex');
  if (magicHex === '25504446') return 'pdf';
  if (magicHex === 'd0cf11e0') {
    if (fallbackExt === 'xls' || fallbackExt === 'doc' || fallbackExt === 'wps' || fallbackExt === 'et') {
      return fallbackExt;
    }
    return /xls|岗位表|职位表|计划表|汇总表/i.test(`${titleHint} ${dispName}`) ? 'xls' : 'doc';
  }
  if (magicHex === '504b0304') {
    if (fallbackExt === 'xlsx' || fallbackExt === 'docx' || fallbackExt === 'zip') return fallbackExt;
    // 同时检查 ZIP 头部与末尾中央目录（防止含大缩略图/自定义 XML 的 Office 文档头 4KB 查不到 xl/ 或 word/ 被误判为 zip）
    const headProbe = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1');
    const tailProbe = buf.length > 4096 ? buf.subarray(Math.max(0, buf.length - 65536)).toString('latin1') : '';
    const probe = headProbe + '\n' + tailProbe;
    if (probe.includes('xl/')) return 'xlsx';
    if (probe.includes('word/')) return 'docx';
    return 'zip';
  }
  if (magicHex.startsWith('89504e47') || magicHex.startsWith('ffd8ff')) return 'image';
  return fallbackExt;
}

export interface AttachmentParseResult {
  attachments: AttachmentInfo[];
  positions: PositionRow[];
  extraTextLines: string[];
  coverage: TableCoverage;
}

async function parseSingleFileBuffer(
  buf: Buffer,
  realExt: AttachmentInfo['ext'],
  title: string
): Promise<{
  positions: PositionRow[];
  textLines: string[];
  status: AttachmentInfo['parseStatus'];
  errorHint?: string;
  truncated?: boolean;
}> {
  if (realExt === 'xlsx' || realExt === 'xls' || realExt === 'csv' || realExt === 'et') {
    const res = await parseExcelIsolated(buf, title);
    return {
      positions: res.positions,
      textLines: res.textLines,
      status: res.positions.length > 0 ? 'parsed' : 'unsupported',
      truncated: res.truncated,
      errorHint:
        res.positions.length === 0 ? '未识别为标准分列岗位表（或属非岗位表格），建议点原件核对' : undefined,
    };
  }
  if (realExt === 'docx') {
    const res = await parseDocxBuffer(buf, title);
    return {
      positions: res.positions,
      textLines: res.textLines,
      status: res.positions.length > 0 || res.textLines.length > 10 ? 'parsed' : 'unsupported',
      truncated: res.truncated,
      errorHint:
        res.positions.length === 0 && res.textLines.length > 10
          ? '已读取文档正文门槛，未发现标准分列岗位表'
          : undefined,
    };
  }
  if (realExt === 'doc' || realExt === 'wps') {
    const res = await parseDocBuffer(buf, title);
    return {
      positions: res.positions,
      textLines: res.textLines,
      status: res.positions.length > 0 || res.textLines.length > 10 ? 'parsed' : 'unsupported',
      errorHint:
        res.positions.length === 0
          ? res.textLines.length > 10
            ? '已提取旧版 Word 正文门槛，复杂表格建议点开原文档核对'
            : '旧版 Word/WPS 排版较复杂，建议点开原文档核对'
          : undefined,
    };
  }
  if (realExt === 'pdf') {
    const res = await parsePdfBuffer(buf, title);
    if (res.isScanned) {
      return {
        positions: [],
        textLines: [],
        status: 'unsupported',
        errorHint: '该 PDF 为扫描图片，无法直接提取文字，请点击打开原件查看',
      };
    }
    return {
      positions: res.positions,
      textLines: res.textLines,
      status: 'parsed',
      truncated: res.truncated,
      errorHint:
        res.positions.length === 0 ? '已提取 PDF 文字门槛，分列岗位明细建议打开原件查看' : undefined,
    };
  }
  if (realExt === 'zip') {
    const zRes = await runIsolatedAttachmentWorker<WorkerZipResult>('zip', buf, title, 20000);
    if (!zRes.ok || !zRes.files || zRes.files.length === 0) {
      return {
        positions: [],
        textLines: [],
        status: 'unsupported',
        errorHint: '压缩包内未发现可拆解的 Excel/Word/PDF 岗位表',
      };
    }
    const allPos: PositionRow[] = [];
    const allLines: string[] = [];
    let anyTrunc = false;
    // 先剔除报名表/成绩表并按 position_table 优先级排序，再截断前 6 个，避免 6 张报名表挤掉岗位汇总表
    const prioritizedInner = zRes.files
      .map((f) => ({
        file: f,
        kind: classifyAttachmentDocumentKind(f.name, f.ext as AttachmentInfo['ext']),
      }))
      .filter(
        ({ kind }) => kind !== 'application_form' && kind !== 'exam_result' && kind !== 'adjustment'
      )
      .sort((a, b) => {
        const rank = (k: AttachmentInfo['documentKind']) =>
          k === 'position_table' ? 0 : k === 'recruitment_notice' ? 1 : 2;
        return rank(a.kind) - rank(b.kind);
      })
      .slice(0, 6);
    for (const { file: inner } of prioritizedInner) {
      const innerBuf = Buffer.from(inner.base64, 'base64');
      const innerExt = detectRealExtFromBufferAndHeaders(
        innerBuf,
        inner.ext as AttachmentInfo['ext'],
        inner.name
      );
      if (innerExt === 'zip') continue; // 防嵌套 zip 炸弹
      try {
        const sub = await parseSingleFileBuffer(innerBuf, innerExt, `${title}/${inner.name}`);
        allPos.push(...sub.positions);
        allLines.push(...sub.textLines);
        if (sub.truncated) anyTrunc = true;
      } catch {
        // continue other inner files
      }
    }
    return {
      positions: allPos,
      textLines: allLines,
      status: allPos.length > 0 || allLines.length > 10 ? 'parsed' : 'unsupported',
      truncated: anyTrunc,
      errorHint: allPos.length === 0 ? '已解压压缩包但未识别出标准分列岗位表' : undefined,
    };
  }

  return {
    positions: [],
    textLines: [],
    status: 'unsupported',
    errorHint: '该附件格式暂不支持自动拆表，请直接点击下载查看',
  };
}

/**
 * 下载并解析公告中的岗位表附件（最多解析前 6 个高优先级附件，支持隔离子进程、ZIP、魔数嗅探与防盗链切换）
 */
export async function downloadAndParseAttachments(
  attachments: AttachmentInfo[],
  pageUrl: string,
  bypassProxy: boolean,
  hasTableInBody = false,
  netOpts?: { allowLegacyTls?: boolean; allowHttpFallback?: boolean }
): Promise<AttachmentParseResult> {
  const updated: AttachmentInfo[] = attachments.map((a) => ({ ...a }));
  const allPositions: PositionRow[] = [];
  const extraTextLines: string[] = [];
  let anyTruncated = false;

  let parsedCount = 0;
  for (const att of updated) {
    if (!att.isPositionTable || att.parseStatus !== 'pending') continue;
    if (parsedCount >= 6) break;
    parsedCount += 1;

    try {
      const resp = await smartFetchBinary(att.url, {
        timeoutMs: 16000,
        maxBytes: 10_000_000,
        referer: att.sourcePageUrl || pageUrl,
        bypassProxy,
        allowLegacyTls: netOpts?.allowLegacyTls,
        allowHttpFallback: netOpts?.allowHttpFallback,
      });

      if (resp.status < 200 || resp.status >= 400 || resp.buffer.length < 128) {
        att.parseStatus = resp.status >= 500 ? 'retryable_failure' : 'failed';
        att.errorHint = `附件下载返回 HTTP ${resp.status}，请点原文直接下载`;
        continue;
      }

      const headAscii = resp.buffer.subarray(0, 128).toString('utf-8').toLowerCase();
      if (/^\s*<(?:!doctype|html|head|script)/i.test(headAscii)) {
        att.parseStatus = 'failed';
        att.errorHint = '附件需要从官网页面点击下载，无法后台直下';
        continue;
      }

      att.contentSha256 = crypto.createHash('sha256').update(resp.buffer).digest('hex');
      const dispName = parseFilenameFromContentDisposition(resp.headers['content-disposition']);
      if (dispName && (!att.title || att.title.length < 4 || att.title === '招聘附件')) {
        att.title = dispName.slice(0, 80);
      }

      const realExt = detectRealExtFromBufferAndHeaders(
        resp.buffer,
        att.ext,
        att.title,
        resp.headers['content-disposition']
      );
      att.ext = realExt;

      const parsed = await parseSingleFileBuffer(resp.buffer, realExt, att.title);
      allPositions.push(...parsed.positions);
      // 仅收集非数据行的简章/表前说明文本，防止单行岗位污染公告级门槛（H02）
      if (att.documentKind === 'recruitment_notice' || parsed.positions.length === 0) {
        extraTextLines.push(...parsed.textLines);
      } else if (parsed.textLines.length > 0 && parsed.textLines.length <= 8) {
        extraTextLines.push(...parsed.textLines);
      }

      att.parseStatus = parsed.status;
      att.parsedRowCount = parsed.positions.length;
      att.truncated = Boolean(parsed.truncated);
      if (parsed.truncated) anyTruncated = true;
      att.errorHint = parsed.errorHint;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      att.parseStatus = /超时|ECONNRESET|socket|502|503/i.test(msg) ? 'retryable_failure' : 'failed';
      att.errorHint = msg.slice(0, 70);
    }
  }

  if (allPositions.length > MAX_POSITIONS_PER_NOTICE) {
    anyTruncated = true;
  }
  const finalPositions = allPositions.slice(0, MAX_POSITIONS_PER_NOTICE);
  return {
    attachments: updated,
    positions: finalPositions,
    extraTextLines: extraTextLines.slice(0, 300),
    coverage: computeTableCoverage(updated, finalPositions, hasTableInBody, anyTruncated),
  };
}
