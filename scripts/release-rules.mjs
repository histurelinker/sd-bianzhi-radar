import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const noPush = args.includes('--no-push');
const rolloutAll = !args.includes('--canary');
const forceUpdate = args.includes('--force');
const changelog = args.filter((a) => !a.startsWith('--')).join(' ').trim() || '更新全山东招聘官网规则库';
const bundlePath = path.join(ROOT, 'resources', 'rules-bundle.json');
const manifestPath = path.join(ROOT, 'updates', 'rules-manifest.json');

const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf-8'));

// 自动递进规则库版本号（YYYY.MM.DD.seq）
const now = new Date();
const prefix = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
let nextVersion = `${prefix}.1`;
if (String(bundle.version || '').startsWith(prefix + '.')) {
  const seq = Number(String(bundle.version).split('.')[3] || 0) + 1;
  nextVersion = `${prefix}.${seq}`;
}

bundle.version = nextVersion;
bundle.updatedAt = now.toISOString();
bundle.changelog = changelog;

const bundleRaw = JSON.stringify(bundle, null, 2);
fs.writeFileSync(bundlePath, bundleRaw, 'utf-8');

const sha256 = crypto.createHash('sha256').update(bundleRaw, 'utf-8').digest('hex');
const manifest = {
  version: bundle.version,
  updatedAt: bundle.updatedAt,
  changelog: bundle.changelog,
  minAppVersion: bundle.minAppVersion || '1.0.0',
  sourceCount: bundle.sources.length,
  sha256,
  bundlePath: 'resources/rules-bundle.json',
  rolloutAll,
  forceUpdate,
};

fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');

console.log(
  `规则库清单已生成：v${manifest.version} (共 ${manifest.sourceCount} 个站点, 全量推送=${rolloutAll}, 强提醒=${forceUpdate}, SHA-256: ${sha256.slice(0, 12)}...)`
);

if (!noPush) {
  execSync('git add resources/rules-bundle.json updates/rules-manifest.json', { cwd: ROOT, stdio: 'inherit' });
  execSync(`git commit -m "rules: v${manifest.version} ${changelog.replace(/"/g, '')}"`, { cwd: ROOT, stdio: 'inherit' });
  execSync('git push origin main', { cwd: ROOT, stdio: 'inherit' });
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    for (const rel of ['updates/rules-manifest.json', 'resources/rules-bundle.json']) {
      const purgeUrl = `https://purge.jsdelivr.net/gh/histurelinker/sd-bianzhi-radar@main/${rel}`;
      try {
        await fetch(purgeUrl, { signal: AbortSignal.timeout(8000) });
      } catch {
        try {
          execSync(`curl.exe -sS -m 10 "${purgeUrl}" -o NUL`, { cwd: ROOT, stdio: 'ignore' });
        } catch {
          // ignore
        }
      }
    }
  }
  console.log('已推送至 GitHub 并刷新 CDN 缓存！所有已安装的亲属电脑下次检测更新时将立即弹出热更新提示。');
}
