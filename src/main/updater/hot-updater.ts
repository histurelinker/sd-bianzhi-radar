import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AppSettings,
  AppUpdateInfo,
  RulesUpdateInfo,
  UpdateDownloadProgress,
} from '../../shared/types';
import { compareDotVersions, RulesManager, sha256Buffer } from '../rules-manager';

const execFileAsync = promisify(execFile);

interface RemoteRulesManifest {
  version: string;
  updatedAt: string;
  changelog: string;
  minAppVersion?: string;
  sourceCount?: number;
  sha256: string;
  bundlePath?: string; // e.g. "resources/rules-bundle.json"
  releaseAssetUrl?: string;
}

interface RemoteAppManifest {
  version: string;
  publishedAt: string;
  changelog: string;
  installerFileName: string;
  sha256: string;
  sizeBytes?: number;
  releaseTag?: string;
}

/**
 * 构建多条“国内免翻墙加速线路 + 直连兜底”候选 URL 列表
 */
export function buildMirrorCandidateUrls(
  repo: string,
  kind: 'raw' | 'release',
  relPathOrTagAsset: string,
  customMirrorBase?: string
): string[] {
  const cleanRepo = (repo || 'histurelinker/sd-bianzhi-radar').trim().replace(/^\/+|\/+$/g, '');
  const urls: string[] = [];

  if (kind === 'raw') {
    const rel = relPathOrTagAsset.replace(/^\/+/, '');
    const rawOrigin = `https://raw.githubusercontent.com/${cleanRepo}/main/${rel}`;
    if (customMirrorBase?.trim()) {
      const base = customMirrorBase.trim().replace(/\/+$/, '');
      urls.push(`${base}/raw/${rel}`);
      urls.push(`${base}/${rawOrigin}`);
    }
    // jsDelivr CDN（国内宽带高可用、支持秒级拉取规则包与清单）
    urls.push(`https://cdn.jsdelivr.net/gh/${cleanRepo}@main/${rel}`);
    urls.push(`https://fastly.jsdelivr.net/gh/${cleanRepo}@main/${rel}`);
    // 国内公开 GitHub 加速反代节点
    urls.push(`https://ghfast.top/${rawOrigin}`);
    urls.push(`https://gh-proxy.com/${rawOrigin}`);
    // 原始直连兜底（开代理或海外环境）
    urls.push(rawOrigin);
  } else {
    // release format: "<tag>/<filename>"
    const asset = relPathOrTagAsset.replace(/^\/+/, '');
    const releaseOrigin = `https://github.com/${cleanRepo}/releases/download/${asset}`;
    if (customMirrorBase?.trim()) {
      const base = customMirrorBase.trim().replace(/\/+$/, '');
      urls.push(`${base}/releases/${asset}`);
      urls.push(`${base}/${releaseOrigin}`);
    }
    urls.push(`https://ghfast.top/${releaseOrigin}`);
    urls.push(`https://gh-proxy.com/${releaseOrigin}`);
    urls.push(`https://hk.gh-proxy.com/${releaseOrigin}`);
    urls.push(releaseOrigin);
  }

  return [...new Set(urls)];
}

function downloadBufferOnce(
  urlStr: string,
  timeoutMs = 12000,
  onProgress?: (loaded: number, total: number) => void,
  redirectDepth = 0
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch (e) {
      reject(e);
      return;
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'QiluBianzhiRadar-Updater/1.0',
          'Cache-Control': 'no-cache',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectDepth < 5) {
          res.resume();
          const next = new URL(res.headers.location, urlStr).toString();
          downloadBufferOnce(next, timeoutMs, onProgress, redirectDepth + 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const total = Number(res.headers['content-length'] || 0);
        const chunks: Buffer[] = [];
        let loaded = 0;
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          loaded += chunk.length;
          onProgress?.(loaded, total);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error(`下载超时 (${timeoutMs}ms)`)));
    req.on('error', reject);
    req.end();
  });
}

