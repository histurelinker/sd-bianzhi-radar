import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPO = 'histurelinker/sd-bianzhi-radar';

const args = process.argv.slice(2);
const noPush = args.includes('--no-push');
const skipBuild = args.includes('--skip-build');
const rolloutAll = !args.includes('--canary');
const forceUpdate = args.includes('--force');
const withPortable = args.includes('--with-portable');
let includeFullInstaller = args.includes('--full-installer');
const changelog =
  args.filter((a) => !a.startsWith('--')).join(' ').trim() || '功能升级与全山东采集规则优化';

const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
const version = pkg.version;

const manifestPath = path.join(ROOT, 'updates', 'app-manifest.json');
let prevManifest = null;
if (fs.existsSync(manifestPath)) {
  try {
    prevManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    prevManifest = null;
  }
}

// 1. 先编译业务代码（轻量模式只需 ~3 秒；完整安装包模式随后再打包 NSIS）
if (!skipBuild) {
  if (includeFullInstaller) {
    console.log(`正在编译并打包 齐鲁编制雷达 v${version} 瘦身版 Windows 安装包...`);
    execSync(withPortable ? 'npm.cmd run dist:win:all' : 'npm.cmd run dist:win', {
      cwd: ROOT,
      stdio: 'inherit',
    });
  } else {
    console.log(`正在极速编译 齐鲁编制雷达 v${version} 轻量热更代码包...`);
    execSync('npm.cmd run build', { cwd: ROOT, stdio: 'inherit' });
  }
}

// 2. 使用编译好的 hot-app-manager 打包约 0.3~0.5 MB 轻量代码热更包 (.json.gz)
const hotManagerJs = path.join(ROOT, 'dist-electron', 'main', 'updater', 'hot-app-manager.js');
const hotManagerMod = await import(pathToFileURL(hotManagerJs).href);
const runtimeCompat = hotManagerMod.RUNTIME_COMPAT_VERSION || 1;

// 若历史清单缺少兼容底座安装包信息或底座代号变更，自动补打完整安装包
if (
  !includeFullInstaller &&
  (!prevManifest?.installerFileName ||
    !prevManifest?.sha256 ||
    (prevManifest.runtimeCompat || 0) !== runtimeCompat)
) {
  console.log('检测到尚无当前底座的完整安装包记录或底座代号已变更，自动切换为完整安装包 + 轻量热更包双发布...');
  includeFullInstaller = true;
  if (!skipBuild) {
    execSync(withPortable ? 'npm.cmd run dist:win:all' : 'npm.cmd run dist:win', {
      cwd: ROOT,
      stdio: 'inherit',
    });
  }
}

const releaseDir = path.join(ROOT, 'release');
fs.mkdirSync(releaseDir, { recursive: true });

const patchResult = hotManagerMod.buildHotPatchBuffer(ROOT, version, runtimeCompat);
const patchFileName = `QiluBianzhiRadar-Patch-${version}.json.gz`;
const patchPath = path.join(releaseDir, patchFileName);
fs.writeFileSync(patchPath, patchResult.buffer);
console.log(
  `已生成轻量热更包: ${patchFileName} (${(patchResult.buffer.length / 1024).toFixed(1)} KB, 共 ${patchResult.fileCount} 个文件, sha256=${patchResult.sha256.slice(0, 12)})`
);

// 3. 整理完整安装包元数据（完整模式读取刚编的 Setup.exe；轻量模式沿用最近一版兼容底座安装包）
let installerFileName = prevManifest?.installerFileName || '';
let installerSha256 = prevManifest?.sha256 || '';
let installerSizeBytes = prevManifest?.sizeBytes || 0;
let installerTag = prevManifest?.releaseTag || `v${version}`;
let installerVersion = prevManifest?.installerVersion || prevManifest?.version || version;
let nsisPath = '';
let portablePath = '';

if (includeFullInstaller) {
  const files = fs.readdirSync(releaseDir);
  const nsisFile = files.find((f) => f.endsWith('.exe') && f.includes(`Setup-${version}-`));
  const portableFile = withPortable
    ? files.find((f) => f.endsWith('.exe') && f.includes(`Portable-${version}-`))
    : undefined;

  if (!nsisFile) {
    throw new Error(`未在 ${releaseDir} 找到 NSIS 安装包 (.exe)`);
  }

  nsisPath = path.join(releaseDir, nsisFile);
  if (portableFile) portablePath = path.join(releaseDir, portableFile);
  const stat = fs.statSync(nsisPath);
  installerFileName = nsisFile;
  installerSha256 = crypto.createHash('sha256').update(fs.readFileSync(nsisPath)).digest('hex');
  installerSizeBytes = stat.size;
  installerTag = `v${version}`;
  installerVersion = version;
  console.log(
    `已生成瘦身完整安装包: ${nsisFile} (${(stat.size / 1048576).toFixed(1)} MB, sha256=${installerSha256.slice(0, 12)})`
  );
}

