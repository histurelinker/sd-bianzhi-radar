import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const noPush = args.includes('--no-push');
const skipBuild = args.includes('--skip-build');
const changelog = args.filter((a) => !a.startsWith('--')).join(' ').trim() || '功能升级与全山东采集规则优化';

const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
const version = pkg.version;

if (!skipBuild) {
  console.log(`正在编译并打包 齐鲁编制雷达 v${version} Windows 安装包...`);
  execSync('npm.cmd run dist:win', { cwd: ROOT, stdio: 'inherit' });
}

const releaseDir = path.join(ROOT, 'release');
const files = fs.readdirSync(releaseDir);
const nsisFile = files.find((f) => f.endsWith('.exe') && f.includes('Setup-'));
const portableFile = files.find((f) => f.endsWith('.exe') && f.includes('Portable-'));

if (!nsisFile) {
  throw new Error(`未在 ${releaseDir} 找到 NSIS 安装包 (.exe)`);
}

const nsisPath = path.join(releaseDir, nsisFile);
const stat = fs.statSync(nsisPath);
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(nsisPath)).digest('hex');

const manifestPath = path.join(ROOT, 'updates', 'app-manifest.json');
const appManifest = {
  version,
  publishedAt: new Date().toISOString(),
  changelog,
  installerFileName: nsisFile,
  sha256,
  sizeBytes: stat.size,
  releaseTag: `v${version}`,
};

fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(appManifest, null, 2), 'utf-8');
console.log(`已更新 updates/app-manifest.json: v${version}, 安装包=${nsisFile} (${(stat.size / 1048576).toFixed(1)} MB)`);

// 同步生成规则库清单
const bundlePath = path.join(ROOT, 'resources', 'rules-bundle.json');
const bundleRaw = fs.readFileSync(bundlePath, 'utf-8');
const bundle = JSON.parse(bundleRaw);
const rulesSha = crypto.createHash('sha256').update(bundleRaw, 'utf-8').digest('hex');
fs.writeFileSync(
  path.join(ROOT, 'updates', 'rules-manifest.json'),
  JSON.stringify(
    {
      version: bundle.version,
      updatedAt: bundle.updatedAt,
      changelog: bundle.changelog,
      minAppVersion: bundle.minAppVersion || '1.0.0',
      sourceCount: bundle.sources.length,
      sha256: rulesSha,
      bundlePath: 'resources/rules-bundle.json',
    },
    null,
    2
  ),
  'utf-8'
);

if (!noPush) {
  execSync('git add updates/app-manifest.json updates/rules-manifest.json package.json resources/rules-bundle.json', {
    cwd: ROOT,
    stdio: 'inherit',
  });
  try {
    execSync(`git commit -m "release: v${version} ${changelog.replace(/"/g, '')}"`, { cwd: ROOT, stdio: 'inherit' });
  } catch {
    console.log('无新 git 变更需要提交，继续上传 Release 资产...');
  }
  execSync('git push origin main', { cwd: ROOT, stdio: 'inherit' });

  const uploadArgs = [nsisPath];
  if (portableFile) uploadArgs.push(path.join(releaseDir, portableFile));

  const tag = `v${version}`;
  const filesQuoted = uploadArgs.map((f) => `"${f}"`).join(' ');
  try {
    execSync(`gh release view ${tag}`, { cwd: ROOT, stdio: 'ignore' });
    execSync(`gh release upload ${tag} ${filesQuoted} --clobber`, { cwd: ROOT, stdio: 'inherit' });
  } catch {
    execSync(
      `gh release create ${tag} ${filesQuoted} --title "齐鲁编制雷达 ${tag}" --notes "${changelog.replace(/"/g, '\\"')}"`,
      { cwd: ROOT, stdio: 'inherit' }
    );
  }
  console.log(`发布完成！所有亲属设备下次打开软件即可自动收到 v${version} 升级提示。`);
}
