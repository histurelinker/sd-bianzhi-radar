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
const MAX_ZIP_TOTAL_BYTES = 18 * 1024 * 1024;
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

async function parsePdf(buf, sourceName, req) {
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

      // 按 Y 坐标降序（PDF 原点在左下角），同一行容差 Y <= 4.5pt 聚类
      items.sort((a, b) => (Math.abs(b.y - a.y) > 4.5 ? b.y - a.y : a.x - b.x));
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
      let docXml = null;
      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        if (entry.fileName === 'word/document.xml') {
          zipfile.openReadStream(entry, (sErr, stream) => {
            if (sErr || !stream) {
              zipfile.close();
              reject(sErr || new Error('document.xml 读取失败'));
              return;
            }
            const chunks = [];
            let size = 0;
            stream.on('data', (c) => {
              size += c.length;
              if (size <= 12 * 1024 * 1024) chunks.push(c);
            });
            stream.on('end', () => {
              docXml = Buffer.concat(chunks).toString('utf-8');
              zipfile.close();
            });
            stream.on('error', () => zipfile.close());
          });
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.on('close', () => {
        if (!docXml) {
          resolve({ ok: true, kind: 'docx', matrices: [], textLines: [] });
          return;
        }
        const $ = cheerio.load(docXml, { xmlMode: true });
        const matrices = [];
        $('w\\:tbl').each((_, tbl) => {
          const matrix = [];
          $(tbl)
            .find('w\\:tr')
            .each((__, tr) => {
              const row = [];
              $(tr)
                .find('w\\:tc')
                .each((___, tc) => {
                  // 格内多段落用空格分隔防粘连
                  const paraTexts = $(tc)
                    .find('w\\:p')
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
                  row.push(cleanCell(paraTexts.join(' ')));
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

        resolve({
          ok: true,
          kind: 'docx',
          sourceName,
          matrices,
          textLines: textLines.slice(0, 500),
        });
      });
      zipfile.on('error', reject);
    });
  });
}

async function parseDoc(buf, sourceName, req) {
  const nodeRequire = createRequire(import.meta.url);
  const WordExtractor = nodeRequire(loadFromBase(req.baseNodeModules, 'word-extractor/index.js') || 'word-extractor');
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
      let totalBytes = 0;
      let count = 0;

      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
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
        count += 1;
        if (count > MAX_ZIP_ENTRIES || entry.uncompressedSize > MAX_ZIP_SINGLE_BYTES) {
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
          stream.on('data', (c) => {
            curBytes += c.length;
            totalBytes += c.length;
            if (curBytes > MAX_ZIP_SINGLE_BYTES || totalBytes > MAX_ZIP_TOTAL_BYTES) {
              overflow = true;
              stream.destroy();
              return;
            }
            chunks.push(c);
          });
          stream.on('end', () => {
            if (!overflow) {
              files.push({
                name: path.basename(rawName),
                ext: ext.slice(1),
                base64: Buffer.concat(chunks).toString('base64'),
              });
            }
            zipfile.readEntry();
          });
          stream.on('error', () => zipfile.readEntry());
        });
      });
      zipfile.on('end', () => resolve({ ok: true, kind: 'zip', files }));
      zipfile.on('error', reject);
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
