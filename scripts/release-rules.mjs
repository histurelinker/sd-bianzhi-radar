import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPO = 'histurelinker/sd-bianzhi-radar';

const args = process.argv.slice(2);
const noPush = args.includes('--no-push');
const rolloutAll = !args.includes('--canary');
const forceUpdate = args.includes('--force');
const changelog = args.filter((a) => !a.startsWith('--')).join(' ').trim() || '更新全山东招聘官网规则库';

const bundlePath = path.join(ROOT, 'resources', 'rules-bundle.json');
const manifestPath = path.join(ROOT, 'updates', 'rules-manifest.json');
const cryptoJs = path.join(ROOT, 'dist-electron', 'shared', 'update-crypto.js');
if (!fs.existsSync(cryptoJs)) {
  throw new Error('请先执行 npm run build:electron 编译签名模块后再发布规则库');
}
const cryptoMod = await import(pathToFileURL(cryptoJs).href);

const keyPath =
  process.env.QILU_SIGNING_KEY_PATH?.trim() ||
  path.join(os.homedir(), '.qilu-radar-release', 'ed25519-private.pem');
if (!fs.existsSync(keyPath)) {
  throw new Error(`未找到离线 Ed25519 签名私钥：${keyPath}`);
}
const privateKeyPem = fs.readFileSync(keyPath, 'utf-8');

let prevManifest = null;
if (fs.existsSync(manifestPath)) {
  try {
    prevManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    prevManifest = null;
  }
}

const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf-8'));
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
const nextSeq = (Number(prevManifest?.sequence) || 0) + 1;
const unsignedManifest = {
  manifestVersion: 2,
  sequence: nextSeq,
  version: bundle.version,
  updatedAt: bundle.updatedAt,
  changelog: bundle.changelog,
  minAppVersion: bundle.minAppVersion || '2.0.0',
  sourceCount: bundle.sources.length,
  sha256,
  bundlePath: 'resources/rules-bundle.json',
  rolloutAll,
  forceUpdate,
};
const signature = cryptoMod.signManifestObject(
  'rules_manifest',
  unsignedManifest,
  privateKeyPem,
  cryptoMod.ACTIVE_SIGNING_KEY_ID
);
const manifest = { ...unsignedManifest, signature };
const verifyRes = cryptoMod.verifySignedManifest(manifest, 'rules_manifest', nextSeq);
if (!verifyRes.valid) {
  throw new Error(`自检规则清单验签失败：${verifyRes.reason}`);
}

fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');

console.log(
  `已签名规则库清单：v${manifest.version} (seq=${nextSeq}, 共 ${manifest.sourceCount} 源, SHA-256: ${sha256.slice(0, 12)}...)`
);

if (!noPush) {
  execFileSync('git', ['add', 'resources/rules-bundle.json', 'updates/rules-manifest.json'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  execFileSync('git', ['commit', '-m', `rules: v${manifest.version} ${changelog}`], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  execFileSync('git', ['push', 'origin', 'main'], { cwd: ROOT, stdio: 'inherit' });
  for (const rel of ['updates/rules-manifest.json', 'resources/rules-bundle.json']) {
    try {
      await fetch(`https://purge.jsdelivr.net/gh/${REPO}@main/${rel}`, {
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      // ignore
    }
  }
  console.log('已签名推送至 GitHub 并刷新 CDN 缓存！');
}