async function downloadBufferSmart(
  urlStr: string,
  timeoutMs = 12000,
  onProgress?: (loaded: number, total: number) => void
): Promise<Buffer> {
  try {
    return await downloadBufferOnce(urlStr, timeoutMs, onProgress);
  } catch (directErr) {
    // 兼容部分用户开启本地 HTTP 代理的环境：回退到 Electron net.fetch / Fetch API
    try {
      const electronMod = (() => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-var-requires
          return require('electron') as { net?: { fetch?: typeof fetch } };
        } catch {
          return null;
        }
      })();
      const fetchFn = electronMod?.net?.fetch || globalThis.fetch;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchFn(urlStr, {
          headers: { 'User-Agent': 'QiluBianzhiRadar-Updater/1.0', 'Cache-Control': 'no-cache' },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const total = Number(res.headers.get('content-length') || 0);
        const reader = res.body?.getReader();
        if (!reader) {
          const ab = await res.arrayBuffer();
          return Buffer.from(ab);
        }
        const chunks: Buffer[] = [];
        let loaded = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            const b = Buffer.from(value);
            chunks.push(b);
            loaded += b.length;
            onProgress?.(loaded, total);
          }
        }
        return Buffer.concat(chunks);
      } finally {
        clearTimeout(timer);
      }
    } catch {
      throw directErr;
    }
  }
}

