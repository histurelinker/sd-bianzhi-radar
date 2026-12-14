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
const rolloutAll = !args.includes('--canary');
const forceUpdate = args.includes('--force');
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
const nsisFile = files.find((f) => f.endsWith('.exe') && f.includes(`Setup-${version}-`));
const portableFile = files.find((f) => f.endsWith('.exe') && f.includes(`Portable-${version}-`));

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
  rolloutAll,
  forceUpdate,
};

fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(appManifest, null, 2), 'utf-8');
console.log(
  `已更新 updates/app-manifest.json: v${version}, 安装包=${nsisFile} (${(stat.size / 1048576).toFixed(1)} MB), 全量推送=${rolloutAll}, 强提醒=${forceUpdate}`
);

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
      rolloutAll,
      forceUpdate,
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
  try {
    execSync(`gh release view ${tag}`, { cwd: ROOT, stdio: 'ignore' });
  } catch {
    execSync(
      `gh release create ${tag} --title "齐鲁编制雷达 ${tag}" --notes "${changelog.replace(/"/g, '\\"')}"`,
      { cwd: ROOT, stdio: 'inherit' }
    );
  }

  // 使用 HTTP/1.1 上传 Release 资产，避免大文件在 HTTP/2 代理下卡顿
  const relMeta = JSON.parse(
    execSync(`gh api repos/histurelinker/sd-bianzhi-radar/releases/tags/${tag}`, { cwd: ROOT, encoding: 'utf-8' })
  );
  const uploadBase = String(relMeta.upload_url).replace('{?name,label}', '');
  const token = execSync('gh auth token', { cwd: ROOT, encoding: 'utf-8' }).trim();
  const existingAssets = relMeta.assets || [];

  for (const filePath of uploadArgs) {
    const fileName = path.basename(filePath);
    const dup = existingAssets.find((a) => a.name === fileName);
    if (dup) {
      execSync(`gh api -X DELETE repos/histurelinker/sd-bianzhi-radar/releases/assets/${dup.id}`, {
        cwd: ROOT,
        stdio: 'ignore',
      });
    }
    console.log(`正在上传 ${fileName}...`);
    execSync(
      `curl.exe -fS --http1.1 -X POST -H "Authorization: Bearer ${token}" -H "Content-Type: application/octet-stream" --data-binary "@${filePath}" "${uploadBase}?name=${encodeURIComponent(fileName)}" -o NUL`,
      { cwd: ROOT, stdio: 'inherit' }
    );
  }
  console.log(`发布完成！所有亲属设备下次打开软件即可自动收到 v${version} 升级提示。`);
}
