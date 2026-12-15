import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AppSettings,
  AppUpdateInfo,
  PublishAppOptions,
  PublishRulesOptions,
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
  rolloutAll?: boolean;
  forceUpdate?: boolean;
}

interface RemoteAppManifest {
  version: string;
  publishedAt: string;
  changelog: string;
  installerFileName: string;
  sha256: string;
  sizeBytes?: number;
  releaseTag?: string;
  rolloutAll?: boolean;
  forceUpdate?: boolean;
}

/**
 * 评估该更新是否应向当前设备推送：
 * - rolloutAll === true（全量升级）：全部已安装设备均会收到更新弹窗
 * - rolloutAll === false（仅灰度测试）：仅维护者模式设备可见预览，不打扰亲属设备
 */
export function evaluateRolloutVisibility(
  latestVersion: string,
  currentVersion: string,
  rolloutAll: boolean | undefined,
  isMaintainerMode: boolean
): { hasUpdate: boolean; isCanaryPreview: boolean; rolloutAll: boolean } {
  const isAll = rolloutAll !== false;
  const isNewer = compareDotVersions(latestVersion, currentVersion) > 0;
  if (!isNewer) {
    return { hasUpdate: false, isCanaryPreview: false, rolloutAll: isAll };
  }
  if (isAll) {
    return { hasUpdate: true, isCanaryPreview: false, rolloutAll: true };
  }
  if (isMaintainerMode) {
    return { hasUpdate: true, isCanaryPreview: true, rolloutAll: false };
  }
  return { hasUpdate: false, isCanaryPreview: false, rolloutAll: false };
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
    // 优先使用无长周期分支缓存的国内实时 GitHub 代理与 Fastly，避免 cdn.jsdelivr.net 24h 旧缓存遮蔽新版
    urls.push(`https://ghfast.top/${rawOrigin}`);
    urls.push(`https://gh-proxy.com/${rawOrigin}`);
    urls.push(`https://fastly.jsdelivr.net/gh/${cleanRepo}@main/${rel}`);
    urls.push(`https://cdn.jsdelivr.net/gh/${cleanRepo}@main/${rel}`);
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
    // 兼容本地代理环境：安全使用 Electron net.request（绝不用易炸 ByteString 的 net.fetch）
    try {
      const electronMod = (() => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-var-requires
          return require('electron') as { net?: { request?: (opts: { method: string; url: string; redirect?: 'follow' }) => Electron.ClientRequest } };
        } catch {
          return null;
        }
      })();
      if (electronMod?.net?.request) {
        return await new Promise<Buffer>((resolve, reject) => {
          const req = electronMod.net!.request!({ method: 'GET', url: urlStr, redirect: 'follow' });
          const timer = setTimeout(() => {
            try { req.abort(); } catch { /* ignore */ }
            reject(new Error(`更新下载超时 (${timeoutMs}ms)`));
          }, timeoutMs);
          req.setHeader('User-Agent', 'QiluBianzhiRadar-Updater/1.0');
          req.setHeader('Cache-Control', 'no-cache');
          req.on('response', (res) => {
            const status = res.statusCode || 0;
            if (status < 200 || status >= 300) {
              clearTimeout(timer);
              reject(new Error(`HTTP ${status}`));
              return;
            }
            const rawLen = res.headers['content-length'];
            const total = Number(Array.isArray(rawLen) ? rawLen[0] : rawLen || 0);
            const chunks: Buffer[] = [];
            let loaded = 0;
            res.on('data', (chunk: Buffer) => {
              chunks.push(chunk);
              loaded += chunk.length;
              onProgress?.(loaded, total);
            });
            res.on('end', () => {
              clearTimeout(timer);
              resolve(Buffer.concat(chunks));
            });
            res.on('error', (err) => {
              clearTimeout(timer);
              reject(err);
            });
          });
          req.on('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
          req.end();
        });
      }
      throw directErr;
    } catch {
      throw directErr;
    }
  }
}