const appManifest = {
  version,
  publishedAt: new Date().toISOString(),
  changelog,
  installerFileName,
  installerVersion,
  sha256: installerSha256,
  sizeBytes: installerSizeBytes,
  releaseTag: installerTag,
  runtimeCompat,
  hotPatch: {
    version,
    runtimeCompat,
    fileName: patchFileName,
    releaseTag: `v${version}`,
    sha256: patchResult.sha256,
    sizeBytes: patchResult.buffer.length,
    rulesVersion: patchResult.rulesVersion,
  },
  rolloutAll,
  forceUpdate,
};

fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(appManifest, null, 2), 'utf-8');
console.log(
  `已更新 updates/app-manifest.json: v${version}, 模式=${includeFullInstaller ? '完整安装包+轻量热更' : '极速轻量热更'}, 轻量包=${(patchResult.buffer.length / 1024).toFixed(1)} KB, 全量推送=${rolloutAll}, 强提醒=${forceUpdate}`
);

// 4. 同步生成规则库清单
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

async function purgeAndVerifyLegacyJsDelivr(expectedVersion) {
  const targets = [
    'updates/app-manifest.json',
    'updates/rules-manifest.json',
    'resources/rules-bundle.json',
  ];
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    for (const rel of targets) {
      const purgeUrl = `https://purge.jsdelivr.net/gh/${REPO}@main/${rel}`;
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

    await new Promise((r) => setTimeout(r, 1500));
    try {
      const checkRes = await fetch(
        `https://cdn.jsdelivr.net/gh/${REPO}@main/updates/app-manifest.json`,
        { signal: AbortSignal.timeout(8000) }
      );
      if (checkRes.ok) {
        const j = await checkRes.json();
        if (j?.version === expectedVersion) {
          console.log(`legacy CDN (cdn.jsdelivr.net) 缓存刷新校验通过: v${j.version}`);
          return;
        }
        console.log(
          `第 ${attempt}/3 次校验 cdn.jsdelivr.net 仍为 v${j?.version || '?'}，重试刷新中...`
        );
      }
    } catch {
      // ignore probe failure
    }
  }
  console.log(
    `提示：新版客户端已完全绕过 jsDelivr 实时拉取 v${expectedVersion}；jsDelivr 边缘节点稍后会自动同步。`
  );
}

if (!noPush) {
  const dirtySrc = execSync('git status --porcelain -- src electron-builder.yml', {
    cwd: ROOT,
    encoding: 'utf-8',
  }).trim();
  if (dirtySrc) {
    throw new Error(
      `检测到 src/ 或打包配置有未提交修改，请先 git commit 源码后再执行正式发版，避免发布包与 GitHub 源码不一致：\n${dirtySrc}`
    );
  }
  execSync(
    'git add updates/app-manifest.json updates/rules-manifest.json package.json resources/rules-bundle.json',
    {
      cwd: ROOT,
      stdio: 'inherit',
    }
  );
  try {
    execSync(`git commit -m "release: v${version} ${changelog.replace(/"/g, '')}"`, {
      cwd: ROOT,
      stdio: 'inherit',
    });
  } catch {
    console.log('无新 git 变更需要提交，继续上传 Release 资产...');
  }
  execSync('git push origin main', { cwd: ROOT, stdio: 'inherit' });

  const uploadArgs = [patchPath, manifestPath];
  if (includeFullInstaller && nsisPath) uploadArgs.push(nsisPath);
  if (includeFullInstaller && portablePath) uploadArgs.push(portablePath);

  const tag = `v${version}`;
  try {
    execSync(`gh release view ${tag}`, { cwd: ROOT, stdio: 'ignore' });
  } catch {
    const prereleaseFlag = rolloutAll ? '' : ' --prerelease';
    execSync(
      `gh release create ${tag}${prereleaseFlag} --title "齐鲁编制雷达 ${tag}" --notes "${changelog.replace(/"/g, '\\"')}"`,
      { cwd: ROOT, stdio: 'inherit' }
    );
  }

  for (const filePath of uploadArgs) {
    const fileName = path.basename(filePath);
    console.log(`正在上传 ${fileName}...`);
    execSync(`gh release upload ${tag} "${filePath}" --clobber`, {
      cwd: ROOT,
      stdio: 'inherit',
    });
  }

  await purgeAndVerifyLegacyJsDelivr(version);
  console.log(
    `发布完成！已安装 v1.2.0+ 的设备将在后台自动预下 ${(patchResult.buffer.length / 1024).toFixed(1)} KB 轻量包并提示 1 秒重启升至 v${version}。`
  );
}
