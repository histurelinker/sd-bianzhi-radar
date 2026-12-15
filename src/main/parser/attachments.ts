import * as cheerio from 'cheerio';
import * as XLSX from 'xlsx';
import yauzl from 'yauzl';
import { AttachmentInfo, PositionRow } from '../../shared/types';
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

const NON_POSITION_ATT_RE =
  /(报名登记表|报名表|应聘登记表|诚信承诺书|承诺书|体检标准|体检表|政审表|考察表|同意报考证明|单位同意|专业参考目录|专业指导目录|学科专业目录|准考证|面试方案|成绩单|笔试大纲|考试大纲|回避|流程图|操作指南|系统说明|照片处理|拟聘用|录用名单|公示名单|成绩名单)/;

const STRONG_POSITION_ATT_RE =
  /(岗位汇总表|岗位表|岗位需求|岗位计划|岗位一览|岗位目录|岗位明细|招聘岗位|招聘计划|职位表|职位汇总|职位目录|引才岗位|需求汇总|需求计划|计划表|一览表|岗位信息|招聘简章|招聘公告)/;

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
 * 从公告网页 HTML 中提取所有附件链接，自动判断哪些是“岗位汇总表”，排除报名登记表/承诺书等
 */
export function extractAttachmentLinks(html: string, pageUrl: string): AttachmentInfo[] {
  const $ = cheerio.load(html);
  // 优先定位正文容器，防止抓到全站页脚通用文档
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

    // 过滤纯页面导航链接（无扩展名且不含附件/岗位关键词）
    if (ext === 'other' && !/(岗位|职位|计划表|需求表|汇总表|一览表|附件)/.test(title)) {
      return;
    }

    seen.add(absUrl);
    const isNoiseDoc = NON_POSITION_ATT_RE.test(title) && !STRONG_POSITION_ATT_RE.test(title);
    const isPositionTable =
      !isNoiseDoc &&
      (STRONG_POSITION_ATT_RE.test(title) ||
        ext === 'xlsx' ||
        ext === 'xls' ||
        (ext === 'docx' && !isNoiseDoc) ||
        (ext === 'doc' && !isNoiseDoc) ||
        (ext === 'pdf' && !isNoiseDoc));

    const parseStatus: AttachmentInfo['parseStatus'] = !isPositionTable
      ? 'skipped'
      : ext === 'zip' || ext === 'image' || ext === 'other'
      ? 'unsupported'
      : 'pending';

    results.push({
      title: title || decodeURIComponent(absUrl.split('/').pop() || '招聘附件').slice(0, 60),
      url: absUrl,
      ext,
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

  // 排序：强岗位表关键词 + Excel 排在最前面
  const scoreAtt = (a: AttachmentInfo): number => {
    let sc = 0;
    if (a.isPositionTable) sc += 50;
    if (STRONG_POSITION_ATT_RE.test(a.title)) sc += 30;
    if (a.ext === 'xlsx' || a.ext === 'xls') sc += 25;
    else if (a.ext === 'docx') sc += 15;
    else if (a.ext === 'doc' || a.ext === 'pdf') sc += 10;
    return sc;
  };
  results.sort((a, b) => scoreAtt(b) - scoreAtt(a));
  return results.slice(0, 12);
}

// ==================== 通用二维表格 -> PositionRow[] 标准化映射 ====================

interface ColumnMap {
  unit: number;
  postName: number;
  headcount: number;
  education: number;
  professionalTitle: number;
  major: number;
  age: number;
  gradStatus: number;
  political: number;
  workExp: number;
  other: number[];
}

function scoreHeaderCell(cell: string): string | null {
  const c = cell.replace(/\s+/g, '');
  if (!c || c.length > 26) return null;
  if (/(岗位名称|职位名称|招聘岗位|岗位及代码|拟聘岗位|岗位$|职位$|工种|招聘职位)/.test(c)) return 'postName';
  if (/(招聘单位|用人单位|单位名称|招录机关|主管部门|用人部门|所属部门|部门|院系|科室|单位$)/.test(c)) return 'unit';
  if (/(招聘人数|计划数|招录人数|人数|计划|名额|拟聘人数|招聘数量)/.test(c)) return 'headcount';
  if (/(学历|学位|文化程度)/.test(c)) return 'education';
  if (/(岗位等级|职称要求|职称|专业技术职务|专业技术职称|职务等级|岗位级别)/.test(c)) return 'professionalTitle';
  if (/(专业要求|所需专业|专业名称|学科专业|专业大类|专业$|学科$)/.test(c)) return 'major';
  if (/(年龄|出生年月)/.test(c)) return 'age';
  if (/(应届|毕业生类型|招聘对象|招录对象|人员范围|身份)/.test(c)) return 'gradStatus';
  if (/(政治面貌|党员)/.test(c)) return 'political';
  if (/(工作经历|工作年限|基层工作|从业经历|任职经历)/.test(c)) return 'workExp';
  if (/(其他条件|资格条件|岗位条件|其他要求|备注|说明|证书|外语|户籍|性别)/.test(c)) return 'other';
  return null;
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

/**
 * 将任意二维网格（来自 HTML table / Excel sheet / Word docx table）智能识别表头并转换为标准 PositionRow[]
 * 自动兼容：顶部标题行、双行合并表头、单位列纵向合并空单元格、底部合计行过滤
 */
export function parseMatrixToPositions(
  matrix: string[][],
  sourceName: string,
  maxRows = 400
): PositionRow[] {
  if (!matrix || matrix.length < 2) return [];

  // 在前 10 行中找表头行
  let bestHeaderIdx = -1;
  let bestScore = 0;
  let bestColMap: ColumnMap | null = null;
  let headerSpan = 1;

  const limit = Math.min(10, matrix.length - 1);
  for (let r = 0; r < limit; r++) {
    const row = matrix[r] || [];
    const nextRow = matrix[r + 1] || [];
    const maxCols = Math.max(row.length, nextRow.length);

    // 尝试单行表头，也尝试双行合并表头（如第一行“资格条件”，第二行“学历 | 学位 | 专业”）
    for (const span of [1, 2]) {
      if (span === 2 && r + 1 >= matrix.length) continue;
      // 若第二行已有明显的纯数字序号“1”，则它已经是数据行，不合并为双行表头
      if (span === 2 && /^(1|01|A01|G01)$/i.test(cleanCell(nextRow[0]))) continue;

      const map: ColumnMap = {
        unit: -1,
        postName: -1,
        headcount: -1,
        education: -1,
        professionalTitle: -1,
        major: -1,
        age: -1,
        gradStatus: -1,
        political: -1,
        workExp: -1,
        other: [],
      };
      let hits = 0;
      let hasCore = 0;

      for (let c = 0; c < maxCols; c++) {
        const c1 = cleanCell(row[c]);
        const c2 = span === 2 ? cleanCell(nextRow[c]) : '';
        const merged = span === 2 && c2 && c2 !== c1 ? `${c1}${c2}` : c1 || c2;
        const kind = (c2 && scoreHeaderCell(c2)) || scoreHeaderCell(merged);
        if (!kind) continue;

        if (kind === 'other') {
          if (!map.other.includes(c)) map.other.push(c);
          hits += 1;
        } else if (map[kind as keyof Omit<ColumnMap, 'other'>] === -1) {
          (map[kind as keyof Omit<ColumnMap, 'other'>] as number) = c;
          hits += 1;
          if (kind === 'postName' || kind === 'major' || kind === 'education' || kind === 'unit') {
            hasCore += 1;
          }
        } else if (kind === 'education' && !map.other.includes(c)) {
          // 学历与学位分两列时，把第二列也并入 other 供学历解析读取
          map.other.push(c);
        }
      }

      // 排除拟聘用名单/成绩表/考察体检表（含“姓名”+“总成绩/笔试/面试/考察/体检/准考证号”）
      const rowJoinedHeader = row.map(cleanCell).join(' ');
      if (/姓名/.test(rowJoinedHeader) && /(总成绩|笔试|面试|考察|体检|准考证)/.test(rowJoinedHeader)) {
        continue;
      }

      // 必须是真正岗位表（至少命中 2 个核心列，且必须含 专业/学历/岗位名称 之一）
      const valid =
        hasCore >= 2 &&
        (map.major !== -1 || map.education !== -1 || map.postName !== -1);
      const score = valid ? hits * 10 + hasCore * 5 + (span === 1 ? 2 : 0) : 0;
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
    // 跳过合计/注/说明行/重复表头行
    if (/^(合\s*计|总\s*计|小\s*计|注[：:]|说明[：:]|备注[：:])/.test(joined)) continue;
    if (
      bestColMap.major !== -1 &&
      /^专业(?:要求|名称)?$/.test(cells[bestColMap.major] || '') &&
      bestColMap.education !== -1 &&
      /^学历/.test(cells[bestColMap.education] || '')
    ) {
      continue;
    }

    let unit = bestColMap.unit !== -1 ? cells[bestColMap.unit] || '' : '';
    let postName = bestColMap.postName !== -1 ? cells[bestColMap.postName] || '' : '';
    const headcountStr = bestColMap.headcount !== -1 ? cells[bestColMap.headcount] || '' : '';
    const education = bestColMap.education !== -1 ? cells[bestColMap.education] || '' : '';
    const professionalTitle =
      bestColMap.professionalTitle !== -1 ? cells[bestColMap.professionalTitle] || '' : '';
    const major = bestColMap.major !== -1 ? cells[bestColMap.major] || '' : '';
    const age = bestColMap.age !== -1 ? cells[bestColMap.age] || '' : '';
    const gradStatus = bestColMap.gradStatus !== -1 ? cells[bestColMap.gradStatus] || '' : '';
    const political = bestColMap.political !== -1 ? cells[bestColMap.political] || '' : '';
    const workExp = bestColMap.workExp !== -1 ? cells[bestColMap.workExp] || '' : '';
    const other = bestColMap.other
      .map((ci) => cells[ci] || '')
      .filter(Boolean)
      .join('；');

    // 处理 Excel/Word 常见纵向合并单元格导致的单位列空白
    if (unit) lastUnit = unit;
    else if (lastUnit && (postName || major || education)) unit = lastUnit;

    if (postName) lastPost = postName;
    else if (!unit && lastPost && (major || education)) postName = lastPost;

    // 过滤空壳无效行（既没有岗位名也没有专业和学历）
    if (!postName && !major && !education) continue;
    // 过滤只有表注长句的无列结构行
    if (!postName && !unit && joined.length > 180) continue;

    positions.push({
      rowIndex: positions.length + 1,
      sourceName,
      unit: unit.slice(0, 60),
      postName: (postName || unit || `岗位${positions.length + 1}`).slice(0, 60),
      headcount: parseHeadcountCell(headcountStr),
      education: education.slice(0, 80),
      professionalTitle: professionalTitle.slice(0, 50),
      major: major.slice(0, 220),
      age: age.slice(0, 50),
      gradStatus: gradStatus.slice(0, 60),
      political: political.slice(0, 40),
      workExp: workExp.slice(0, 60),
      other: other.slice(0, 240),
      rawText: joined.slice(0, 420),
    });
  }

  return positions;
}

/**
 * 1. 从网页正文 HTML 直接提取内嵌 <table> 岗位表（零额外请求）
 */
export function extractHtmlPositionTables(html: string): PositionRow[] {
  const $ = cheerio.load(html);
  const allRows: PositionRow[] = [];
  let tableIdx = 0;

  $('table').each((_, tbl) => {
    const matrix: string[][] = [];
    $(tbl)
      .find('tr')
      .each((__, tr) => {
        const row: string[] = [];
        $(tr)
          .children('th, td')
          .each((___, cell) => {
            const text = $(cell).text().replace(/\s+/g, ' ').trim();
            const colspan = Math.min(8, Math.max(1, Number($(cell).attr('colspan') || 1)));
            row.push(text);
            for (let k = 1; k < colspan; k++) row.push('');
          });
        if (row.some((c) => c.length > 0)) {
          matrix.push(row);
        }
      });
    if (matrix.length >= 2) {
      tableIdx += 1;
      const parsed = parseMatrixToPositions(matrix, `网页岗位表${tableIdx}`);
      allRows.push(...parsed);
    }
  });

  return allRows.slice(0, 400);
}

/**
 * 2. 解析 Excel (.xlsx / .xls) 缓冲区
 */
export function parseExcelBuffer(buf: Buffer, sourceName: string): { positions: PositionRow[]; textLines: string[] } {
  const wb = XLSX.read(buf, { type: 'buffer', cellDates: false });
  const positions: PositionRow[] = [];
  const textLines: string[] = [];

  for (const sheetName of wb.SheetNames.slice(0, 6)) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' }) as unknown[][];
    const strMatrix = matrix.map((row) => (Array.isArray(row) ? row.map(cleanCell) : []));
    const label = wb.SheetNames.length > 1 ? `${sourceName}·${sheetName}` : sourceName;
    const rows = parseMatrixToPositions(strMatrix, label);
    positions.push(...rows);

    for (const r of strMatrix.slice(0, 30)) {
      const line = r.filter(Boolean).join(' ');
      if (line.length >= 6) textLines.push(line);
    }
  }

  return { positions: positions.slice(0, 500), textLines };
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
 * 3. 解析新版 Word (.docx) 表格与正文文本（纯 JS，直接解析 OOXML <w:tbl> 精准保列！）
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
    // 提取所有表格
    $('w\\:tbl').each((idx, tbl) => {
      const matrix: string[][] = [];
      $(tbl)
        .children('w\\:tr')
        .each((_, tr) => {
          const row: string[] = [];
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
              const gridSpan = Math.min(
                8,
                Math.max(1, Number($(tc).find('w\\:gridSpan').attr('w:val') || 1))
              );
              row.push(cellText);
              for (let k = 1; k < gridSpan; k++) row.push('');
            });
          if (row.some((c) => c.length > 0)) matrix.push(row);
        });
      if (matrix.length >= 2) {
        const parsed = parseMatrixToPositions(matrix, idx > 0 ? `${sourceName}·表${idx + 1}` : sourceName);
        positions.push(...parsed);
      }
    });

    // 同时提取段落文本用于补充正文门槛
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

  return { positions: positions.slice(0, 500), textLines: textLines.slice(0, 300) };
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
  return { positions: positions.slice(0, 400), textLines: textLines.slice(0, 300) };
}

/**
 * 5. 解析文字版 PDF (.pdf) 缓冲区（扫描件自动检测并返回 isScanned=true）
 */
export async function parsePdfBuffer(
  buf: Buffer,
  sourceName: string
): Promise<{ positions: PositionRow[]; textLines: string[]; isScanned: boolean }> {
  const parsed = await pdfParse(buf, { max: 25 });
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
  return { positions: positions.slice(0, 400), textLines: textLines.slice(0, 300), isScanned: false };
}

export interface AttachmentParseResult {
  attachments: AttachmentInfo[];
  positions: PositionRow[];
  extraTextLines: string[];
}

/**
 * 下载并解析公告中的岗位表附件（最多解析前 3 个高优先级岗位表附件，失败绝不抛异常影响主流程）
 */
export async function downloadAndParseAttachments(
  attachments: AttachmentInfo[],
  pageUrl: string,
  bypassProxy: boolean
): Promise<AttachmentParseResult> {
  const updated: AttachmentInfo[] = attachments.map((a) => ({ ...a }));
  const allPositions: PositionRow[] = [];
  const extraTextLines: string[] = [];

  let parsedCount = 0;
  for (const att of updated) {
    if (!att.isPositionTable || att.parseStatus !== 'pending') continue;
    if (parsedCount >= 3) break;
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

      // 防误下 HTML 错误页（很多政府站附件失效会返回 200 HTML 404页）
      const headAscii = resp.buffer.subarray(0, 128).toString('utf-8').toLowerCase();
      if (/^\s*<(?:!doctype|html|head|script)/i.test(headAscii)) {
        att.parseStatus = 'failed';
        att.errorHint = '附件需要从官网页面点击下载，无法后台直下';
        continue;
      }

      // 魔数二次矫正真实文件格式（有些链接无后缀或写错后缀）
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
          att.errorHint = '表格排版较特殊，未能自动分列，建议点击直接打开核对';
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

  return {
    attachments: updated,
    positions: allPositions.slice(0, 600),
    extraTextLines: extraTextLines.slice(0, 300),
  };
}