/**
 * 多线路并行拉取 JSON 清单（短宽限窗口竞速并取最高版本号），彻底免疫单一 CDN 缓存滞后，
 * 同时不会因某个在大陆不可达的直连节点拖慢检查速度。
 */
async function fetchJsonWithMirrors<T extends { version?: string }>(
  urls: string[],
  timeoutMs = 7000
): Promise<{ data: T; mirrorUsed: string }> {
  const candidates = urls.slice(0, 5);
  if (candidates.length === 0) {
    throw new Error('未配置可用的更新线路');
  }

  return new Promise((resolve, reject) => {
    const successes: { data: T; mirrorUsed: string }[] = [];
    const errors: string[] = [];
    let settledCount = 0;
    let finished = false;
    let graceTimer: NodeJS.Timeout | null = null;

    const finalize = () => {
      if (finished) return;
      finished = true;
      if (graceTimer) clearTimeout(graceTimer);
      if (successes.length > 0) {
        successes.sort((a, b) =>
          compareDotVersions(String(b.data?.version || '0'), String(a.data?.version || '0'))
        );
        resolve(successes[0]);
      } else {
        reject(new Error(`所有更新线路均暂不可达：\n${errors.slice(0, 3).join('\n')}`));
      }
    };

    const stamp = Date.now();
    for (const u of candidates) {
      const sep = u.includes('?') ? '&' : '?';
      downloadBufferSmart(`${u}${sep}_t=${stamp}`, timeoutMs)
        .then((buf) => {
          const data = JSON.parse(buf.toString('utf-8')) as T;
          successes.push({ data, mirrorUsed: u });
          // 首条线路返回后仅额外等待 1.2 秒让其他高速线路补齐并取最高版本，兼顾速度与实时性
          if (!graceTimer && !finished) {
            graceTimer = setTimeout(finalize, 1200);
          }
        })
        .catch((err) => {
          errors.push(`${u}: ${err instanceof Error ? err.message : String(err)}`);
        })
        .finally(() => {
          settledCount += 1;
          if (settledCount >= candidates.length) {
            finalize();
          }
        });
    }
  });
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
    const vis = evaluateRolloutVisibility(
      data.version,
      currentVersion,
      data.rolloutAll,
      settings.maintainerMode
    );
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
      hasUpdate: vis.hasUpdate,
      currentVersion,
      latestVersion: data.version,
      changelog: data.changelog || '已更新山东各地招聘官网规则与修复失效栏目',
      publishedAt: data.updatedAt || '',
      downloadUrls,
      sha256: data.sha256 || '',
      sourceCount: data.sourceCount || 0,
      rolloutAll: vis.rolloutAll,
      forceUpdate: Boolean(data.forceUpdate),
      isCanaryPreview: vis.isCanaryPreview,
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
    const vis = evaluateRolloutVisibility(
      data.version,
      this.currentAppVersion,
      data.rolloutAll,
      settings.maintainerMode
    );
    const tag = data.releaseTag || `v${data.version}`;
    const encodedFile = encodeURIComponent(data.installerFileName);
    const installerUrls = buildMirrorCandidateUrls(
      settings.updateRepo,
      'release',
      `${tag}/${encodedFile}`,
      settings.customMirrorBase
    );

    return {
      hasUpdate: vis.hasUpdate,
      currentVersion: this.currentAppVersion,
      latestVersion: data.version,
      changelog: data.changelog || '新版本已发布，包含功能优化与采集增强',
      publishedAt: data.publishedAt || '',
      installerUrls,
      installerFileName: data.installerFileName,
      sha256: data.sha256 || '',
      sizeBytes: data.sizeBytes,
      rolloutAll: vis.rolloutAll,
      forceUpdate: Boolean(data.forceUpdate),
      isCanaryPreview: vis.isCanaryPreview,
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
   * 维护者一键发布当前规则库热更新到 GitHub（支持勾选是否全量推送给全部已安装设备）
   */
  async publishCurrentRules(
    opts: PublishRulesOptions
  ): Promise<{ version: string; sha256: string; rolloutAll: boolean }> {
    const settings = this.getSettings();
    const repo = settings.updateRepo.trim();
    const changelog = opts.changelog.trim() || '修复并更新全山东招聘官网规则库';
    const rolloutAll = opts.rolloutAll !== false;
    const forceUpdate = Boolean(opts.forceUpdate);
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
      rolloutAll,
      forceUpdate,
    };
    const manifestJson = JSON.stringify(manifest, null, 2);

    let token = settings.githubPublishToken?.trim() || '';
    if (!token) {
      try {
        const { stdout } = await execFileAsync('gh', ['auth', 'token'], { timeout: 8000 });
        token = stdout.trim();
      } catch {
        throw new Error('未检测到本机 GitHub CLI 登录态，请在设置中填写 GitHub 发布 Token 或先登录 gh');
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

    const tagLabel = rolloutAll ? '[全量推送]' : '[仅维护者灰度]';
    await putGithubFile(
      'resources/rules-bundle.json',
      bundleJson,
      `rules: publish v${updated.version} ${tagLabel} - ${changelog}`
    );
    await putGithubFile(
      'updates/rules-manifest.json',
      manifestJson,
      `rules-manifest: v${updated.version} ${tagLabel}`
    );

    // 自动通知 jsDelivr 清理边缘缓存，确保旧版本客户端秒级拉到新规则清单
    for (const rel of ['updates/rules-manifest.json', 'resources/rules-bundle.json']) {
      try {
        await fetch(`https://purge.jsdelivr.net/gh/${repo}@main/${rel}`);
      } catch {
        // ignore
      }
    }

    return { version: updated.version, sha256: bundleSha, rolloutAll };
  }

  /**
   * 维护者在软件内一键打包并发布软件本体升级（零命令行！自动改版本号、打包、上传并按选项决定是否全量推送）
   */
  async publishAppUpdate(
    opts: PublishAppOptions
  ): Promise<{ version: string; rolloutAll: boolean; logTail: string }> {
    const settings = this.getSettings();
    const projectRoot = (settings.projectRoot || 'E:\\开发项目\\sd-bianzhi-radar').trim();
    const pkgPath = path.join(projectRoot, 'package.json');
    const releaseScript = path.join(projectRoot, 'scripts', 'release-app.mjs');
    if (!fs.existsSync(pkgPath) || !fs.existsSync(releaseScript)) {
      throw new Error(`未在 ${projectRoot} 找到开发工程目录，请先在设置中确认工程路径`);
    }

    const nextVer = opts.nextVersion.trim().replace(/^v/i, '');
    if (!/^\d+\.\d+\.\d+$/.test(nextVer)) {
      throw new Error('新版本号格式应为如 1.0.2（三位数字）');
    }

    // 同步当前维护者本地最新规则到工程 resources/rules-bundle.json
    fs.writeFileSync(
      path.join(projectRoot, 'resources', 'rules-bundle.json'),
      JSON.stringify(this.rulesManager.getBundle(), null, 2),
      'utf-8'
    );

    // 自动更新 package.json 版本号
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version: string };
    pkg.version = nextVer;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');

    const args = [
      releaseScript,
      opts.rolloutAll ? '--rollout-all' : '--canary',
      ...(opts.forceUpdate ? ['--force'] : []),
      opts.changelog.trim() || `齐鲁编制雷达 v${nextVer} 升级`,
    ];

    return new Promise((resolve, reject) => {
      const child = spawn('node', args, { cwd: projectRoot, windowsHide: true });
      const logs: string[] = [];
      child.stdout.on('data', (d: Buffer) => logs.push(d.toString('utf-8')));
      child.stderr.on('data', (d: Buffer) => logs.push(d.toString('utf-8')));
      child.on('error', reject);
      child.on('close', (code) => {
        const tail = logs.join('').slice(-600);
        if (code === 0) {
          resolve({ version: nextVer, rolloutAll: opts.rolloutAll, logTail: tail });
        } else {
          reject(new Error(`一键打包发布失败 (退出码 ${code})：\n${tail}`));
        }
      });
    });
  }
}
