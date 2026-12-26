/**
 * 独立隔离附件解析子进程（原生 ESM）
 * - 运行在独立 Node / Electron(ELECTRON_RUN_AS_NODE=1) 子进程，可超时强杀，防止恶意或超大稀疏文件卡死主进程；
 * - 原生支持 pdfjs-dist ESM 加载与离线 CMap，规避 CommonJS import() 降级与 NODE_PATH 对 ESM 失效问题；
 * - 支持 SheetJS CE 0.20.3 (.xls/.xlsx/.csv)、pdfjs-dist 坐标聚类 (.pdf)、.docx、.doc、.zip（含 CP936 中文文件名）。
 *
 * 协议：通过 stdin 接收一行 JSON 请求，通过 stdout 返回一行 JSON 结果。
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_ZIP_ENTRIES = 20;
const MAX_ZIP_SINGLE_BYTES = 8 * 1024 * 1024;
// 14MB 原始字节经 base64 膨胀约 18.7MB，严格低于 worker-client 的 32MB stdout 上限
const MAX_ZIP_TOTAL_BYTES = 14 * 1024 * 1024;
const MAX_ZIP_STREAMED_BYTES = 40 * 1024 * 1024;
const MAX_EXCEL_SHEETS = 20;
const MAX_EXCEL_ROWS_PER_SHEET = 2600;
const MAX_EXCEL_COLS = 60;
const MAX_PDF_PAGES = 40;

function readAllStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    process.stdin.on('data', (c) => {
      total += c.length;
      if (total > 32 * 1024 * 1024) {
        reject(new Error('worker stdin payload too large'));
        return;
      }
      chunks.push(c);
    });
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    process.stdin.on('error', reject);
  });
}

function cleanCell(v) {
  return String(v ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function loadFromBase(baseNodeModules, pkgRel) {
  const pkgPath = path.join(baseNodeModules, pkgRel);
  if (fs.existsSync(pkgPath)) return pkgPath;
  return null;
}

async function parseExcel(buf, sourceName, req) {
  const xlsxEntry = loadFromBase(req.baseNodeModules, 'xlsx/xlsx.js') || 'xlsx';
  const nodeRequire = createRequire(import.meta.url);
  const XLSX = nodeRequire(xlsxEntry);

  const wb = XLSX.read(buf, {
    type: 'buffer',
    cellDates: false,
    cellText: true,
    sheetRows: MAX_EXCEL_ROWS_PER_SHEET,
  });

  const sheets = [];
  let truncated = false;
  const sheetNames = (wb.SheetNames || []).slice(0, MAX_EXCEL_SHEETS);
  if ((wb.SheetNames || []).length > MAX_EXCEL_SHEETS) truncated = true;

  for (const sheetName of sheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws || !ws['!ref']) continue;

    const range = XLSX.utils.decode_range(ws['!ref']);
    const startR = range.s.r;
    const startC = range.s.c;
    const rowCount = Math.min(range.e.r - startR + 1, MAX_EXCEL_ROWS_PER_SHEET);
    const colCount = Math.min(range.e.c - startC + 1, MAX_EXCEL_COLS);
    if (range.e.r - startR + 1 > MAX_EXCEL_ROWS_PER_SHEET) truncated = true;
    if (rowCount < 2 || colCount < 2) continue;

    // 显式保留空行和偏移，精准还原合并单元格坐标（减去 !ref 起始行列偏移）
    const matrix = Array.from({ length: rowCount }, () => Array(colCount).fill(''));
    for (let r = 0; r < rowCount; r += 1) {
      for (let c = 0; c < colCount; c += 1) {
        const addr = XLSX.utils.encode_cell({ r: startR + r, c: startC + c });
        const cell = ws[addr];
        if (!cell) continue;
        const val = cell.w !== undefined ? cell.w : cell.v;
        matrix[r][c] = cleanCell(val);
      }
    }

    const merges = ws['!merges'] || [];
    for (const m of merges) {
      const mr1 = m.s.r - startR;
      const mc1 = m.s.c - startC;
      const mr2 = Math.min(m.e.r - startR, rowCount - 1);
      const mc2 = Math.min(m.e.c - startC, colCount - 1);
      if (mr1 < 0 || mc1 < 0 || mr1 >= rowCount || mc1 >= colCount) continue;
      const val = matrix[mr1][mc1];
      if (!val) continue;
      // 防恶意超大合并区域拖爆内存（单合并块最多展开 300 格）
      if ((mr2 - mr1 + 1) * (mc2 - mc1 + 1) > 300) continue;
      for (let r = Math.max(0, mr1); r <= mr2; r += 1) {
        for (let c = Math.max(0, mc1); c <= mc2; c += 1) {
          if (!matrix[r][c]) matrix[r][c] = val;
        }
      }
    }

    // 过滤全空尾行但保留表内结构
    const nonEmptyRows = matrix.filter((row) => row.some((cell) => cell.length > 0));
    if (nonEmptyRows.length >= 2) {
      sheets.push({
        label: sheetNames.length > 1 ? `${sourceName}·${sheetName}` : sourceName,
        matrix: nonEmptyRows,
      });
    }
  }

  return { ok: true, kind: 'excel', sheets, truncated };
}

function ensurePdfDomPolyfills() {
  if (typeof globalThis.DOMMatrix === 'undefined') {
    // 面向 pdfjs-dist getTextContent() 的轻量纯 JS 2D 仿射 DOMMatrix 实现（打包后排除 @napi-rs/canvas 仍 100% 可用）
    class SimpleDOMMatrix {
      constructor(init) {
        this.a = 1;
        this.b = 0;
        this.c = 0;
        this.d = 1;
        this.e = 0;
        this.f = 0;
        if (Array.isArray(init) || ArrayBuffer.isView(init)) {
          const arr = Array.from(init);
          if (arr.length >= 16) {
            this.a = Number(arr[0]) || 0;
            this.b = Number(arr[1]) || 0;
            this.c = Number(arr[4]) || 0;
            this.d = Number(arr[5]) || 0;
            this.e = Number(arr[12]) || 0;
            this.f = Number(arr[13]) || 0;
          } else if (arr.length >= 6) {
            this.a = Number(arr[0]) || 0;
            this.b = Number(arr[1]) || 0;
            this.c = Number(arr[2]) || 0;
            this.d = Number(arr[3]) || 0;
            this.e = Number(arr[4]) || 0;
            this.f = Number(arr[5]) || 0;
          }
        } else if (init && typeof init === 'object') {
          this.a = Number(init.a ?? init.m11 ?? 1);
          this.b = Number(init.b ?? init.m12 ?? 0);
          this.c = Number(init.c ?? init.m21 ?? 0);
          this.d = Number(init.d ?? init.m22 ?? 1);
          this.e = Number(init.e ?? init.m41 ?? 0);
          this.f = Number(init.f ?? init.m42 ?? 0);
        }
      }
      get m11() { return this.a; } set m11(v) { this.a = v; }
      get m12() { return this.b; } set m12(v) { this.b = v; }
      get m13() { return 0; }
      get m14() { return 0; }
      get m21() { return this.c; } set m21(v) { this.c = v; }
      get m22() { return this.d; } set m22(v) { this.d = v; }
      get m23() { return 0; }
      get m24() { return 0; }
      get m31() { return 0; }
      get m32() { return 0; }
      get m33() { return 1; }
      get m34() { return 0; }
      get m41() { return this.e; } set m41(v) { this.e = v; }
      get m42() { return this.f; } set m42(v) { this.f = v; }
      get m43() { return 0; }
      get m44() { return 1; }
      get is2D() { return true; }
      get isIdentity() {
        return this.a === 1 && this.b === 0 && this.c === 0 && this.d === 1 && this.e === 0 && this.f === 0;
      }
      clone() {
        return new SimpleDOMMatrix([this.a, this.b, this.c, this.d, this.e, this.f]);
      }
      multiplySelf(other) {
        const o = other instanceof SimpleDOMMatrix ? other : new SimpleDOMMatrix(other);
        const a = this.a * o.a + this.c * o.b;
        const b = this.b * o.a + this.d * o.b;
        const c = this.a * o.c + this.c * o.d;
        const d = this.b * o.c + this.d * o.d;
        const e = this.a * o.e + this.c * o.f + this.e;
        const f = this.b * o.e + this.d * o.f + this.f;
        this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
        return this;
      }
      preMultiplySelf(other) {
        const o = other instanceof SimpleDOMMatrix ? other : new SimpleDOMMatrix(other);
        const a = o.a * this.a + o.c * this.b;
        const b = o.b * this.a + o.d * this.b;
        const c = o.a * this.c + o.c * this.d;
        const d = o.b * this.c + o.d * this.d;
        const e = o.a * this.e + o.c * this.f + o.e;
        const f = o.b * this.e + o.d * this.f + o.f;
        this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
        return this;
      }
      multiply(other) {
        return this.clone().multiplySelf(other);
      }
      translateSelf(tx = 0, ty = 0) {
        return this.multiplySelf([1, 0, 0, 1, tx, ty]);
      }
      translate(tx = 0, ty = 0) {
        return this.clone().translateSelf(tx, ty);
      }
      scaleSelf(sx = 1, sy = sx) {
        return this.multiplySelf([sx, 0, 0, sy, 0, 0]);
      }
      scale(sx = 1, sy = sx) {
        return this.clone().scaleSelf(sx, sy);
      }
      rotateSelf(angleDeg = 0) {
        const rad = (angleDeg * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        return this.multiplySelf([cos, sin, -sin, cos, 0, 0]);
      }
      rotate(angleDeg = 0) {
        return this.clone().rotateSelf(angleDeg);
      }
      invertSelf() {
        const det = this.a * this.d - this.b * this.c;
        if (!det) {
          this.a = NaN; this.b = NaN; this.c = NaN; this.d = NaN; this.e = NaN; this.f = NaN;
          return this;
        }
        const a = this.d / det;
        const b = -this.b / det;
        const c = -this.c / det;
        const d = this.a / det;
        const e = (this.c * this.f - this.d * this.e) / det;
        const f = (this.b * this.e - this.a * this.f) / det;
        this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
        return this;
      }
      inverse() {
        return this.clone().invertSelf();
      }
      transformPoint(pt = {}) {
        const x = Number(pt.x || 0);
        const y = Number(pt.y || 0);
        return {
          x: this.a * x + this.c * y + this.e,
          y: this.b * x + this.d * y + this.f,
          z: Number(pt.z || 0),
          w: Number(pt.w ?? 1),
        };
      }
      static fromMatrix(other) {
        return new SimpleDOMMatrix(other);
      }
      static fromFloat32Array(arr) {
        return new SimpleDOMMatrix(arr);
      }
      static fromFloat64Array(arr) {
        return new SimpleDOMMatrix(arr);
      }
    }
    globalThis.DOMMatrix = SimpleDOMMatrix;
  }
  if (typeof globalThis.Path2D === 'undefined') {
    globalThis.Path2D = class SimplePath2D {};
  }
  if (typeof globalThis.ImageData === 'undefined') {
    globalThis.ImageData = class SimpleImageData {
      constructor(dataOrWidth, widthOrHeight, maybeHeight) {
        if (typeof dataOrWidth === 'number') {
          this.width = dataOrWidth;
          this.height = widthOrHeight;
          this.data = new Uint8ClampedArray(this.width * this.height * 4);
        } else {
          this.data = dataOrWidth;
          this.width = widthOrHeight;
          this.height = maybeHeight ?? Math.floor(dataOrWidth.length / (4 * widthOrHeight));
        }
      }
    };
  }
}

async function parsePdf(buf, sourceName, req) {
  ensurePdfDomPolyfills();
  const pdfjsMjs =
    (req.pdfjsMjsPath && fs.existsSync(req.pdfjsMjsPath) ? req.pdfjsMjsPath : null) ||
    loadFromBase(req.baseNodeModules, 'pdfjs-dist/legacy/build/pdf.mjs') ||
    loadFromBase(req.baseNodeModules, 'pdfjs-dist/build/pdf.mjs');
  if (!pdfjsMjs) {
    throw new Error('pdfjs-dist 模块未找到');
  }

  const pdfjsLib = await import(pathToFileURL(pdfjsMjs).href);
  // 禁用浏览器 Worker，在独立 Node 子进程主线程内同步驱动
  const loadOpts = {
    data: new Uint8Array(buf),
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0,
  };

  if (req.pdfCmapsDir && fs.existsSync(req.pdfCmapsDir)) {
    const cmapUrl = pathToFileURL(req.pdfCmapsDir).href;
    loadOpts.cMapUrl = cmapUrl.endsWith('/') ? cmapUrl : `${cmapUrl}/`;
    loadOpts.cMapPacked = true;
  }
  if (req.pdfStandardFontsDir && fs.existsSync(req.pdfStandardFontsDir)) {
    const fontsUrl = pathToFileURL(req.pdfStandardFontsDir).href;
    loadOpts.standardFontDataUrl = fontsUrl.endsWith('/') ? fontsUrl : `${fontsUrl}/`;
  }

  const loadingTask = pdfjsLib.getDocument(loadOpts);
  const pdfDoc = await loadingTask.promise;
  const pageLimit = Math.min(pdfDoc.numPages || 0, MAX_PDF_PAGES);
  const truncated = (pdfDoc.numPages || 0) > MAX_PDF_PAGES;

  const textLines = [];
  const allRows = []; // 坐标聚类还原的二维表格矩阵

  try {
    for (let p = 1; p <= pageLimit; p += 1) {
      const page = await pdfDoc.getPage(p);
      const tc = await page.getTextContent();
      const items = (tc.items || [])
        .map((it) => {
          const str = cleanCell(it.str);
          if (!str) return null;
          const tr = it.transform || [1, 0, 0, 1, 0, 0];
          const x = Number(tr[4]) || 0;
          const y = Number(tr[5]) || 0;
          const w = Math.max(Number(it.width) || 0, str.length * 4);
          const h = Math.max(Math.abs(Number(tr[3]) || 0), 8);
          return { str, x, y, w, h };
        })
        .filter(Boolean);

      if (items.length === 0) continue;

      // 按 Y 坐标严格传递降序（PDF 原点在左下角），行内再按 X 升序排序（避免非传递比较器导致跨行错乱 R2-B4）
      items.sort((a, b) => b.y - a.y);
      const yRows = [];
      for (const item of items) {
        const lastRow = yRows[yRows.length - 1];
        if (lastRow && Math.abs(lastRow.y - item.y) <= Math.max(4.5, item.h * 0.45)) {
          lastRow.items.push(item);
        } else {
          yRows.push({ y: item.y, items: [item] });
        }
      }

      for (const row of yRows) {
        row.items.sort((a, b) => a.x - b.x);
        const cells = [];
        for (const it of row.items) {
          const prev = cells[cells.length - 1];
          // 相邻词间距小于 10pt 视为同一单元格内连贯文本，否则分列
          if (prev && it.x - prev.endX < 10) {
            const sep = /[A-Za-z0-9]$/.test(prev.text) && /^[A-Za-z0-9]/.test(it.str) ? ' ' : '';
            prev.text = `${prev.text}${sep}${it.str}`;
            prev.endX = Math.max(prev.endX, it.x + it.w);
          } else {
            cells.push({ x: it.x, endX: it.x + it.w, text: it.str });
          }
        }
        const rowTexts = cells.map((c) => cleanCell(c.text)).filter(Boolean);
        if (rowTexts.length > 0) {
          textLines.push(rowTexts.join(' '));
          if (rowTexts.length >= 2) {
            allRows.push(rowTexts);
          }
        }
      }
      page.cleanup?.();
    }
  } finally {
    await pdfDoc.destroy();
  }

  const joinedAlphaNum = textLines.join('').replace(/[\s\p{P}]/gu, '');
  const isScanned = joinedAlphaNum.length < 40;

  return {
    ok: true,
    kind: 'pdf',
    sourceName,
    isScanned,
    truncated,
    pageCount: pdfDoc.numPages || 0,
    matrix: allRows.slice(0, 2600),
    textLines: textLines.slice(0, 600),
  };
}

function extractDocxResult(docXml, sourceName, cheerio) {
  if (!docXml) {
    return { ok: true, kind: 'docx', sourceName, matrices: [], textLines: [] };
  }
  const $ = cheerio.load(docXml, { xmlMode: true });
  const matrices = [];
  $('w\\:tbl').each((_, tbl) => {
    const matrix = [];
    // 记录每一列的纵向合并状态（w:vMerge）以正确向下填充跨行单元格
    const prevRowVals = [];
    $(tbl)
      .children('w\\:tr')
      .each((__, tr) => {
        const row = [];
        let colIdx = 0;
        $(tr)
          .children('w\\:tc')
          .each((___, tc) => {
            const $tc = $(tc);
            const $tcPr = $tc.children('w\\:tcPr').first();
            const spanAttr = $tcPr.children('w\\:gridSpan').attr('w:val');
            const gridSpan = Math.max(1, Math.min(20, Number(spanAttr) || 1));
            const $vMerge = $tcPr.children('w\\:vMerge');
            const isVMergeContinue = $vMerge.length > 0 && ($vMerge.attr('w:val') || '') !== 'restart';

            // 仅读取当前单元格直接子段落（不把嵌套子表格混入外层单元格），格内多段落用空格分隔
            const paraTexts = $tc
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
            let cellText = cleanCell(paraTexts.join(' '));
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
    if (matrix.length >= 2) matrices.push(matrix);
  });

  // 仅提取表格外段落，防止重复抽取挤掉末尾门槛说明
  const textLines = [];
  $('w\\:body > w\\:p').each((_, p) => {
    const line = cleanCell(
      $(p)
        .find('w\\:t')
        .map((__, t) => $(t).text())
        .get()
        .join('')
    );
    if (line.length >= 4) textLines.push(line);
  });
  if (textLines.length < 5) {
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

  return {
    ok: true,
    kind: 'docx',
    sourceName,
    matrices,
    textLines: textLines.slice(0, 500),
  };
}

function parseDocx(buf, sourceName, req) {
  const nodeRequire = createRequire(import.meta.url);
  const yauzl = nodeRequire(loadFromBase(req.baseNodeModules, 'yauzl/index.js') || 'yauzl');
  const cheerio = nodeRequire(loadFromBase(req.baseNodeModules, 'cheerio/dist/commonjs/index.js') || 'cheerio');

  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err || new Error('docx 打开失败'));
        return;
      }
      // 关键修复：yauzl.fromBuffer 的 BufferSlicer 永不触发 'close'，必须在 stream 'end' / zipfile 'end' 直接结算！
      let settled = false;
      const finishResolve = (val) => {
        if (settled) return;
        settled = true;
        try {
          zipfile.close();
        } catch {
          // ignore
        }
        resolve(val);
      };
      const finishReject = (e) => {
        if (settled) return;
        settled = true;
        try {
          zipfile.close();
        } catch {
          // ignore
        }
        reject(e);
      };

      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        if (settled) return;
        if (entry.fileName === 'word/document.xml') {
          zipfile.openReadStream(entry, (sErr, stream) => {
            if (sErr || !stream) {
              finishReject(sErr || new Error('document.xml 读取失败'));
              return;
            }
            const chunks = [];
            let size = 0;
            stream.on('data', (c) => {
              if (settled) return;
              size += c.length;
              if (size > 12 * 1024 * 1024) {
                stream.destroy();
                finishReject(new Error('docx document.xml 超过安全体积上限 (12MB)'));
                return;
              }
              chunks.push(c);
            });
            stream.on('end', () => {
              if (settled) return;
              try {
                const docXml = Buffer.concat(chunks).toString('utf-8');
                finishResolve(extractDocxResult(docXml, sourceName, cheerio));
              } catch (parseErr) {
                finishReject(parseErr);
              }
            });
            stream.on('error', (streamErr) => finishReject(streamErr));
          });
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.on('end', () => {
        finishResolve({ ok: true, kind: 'docx', sourceName, matrices: [], textLines: [] });
      });
      zipfile.on('error', (zErr) => finishReject(zErr));
    });
  });
}

async function parseDoc(buf, sourceName, req) {
  const nodeRequire = createRequire(import.meta.url);
  // word-extractor 的入口为 lib/word.js（无 index.js）
  const WordExtractor = nodeRequire(
    loadFromBase(req.baseNodeModules, 'word-extractor/lib/word.js') ||
      loadFromBase(req.baseNodeModules, 'word-extractor/index.js') ||
      'word-extractor'
  );
  const extractor = new WordExtractor();
  const doc = await extractor.extract(buf);
  const body = doc.getBody() || '';
  const textLines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 2);
  return { ok: true, kind: 'doc', sourceName, textLines: textLines.slice(0, 1200) };
}

function decodeZipFileName(entry, iconv) {
  // 若 UTF-8 标志位 (bit 11) 未置位，尝试用 GBK/CP936 解码中文文件名
  if (Buffer.isBuffer(entry.fileName)) {
    const isUtf8 = (entry.generalPurposeBitFlag & 0x800) !== 0;
    if (isUtf8) return entry.fileName.toString('utf-8');
    const gbk = iconv.decode(entry.fileName, 'gbk');
    return gbk;
  }
  return String(entry.fileName || '');
}

function extractZipEntries(buf, req) {
  const nodeRequire = createRequire(import.meta.url);
  const yauzl = nodeRequire(loadFromBase(req.baseNodeModules, 'yauzl/index.js') || 'yauzl');
  const iconv = nodeRequire(loadFromBase(req.baseNodeModules, 'iconv-lite/lib/index.js') || 'iconv-lite');

  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true, decodeStrings: false }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err || new Error('ZIP 打开失败'));
        return;
      }
      const files = [];
      let acceptedBytes = 0;
      let streamedBytes = 0;
      let settled = false;
      const finishResolve = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const finishReject = (e) => {
        if (settled) return;
        settled = true;
        reject(e);
      };

      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        if (settled) return;
        const rawName = decodeZipFileName(entry, iconv).replace(/\\/g, '/');
        if (rawName.endsWith('/') || rawName.includes('..') || rawName.startsWith('__MACOSX/')) {
          zipfile.readEntry();
          return;
        }
        const ext = path.extname(rawName).toLowerCase();
        if (!['.xlsx', '.xls', '.docx', '.doc', '.pdf', '.csv'].includes(ext)) {
          zipfile.readEntry();
          return;
        }
        if (files.length >= MAX_ZIP_ENTRIES) {
          finishResolve({ ok: true, kind: 'zip', files });
          return;
        }
        if (entry.uncompressedSize > MAX_ZIP_SINGLE_BYTES) {
          zipfile.readEntry();
          return;
        }
        zipfile.openReadStream(entry, (sErr, stream) => {
          if (sErr || !stream) {
            zipfile.readEntry();
            return;
          }
          const chunks = [];
          let curBytes = 0;
          let overflow = false;
          let advanced = false;
          const advanceNext = () => {
            if (advanced || settled) return;
            advanced = true;
            if (acceptedBytes >= MAX_ZIP_TOTAL_BYTES || streamedBytes >= MAX_ZIP_STREAMED_BYTES || files.length >= MAX_ZIP_ENTRIES) {
              finishResolve({ ok: true, kind: 'zip', files });
              return;
            }
            zipfile.readEntry();
          };
          stream.on('data', (c) => {
            if (overflow || settled) return;
            curBytes += c.length;
            streamedBytes += c.length;
            if (
              curBytes > MAX_ZIP_SINGLE_BYTES ||
              acceptedBytes + curBytes > MAX_ZIP_TOTAL_BYTES ||
              streamedBytes > MAX_ZIP_STREAMED_BYTES
            ) {
              overflow = true;
              stream.destroy();
              advanceNext();
              return;
            }
            chunks.push(c);
          });
          stream.on('end', () => {
            if (!overflow && acceptedBytes + curBytes <= MAX_ZIP_TOTAL_BYTES) {
              acceptedBytes += curBytes;
              files.push({
                name: path.basename(rawName),
                ext: ext.slice(1),
                base64: Buffer.concat(chunks).toString('base64'),
              });
            }
            advanceNext();
          });
          stream.on('close', () => advanceNext());
          stream.on('error', () => advanceNext());
        });
      });
      zipfile.on('end', () => finishResolve({ ok: true, kind: 'zip', files }));
      zipfile.on('error', finishReject);
    });
  });
}

async function main() {
  try {
    const raw = await readAllStdin();
    const req = JSON.parse(raw);
    const buf = Buffer.from(req.base64, 'base64');
    let result;
    if (req.kind === 'excel') {
      result = await parseExcel(buf, req.sourceName || '岗位表.xlsx', req);
    } else if (req.kind === 'pdf') {
      result = await parsePdf(buf, req.sourceName || '岗位表.pdf', req);
    } else if (req.kind === 'docx') {
      result = await parseDocx(buf, req.sourceName || '岗位表.docx', req);
    } else if (req.kind === 'doc') {
      result = await parseDoc(buf, req.sourceName || '岗位表.doc', req);
    } else if (req.kind === 'zip') {
      result = await extractZipEntries(buf, req);
    } else {
      throw new Error(`unsupported worker kind: ${req.kind}`);
    }
    process.stdout.write(JSON.stringify(result));
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }
}

main();
