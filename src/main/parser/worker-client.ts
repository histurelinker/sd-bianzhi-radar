import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface WorkerRuntimePaths {
  workerScriptPath: string;
  baseNodeModulesPath: string;
  pdfjsMjsPath?: string;
  pdfCmapsDir?: string;
  pdfStandardFontsDir?: string;
}

let configuredPaths: WorkerRuntimePaths | null = null;

export function registerAttachmentWorkerPaths(paths: WorkerRuntimePaths): void {
  configuredPaths = paths;
}

function resolveWorkerPaths(): WorkerRuntimePaths {
  if (configuredPaths && fs.existsSync(configuredPaths.workerScriptPath)) {
    return configuredPaths;
  }
  const cwd = process.cwd();
  const candidates = [
    path.join(cwd, 'resources', 'workers', 'attachment-worker.mjs'),
    path.join(__dirname, '..', '..', '..', 'resources', 'workers', 'attachment-worker.mjs'),
  ];
  const workerScriptPath = candidates.find((p) => fs.existsSync(p)) || candidates[0];
  const baseNodeModulesPath = path.join(path.dirname(path.dirname(path.dirname(workerScriptPath))), 'node_modules');
  const pdfjsMjsPath = path.join(baseNodeModulesPath, 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs');
  const pdfCmapsDir = path.join(baseNodeModulesPath, 'pdfjs-dist', 'cmaps');
  const pdfStandardFontsDir = path.join(baseNodeModulesPath, 'pdfjs-dist', 'standard_fonts');
  return {
    workerScriptPath,
    baseNodeModulesPath,
    pdfjsMjsPath: fs.existsSync(pdfjsMjsPath) ? pdfjsMjsPath : undefined,
    pdfCmapsDir: fs.existsSync(pdfCmapsDir) ? pdfCmapsDir : undefined,
    pdfStandardFontsDir: fs.existsSync(pdfStandardFontsDir) ? pdfStandardFontsDir : undefined,
  };
}

export interface WorkerExcelResult {
  ok: boolean;
  kind: 'excel';
  sheets?: Array<{ label: string; matrix: string[][] }>;
  truncated?: boolean;
  error?: string;
}

export interface WorkerPdfResult {
  ok: boolean;
  kind: 'pdf';
  isScanned?: boolean;
  truncated?: boolean;
  pageCount?: number;
  matrix?: string[][];
  textLines?: string[];
  error?: string;
}

export interface WorkerDocxResult {
  ok: boolean;
  kind: 'docx';
  matrices?: string[][][];
  textLines?: string[];
  error?: string;
}

export interface WorkerDocResult {
  ok: boolean;
  kind: 'doc';
  textLines?: string[];
  error?: string;
}

export interface WorkerZipResult {
  ok: boolean;
  kind: 'zip';
  files?: Array<{ name: string; ext: string; base64: string }>;
  error?: string;
}

/**
 * 在可超时强杀的独立隔离 ESM 子进程中解析不可信附件（H06 / H07）
 */
export function runIsolatedAttachmentWorker<T>(
  kind: 'excel' | 'pdf' | 'docx' | 'doc' | 'zip',
  buf: Buffer,
  sourceName: string,
  timeoutMs = 20000
): Promise<T> {
  const paths = resolveWorkerPaths();
  const payload = JSON.stringify({
    kind,
    sourceName,
    base64: buf.toString('base64'),
    baseNodeModules: paths.baseNodeModulesPath,
    pdfjsMjsPath: paths.pdfjsMjsPath,
    pdfCmapsDir: paths.pdfCmapsDir,
    pdfStandardFontsDir: paths.pdfStandardFontsDir,
  });

  return new Promise<T>((resolve, reject) => {
    const mergedNodePath = [paths.baseNodeModulesPath, process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
    const child = spawn(process.execPath, [paths.workerScriptPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: mergedNodePath },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(() => reject(new Error(`附件解析子进程超时 (${timeoutMs}ms)`)));
    }, timeoutMs);

    child.stdout.on('data', (c: Buffer) => {
      stdoutBytes += c.length;
      if (stdoutBytes > 32 * 1024 * 1024) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish(() => reject(new Error('附件解析输出超过安全上限')));
        return;
      }
      stdoutChunks.push(c);
    });

    child.stderr.on('data', (c: Buffer) => {
      if (stderrChunks.length < 20) stderrChunks.push(c);
    });

    child.on('error', (err) => finish(() => reject(err)));

    child.on('close', (code) => {
      const outStr = Buffer.concat(stdoutChunks).toString('utf-8').trim();
      const errStr = Buffer.concat(stderrChunks).toString('utf-8').trim();
      if (!outStr) {
        finish(() => reject(new Error(`附件解析进程无输出 (code=${code}): ${errStr.slice(0, 160)}`)));
        return;
      }
      try {
        const parsed = JSON.parse(outStr) as T;
        finish(() => resolve(parsed));
      } catch (e) {
        finish(() => reject(new Error(`附件解析输出非合法 JSON: ${(e as Error).message}`)));
      }
    });

    child.stdin.on('error', () => {
      // ignore EPIPE if child exits early
    });
    child.stdin.end(payload);
  });
}
