import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

export function sanitizeLogText(msg: string): string {
  return String(msg || '')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]{8,}/gi, '$1***REDACTED***')
    .replace(/(sk-(?:proj-|or-v1-|ant-)?[A-Za-z0-9\-_]{4})[A-Za-z0-9\-_]{10,}/g, '$1***REDACTED***')
    .replace(/(github_pat_[A-Za-z0-9_]{4})[A-Za-z0-9_]{10,}/g, '$1***REDACTED***')
    .replace(/(gh[pousr]_[A-Za-z0-9]{4})[A-Za-z0-9]{10,}/g, '$1***REDACTED***')
    .replace(/(AIza[A-Za-z0-9\-_]{4})[A-Za-z0-9\-_]{16,}/g, '$1***REDACTED***')
    .replace(/([a-z][a-z0-9+\-.]*:\/\/[^:@/\s]+:)[^@/\s]+(@)/gi, '$1***REDACTED***$2')
    .replace(/([?&](?:api_?key|access_?token|token|secret)=)[^&\s]+/gi, '$1***REDACTED***');
}

const MAX_LOG_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_ROTATED_FILES = 3;

/**
 * 轻量滚动日志器（2 MB × 3 份自动轮转，永不无限膨胀）
 */
export class RollingLogger {
  private readonly logPath: string;
  private uncaughtCount = 0;

  constructor(private readonly userDataDir: string, fileName = 'runtime.log') {
    this.logPath = path.join(userDataDir, 'logs', fileName);
  }

  getLogPath(): string {
    return this.logPath;
  }

  getUncaughtCount(): number {
    return this.uncaughtCount;
  }

  private rotateIfNeeded(): void {
    try {
      if (!fs.existsSync(this.logPath)) return;
      const stat = fs.statSync(this.logPath);
      if (stat.size < MAX_LOG_BYTES) return;
      for (let i = MAX_ROTATED_FILES - 1; i >= 1; i -= 1) {
        const src = `${this.logPath}.${i}`;
        const dst = `${this.logPath}.${i + 1}`;
        if (fs.existsSync(src)) {
          try {
            if (fs.existsSync(dst)) fs.unlinkSync(dst);
            fs.renameSync(src, dst);
          } catch {
            // ignore rotation race
          }
        }
      }
      const firstRotated = `${this.logPath}.1`;
      if (fs.existsSync(firstRotated)) {
        try {
          fs.unlinkSync(firstRotated);
        } catch {
          // ignore
        }
      }
      fs.renameSync(this.logPath, firstRotated);
    } catch {
      // ignore
    }
  }

  log(level: LogLevel, tag: string, detail: unknown): void {
    if (tag === 'uncaughtException' || tag === 'unhandledRejection') {
      this.uncaughtCount += 1;
    }
    let msg = '';
    if (detail instanceof Error) {
      msg = detail.stack || detail.message;
    } else if (typeof detail === 'object' && detail !== null) {
      try {
        msg = JSON.stringify(detail);
      } catch {
        msg = String(detail);
      }
    } else {
      msg = String(detail);
    }
    // 脱敏常见 API Key / Bearer Token / URL 凭据防止意外写入日志
    const sanitized = sanitizeLogText(msg);
    try {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
      this.rotateIfNeeded();
      fs.appendFileSync(
        this.logPath,
        `[${new Date().toISOString()}] [${level}] [${tag}] ${sanitized}\n`,
        'utf-8'
      );
    } catch {
      // ignore disk errors during logging
    }
  }

  info(tag: string, detail: unknown): void {
    this.log('INFO', tag, detail);
  }

  warn(tag: string, detail: unknown): void {
    this.log('WARN', tag, detail);
  }

  error(tag: string, detail: unknown): void {
    this.log('ERROR', tag, detail);
  }

  readTailLines(limit = 200): string[] {
    try {
      if (!fs.existsSync(this.logPath)) return [];
      const raw = fs.readFileSync(this.logPath, 'utf-8');
      const lines = raw.split(/\r?\n/).filter(Boolean);
      return lines.slice(-limit);
    } catch {
      return [];
    }
  }

  /**
   * 导出严格白名单脱敏诊断包（绝不包含 API Key、Token、个人档案、笔记或收藏明细）
   */
  buildSanitizedDiagnostics(extra: {
    effectiveAppVersion: string;
    builtinAppVersion: string;
    runtimeCompat: number;
    isHotLoaded: boolean;
    rulesVersion: string;
    hotAppState: unknown;
    dbStats: Record<string, unknown>;
    sourceHealthSummary: Record<string, unknown>;
    ocrCapability?: Record<string, unknown>;
  }): Record<string, unknown> {
    let bootstrapTail: string[] = [];
    try {
      const bootLog = path.join(this.userDataDir, 'hot-app', 'bootstrap.log');
      if (fs.existsSync(bootLog)) {
        bootstrapTail = fs
          .readFileSync(bootLog, 'utf-8')
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-80)
          .map((line) => sanitizeLogText(line));
      }
    } catch {
      // ignore
    }
    return {
      exportedAt: new Date().toISOString(),
      platform: {
        os: process.platform,
        release: os.release(),
        arch: process.arch,
        electron: process.versions.electron || '',
        node: process.versions.node || '',
        chrome: process.versions.chrome || '',
      },
      app: {
        effectiveAppVersion: extra.effectiveAppVersion,
        builtinAppVersion: extra.builtinAppVersion,
        runtimeCompat: extra.runtimeCompat,
        isHotLoaded: extra.isHotLoaded,
        rulesVersion: extra.rulesVersion,
      },
      hotAppState:
        extra.hotAppState && typeof extra.hotAppState === 'object'
          ? (() => {
              const hs = extra.hotAppState as Record<string, unknown>;
              return {
                ...hs,
                lastError: typeof hs.lastError === 'string' ? sanitizeLogText(hs.lastError) : hs.lastError,
              };
            })()
          : extra.hotAppState,
      dbStats: extra.dbStats,
      sourceHealthSummary: extra.sourceHealthSummary,
      ocrCapability: extra.ocrCapability || null,
      uncaughtCount: this.uncaughtCount,
      recentRuntimeLogs: this.readTailLines(200).map(sanitizeLogText),
      recentBootstrapLogs: bootstrapTail,
    };
  }
}
