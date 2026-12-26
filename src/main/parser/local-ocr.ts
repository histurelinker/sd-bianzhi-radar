import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OcrCapabilityInfo } from '../../shared/types';

let configuredOcrScriptPath: string | null = null;
let cachedCapability: OcrCapabilityInfo | null = null;
let ocrQueueTail: Promise<unknown> = Promise.resolve();

export function registerOcrScriptPath(scriptPath: string): void {
  configuredOcrScriptPath = scriptPath;
}

function resolveOcrScriptPath(): string {
  if (configuredOcrScriptPath) {
    return configuredOcrScriptPath;
  }
  const candidates = [
    path.join(process.cwd(), 'resources', 'scripts', 'win-ocr.ps1'),
    path.join(__dirname, '..', '..', '..', 'resources', 'scripts', 'win-ocr.ps1'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

function getSystemPowerShellPath(): string {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  return path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * 清洗 Windows.Media.Ocr 中文识别时在汉字/中文标点之间自动插入的多余空格（M0 实测验证项）
 * 注意：严禁粘连两个纯数字之间的空格（如 "2026-12-1 8:00" 绝不能粘成 "2026-12-18:00"！）
 */
export function normalizeWinOcrText(raw: string): string {
  if (!raw) return '';
  return raw
    .split(/\r?\n/)
    .map((line) =>
      line
        // 清理 汉字/标点 与 汉字/数字/标点 间空格，以及 冒号两侧数字空格（17 : 00 -> 17:00），保留数字与数字间的日期时间分隔空格
        .replace(/([\u4e00-\u9fa5：，、；（）《》\-~～])\s+(?=[\u4e00-\u9fa5\d：，、；（）《》\-~～])/g, '$1')
        .replace(/([\u4e00-\u9fa5：，、；（）《》\-~～])\s+(?=[\u4e00-\u9fa5\d：，、；（）《》\-~～])/g, '$1')
        .replace(/(\d)\s+(?=[\u4e00-\u9fa5：，、；（）《》])/g, '$1')
        .replace(/(\d)\s*([:：])\s*(\d)/g, '$1$2$3')
        .replace(/\s{2,}/g, ' ')
        .trim()
    )
    .filter(Boolean)
    .join('\n');
}

function cleanupStaleOcrSlices(): void {
  try {
    const tmpDir = os.tmpdir();
    const cutoff = Date.now() - 3600 * 1000;
    for (const name of fs.readdirSync(tmpDir)) {
      if (!name.startsWith('qilu-ocr-slice-') && !name.startsWith('qilu-ocr-')) continue;
      const full = path.join(tmpDir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.mtimeMs < cutoff) fs.unlinkSync(full);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

function runOcrScriptArgs(args: string[], timeoutMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, available: false, reason: 'non_windows' });
      return;
    }
    const psExe = getSystemPowerShellPath();
    const scriptPath = resolveOcrScriptPath();
    if (!fs.existsSync(psExe) || !fs.existsSync(scriptPath)) {
      resolve({ ok: false, available: false, reason: 'script_or_powershell_missing' });
      return;
    }

    const child = execFile(
      psExe,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...args],
      {
        encoding: 'utf-8',
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout) => {
        const text = (stdout || '').trim();
        const lastLine = text.split(/\r?\n/).filter(Boolean).pop() || '';
        if (lastLine.startsWith('{')) {
          try {
            resolve(JSON.parse(lastLine));
            return;
          } catch {
            // fall through
          }
        }
        resolve({
          ok: false,
          available: false,
          reason: err?.killed ? 'timeout' : 'exec_failed',
          message: err ? err.message : 'empty_output',
        });
      }
    );

    child.on('error', () => {
      // handled in callback
    });
  });
}

/**
 * 串行探测本机 Windows 自带免费中文 OCR 能力（结果缓存，支持设置页手动重新探测 H08）
 */
export async function probeLocalOcrCapability(forceReprobe = false): Promise<OcrCapabilityInfo> {
  if (!forceReprobe && cachedCapability) {
    return cachedCapability;
  }
  const res = await runOcrScriptArgs(['-Probe'], 12000);
  const info: OcrCapabilityInfo = {
    checked: true,
    available: Boolean(res.ok && res.available),
    language: typeof res.language === 'string' ? res.language : undefined,
    languages: Array.isArray(res.languages) ? (res.languages as string[]) : undefined,
    maxImageDimension: typeof res.maxImageDimension === 'number' ? res.maxImageDimension : undefined,
    reason: typeof res.reason === 'string' ? res.reason : undefined,
  };
  // 冷启动瞬时超时或进程执行异常不永久锁死缓存，允许下次自动重试
  if (info.available || (info.reason !== 'timeout' && info.reason !== 'exec_failed')) {
    cachedCapability = info;
  }
  return info;
}

export function getCachedOcrCapability(): OcrCapabilityInfo {
  return cachedCapability || { checked: false, available: false };
}

export interface LocalOcrResult {
  ok: boolean;
  text: string;
  imageSha256: string;
  slices?: number;
  width?: number;
  height?: number;
  reason?: string;
}

/**
 * 串行（并发=1）对图片 Buffer 执行 Windows 本地免费中文 OCR（超长图自动重叠切片去重，严控大小与超时，失败无感降级）
 */
export async function runLocalOcrOnImageBuffer(
  imgBuf: Buffer,
  extHint = 'png'
): Promise<LocalOcrResult> {
  const imageSha256 = crypto.createHash('sha256').update(imgBuf).digest('hex');
  if (imgBuf.length < 128 || imgBuf.length > 10 * 1024 * 1024) {
    return { ok: false, text: '', imageSha256, reason: 'size_out_of_bounds' };
  }

  const cap = await probeLocalOcrCapability(false);
  if (!cap.available) {
    return { ok: false, text: '', imageSha256, reason: cap.reason || 'ocr_unavailable' };
  }

  const isWebpMagic =
    imgBuf.length >= 12 &&
    imgBuf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    imgBuf.subarray(8, 12).toString('ascii') === 'WEBP';
  const cleanExt = isWebpMagic
    ? 'webp'
    : /^(png|jpg|jpeg|bmp|webp)$/i.test(extHint)
    ? extHint.toLowerCase()
    : 'png';

  const task = async (): Promise<LocalOcrResult> => {
    cleanupStaleOcrSlices();
    // GDI+ 不支持 WebP，如 Electron 运行时可用则先无损转 PNG 再交给 win-ocr.ps1
    let effectiveBuf = imgBuf;
    let effectiveExt = cleanExt;
    if (cleanExt === 'webp') {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { nativeImage } = require('electron');
        if (nativeImage) {
          const img = nativeImage.createFromBuffer(imgBuf);
          if (!img.isEmpty()) {
            effectiveBuf = img.toPNG();
            effectiveExt = 'png';
          }
        }
      } catch {
        // fall through to raw file
      }
    }
    const tmpFile = path.join(os.tmpdir(), `qilu-ocr-${process.pid}-${crypto.randomBytes(6).toString('hex')}.${effectiveExt}`);
    try {
      await fs.promises.writeFile(tmpFile, effectiveBuf);
      const res = await runOcrScriptArgs(['-FilePath', tmpFile], 18000);
      if (!res.ok || typeof res.text !== 'string') {
        return {
          ok: false,
          text: '',
          imageSha256,
          reason: typeof res.reason === 'string' ? res.reason : 'ocr_failed',
        };
      }
      return {
        ok: true,
        text: normalizeWinOcrText(res.text),
        imageSha256,
        slices: typeof res.slices === 'number' ? res.slices : 1,
        width: typeof res.width === 'number' ? res.width : undefined,
        height: typeof res.height === 'number' ? res.height : undefined,
      };
    } finally {
      try {
        if (fs.existsSync(tmpFile)) await fs.promises.unlink(tmpFile);
      } catch {
        // ignore cleanup error
      }
    }
  };

  // 单并发串行队列保护 CPU 与内存
  const runPromise = ocrQueueTail.then(task, task);
  ocrQueueTail = runPromise.catch(() => {});
  return runPromise;
}
