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
const rulesMgrJs = path.join(ROOT, 'dist-electron', 'main', 'rules-manager.js');
if (!fs.existsSync(cryptoJs) || !fs.existsSync(rulesMgrJs)) {
  throw new Error('请先执行 npm run build:electron 编译签名与校验模块后再发布规则库');
}
const cryptoMod = await import(pathToFileURL(cryptoJs).href);
const rulesMgrMod = await import(pathToFileURL(rulesMgrJs).href);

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
if (!rulesMgrMod.validateRulesBundle(bundle)) {
  throw new Error('resources/rules-bundle.json 结构、URL 或正则校验失败，已拒绝签名发布');
}
const now = new Date();
const prefix = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
let nextVersion = `${prefix}.1`;
const prevVer = String(bundle.version || '');
if (prevVer.startsWith(prefix + '.')) {
  const seq = Number(prevVer.split('.')[3] || 0) + 1;
  nextVersion = `${prefix}.${seq}`;
}
if (prevVer && rulesMgrMod.compareDotVersions(nextVersion, prevVer) <= 0) {
  const core = prevVer.replace(/^v/i, '').split('-')[0].split('.').map((x) => Number(x) || 0);
  while (core.length < 4) core.push(0);
  core[core.length - 1] += 1;
  nextVersion = core.join('.');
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
  const curBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf-8',
  }).trim();
  if (curBranch !== 'main') {
    throw new Error(`发布规则更新必须在 main 分支执行（当前分支：${curBranch}），请切回 main 或传 --no-push`);
  }
  execFileSync('git', ['add', '--', 'resources/rules-bundle.json', 'updates/rules-manifest.json'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  execFileSync(
    'git',
    ['commit', '--only', '-m', `rules: v${manifest.version} ${changelog}`, '--', 'resources/rules-bundle.json', 'updates/rules-manifest.json'],
    {
      cwd: ROOT,
      stdio: 'inherit',
    }
  );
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