async function fetchJsonWithMirrors<T>(
  urls: string[],
  timeoutMs = 8000
): Promise<{ data: T; mirrorUsed: string }> {
  const errors: string[] = [];
  for (const u of urls) {
    try {
      // 加时间戳防 CDN 旧缓存
      const sep = u.includes('?') ? '&' : '?';
      const buf = await downloadBufferSmart(`${u}${sep}_t=${Date.now()}`, timeoutMs);
      const text = buf.toString('utf-8');
      const data = JSON.parse(text) as T;
      return { data, mirrorUsed: u };
    } catch (err) {
      errors.push(`${u}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`所有更新线路均暂不可达：\n${errors.slice(0, 3).join('\n')}`);
}

export class HotUpdater {
  constructor(
    private currentAppVersion: string,
    private rulesManager: RulesManager,
    private getSettings: () => AppSettings,
    private onProgress: (p: UpdateDownloadProgress) => void
  ) {}

  /**
   * 检查第 1 层：规则库热更新（网站清单 + 解析规则）
   */
  async checkRulesUpdate(): Promise<RulesUpdateInfo> {
    const settings = this.getSettings();
    const manifestUrls = buildMirrorCandidateUrls(
      settings.updateRepo,
      'raw',
      'updates/rules-manifest.json',
      settings.customMirrorBase
    );
    const { data, mirrorUsed } = await fetchJsonWithMirrors<RemoteRulesManifest>(manifestUrls, 9000);
    const currentVersion = this.rulesManager.getVersion();
    const hasUpdate = compareDotVersions(data.version, currentVersion) > 0;
    const bundleRel = data.bundlePath || 'resources/rules-bundle.json';
    const downloadUrls = buildMirrorCandidateUrls(
      settings.updateRepo,
      'raw',
      bundleRel,
      settings.customMirrorBase
    );
    if (data.releaseAssetUrl) {
      downloadUrls.push(data.releaseAssetUrl);
    }

    return {
      hasUpdate,
      currentVersion,
      latestVersion: data.version,
      changelog: data.changelog || '已更新山东各地招聘官网规则与修复失效栏目',
      publishedAt: data.updatedAt || '',
      downloadUrls,
      sha256: data.sha256 || '',
      sourceCount: data.sourceCount || 0,
      mirrorUsed,
    };
  }

  /**
   * 执行第 1 层热更新：下载规则包 -> SHA-256 校验 -> 原子热替换（无需重启！）
   */
  async applyRulesUpdate(info: RulesUpdateInfo): Promise<{ version: string; sourceCount: number }> {
    let lastErr = '';
    for (const url of info.downloadUrls) {
      try {
        this.onProgress({
          kind: 'rules',
          percent: 15,
          downloadedBytes: 0,
          totalBytes: 0,
          mirrorUrl: url,
          stage: 'downloading',
          message: '正在从国内高速通道下载最新网址规则库...',
        });
        const sep = url.includes('?') ? '&' : '?';
        const buf = await downloadBufferSmart(`${url}${sep}_t=${Date.now()}`, 15000, (loaded, total) => {
          const pct = total > 0 ? Math.min(85, Math.round((loaded / total) * 85)) : 50;
          this.onProgress({
            kind: 'rules',
            percent: pct,
            downloadedBytes: loaded,
            totalBytes: total,
            mirrorUrl: url,
            stage: 'downloading',
            message: '正在下载最新招聘网址规则库...',
          });
        });

        this.onProgress({
          kind: 'rules',
          percent: 92,
          downloadedBytes: buf.length,
          totalBytes: buf.length,
          mirrorUrl: url,
          stage: 'verifying',
          message: '正在校验文件完整性...',
        });

        if (info.sha256) {
          const actual = sha256Buffer(buf);
          if (actual.toLowerCase() !== info.sha256.toLowerCase()) {
            throw new Error(`规则包校验码不匹配（期望 ${info.sha256.slice(0, 8)}，实得 ${actual.slice(0, 8)}）`);
          }
        }

        const updated = this.rulesManager.applyHotBundle(buf.toString('utf-8'));
        this.onProgress({
          kind: 'rules',
          percent: 100,
          downloadedBytes: buf.length,
          totalBytes: buf.length,
          mirrorUrl: url,
          stage: 'done',
          message: `规则库已热更新至 v${updated.version}（共 ${updated.sources.length} 个站点），无需重启已生效！`,
        });
        return { version: updated.version, sourceCount: updated.sources.length };
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
    this.onProgress({
      kind: 'rules',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      mirrorUrl: '',
      stage: 'error',
      message: `规则库更新失败：${lastErr}`,
    });
    throw new Error(`规则库下载失败：${lastErr}`);
  }

  /**
   * 检查第 2 层：软件本体版本更新
   */
  async checkAppUpdate(): Promise<AppUpdateInfo> {
    const settings = this.getSettings();
    const manifestUrls = buildMirrorCandidateUrls(
      settings.updateRepo,
      'raw',
      'updates/app-manifest.json',
      settings.customMirrorBase
    );
    const { data, mirrorUsed } = await fetchJsonWithMirrors<RemoteAppManifest>(manifestUrls, 9000);
    const hasUpdate = compareDotVersions(data.version, this.currentAppVersion) > 0;
    const tag = data.releaseTag || `v${data.version}`;
    const encodedFile = encodeURIComponent(data.installerFileName);
    const installerUrls = buildMirrorCandidateUrls(
      settings.updateRepo,
      'release',
      `${tag}/${encodedFile}`,
      settings.customMirrorBase
    );

    return {
      hasUpdate,
      currentVersion: this.currentAppVersion,
      latestVersion: data.version,
      changelog: data.changelog || '新版本已发布，包含功能优化与采集增强',
      publishedAt: data.publishedAt || '',
      installerUrls,
      installerFileName: data.installerFileName,
      sha256: data.sha256 || '',
      sizeBytes: data.sizeBytes,
      mirrorUsed,
    };
  }

  /**
   * 下载新版 Windows 安装包并校验 SHA-256，返回本地待运行安装包路径
   */
  async downloadAppInstaller(info: AppUpdateInfo): Promise<string> {
    const outDir = path.join(os.tmpdir(), 'sd-bianzhi-radar-updates');
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, info.installerFileName);

    let lastErr = '';
    for (const url of info.installerUrls) {
      try {
        this.onProgress({
          kind: 'app',
          percent: 1,
          downloadedBytes: 0,
          totalBytes: info.sizeBytes || 0,
          mirrorUrl: url,
          stage: 'downloading',
          message: '正在连接国内高速线路下载新版本安装包...',
        });

        const buf = await downloadBufferSmart(url, 180000, (loaded, total) => {
          const denom = total || info.sizeBytes || 1;
          const pct = Math.min(94, Math.round((loaded / denom) * 94));
          const mb = (loaded / 1048576).toFixed(1);
          const totalMb = total ? (total / 1048576).toFixed(1) : '?';
          this.onProgress({
            kind: 'app',
            percent: pct,
            downloadedBytes: loaded,
            totalBytes: total || info.sizeBytes || 0,
            mirrorUrl: url,
            stage: 'downloading',
            message: `正在下载新版本 (${mb} MB / ${totalMb} MB)...`,
          });
        });

        this.onProgress({
          kind: 'app',
          percent: 96,
          downloadedBytes: buf.length,
          totalBytes: buf.length,
          mirrorUrl: url,
          stage: 'verifying',
          message: '正在校验安装包完整性（SHA-256）...',
        });

        if (info.sha256) {
          const actual = sha256Buffer(buf);
          if (actual.toLowerCase() !== info.sha256.toLowerCase()) {
            throw new Error(`安装包校验失败，自动切换下一线路重试`);
          }
        }

        fs.writeFileSync(outPath, buf);
        this.onProgress({
          kind: 'app',
          percent: 100,
          downloadedBytes: buf.length,
          totalBytes: buf.length,
          mirrorUrl: url,
          stage: 'installing',
          message: '下载校验完成，即将启动自动升级程序并重启软件...',
        });
        return outPath;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    this.onProgress({
      kind: 'app',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      mirrorUrl: '',
      stage: 'error',
      message: `下载更新包失败：${lastErr}`,
    });
    throw new Error(`无法从任何线路下载新版安装包：${lastErr}`);
  }

  /**
   * 维护者一键发布当前规则库热更新到 GitHub（支持本机 gh CLI 免填 Token，或 GitHub Token API 推送）
   */
  async publishCurrentRules(changelog: string): Promise<{ version: string; sha256: string }> {
    const settings = this.getSettings();
    const repo = settings.updateRepo.trim();
    const updated = this.rulesManager.saveLocalEdit(this.rulesManager.getSources(), changelog);
    const bundleJson = JSON.stringify(updated, null, 2);
    const bundleSha = sha256Buffer(bundleJson);

    const manifest: RemoteRulesManifest = {
      version: updated.version,
      updatedAt: updated.updatedAt,
      changelog,
      minAppVersion: updated.minAppVersion || '1.0.0',
      sourceCount: updated.sources.length,
      sha256: bundleSha,
      bundlePath: 'resources/rules-bundle.json',
    };
    const manifestJson = JSON.stringify(manifest, null, 2);

    // 优先使用 GitHub REST API（gh auth token 或设置的 Token），不依赖当前工作目录是否是 git 仓库
    let token = settings.githubPublishToken?.trim() || '';
    if (!token) {
      try {
        const { stdout } = await execFileAsync('gh', ['auth', 'token'], { timeout: 8000 });
        token = stdout.trim();
      } catch {
        throw new Error('未检测到本机 GitHub CLI 登录态，请在设置中填写 GitHub 发布 Token 或先运行 gh auth login');
      }
    }

    const putGithubFile = async (filePath: string, contentUtf8: string, commitMsg: string) => {
      const apiUrl = `https://api.github.com/repos/${repo}/contents/${filePath}`;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'QiluBianzhiRadar-Publisher/1.0',
        'Content-Type': 'application/json',
      };
      // 先获取现有文件 sha（用于更新覆盖）
      let existingSha: string | undefined;
      const getRes = await fetch(apiUrl, { headers });
      if (getRes.ok) {
        const meta = (await getRes.json()) as { sha?: string };
        existingSha = meta.sha;
      }

      const body = {
        message: commitMsg,
        content: Buffer.from(contentUtf8, 'utf-8').toString('base64'),
        ...(existingSha ? { sha: existingSha } : {}),
      };
      const putRes = await fetch(apiUrl, {
        method: 'PUT',
        headers,
        body: JSON.stringify(body),
      });
      if (!putRes.ok) {
        const errText = await putRes.text();
        throw new Error(`推送 ${filePath} 失败 (HTTP ${putRes.status}): ${errText.slice(0, 160)}`);
      }
    };

    await putGithubFile('resources/rules-bundle.json', bundleJson, `rules: publish v${updated.version} - ${changelog}`);
    await putGithubFile('updates/rules-manifest.json', manifestJson, `rules-manifest: v${updated.version}`);

    return { version: updated.version, sha256: bundleSha };
  }
}
