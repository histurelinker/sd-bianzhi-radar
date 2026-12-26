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
const skipBuild = args.includes('--skip-build');
const skipTests = args.includes('--skip-tests');
const rolloutAll = !args.includes('--canary');
const forceUpdate = args.includes('--force');
const withPortable = args.includes('--with-portable');
let includeFullInstaller = args.includes('--full-installer');
const explicitChangelogArg = args.find((a) => a.startsWith('--changelog='));
const changelog =
  (explicitChangelogArg
    ? explicitChangelogArg.slice('--changelog='.length)
    : args.filter((a) => !a.startsWith('--')).join(' ')
  ).trim() || '功能升级与全山东采集规则优化';

function resolveNpmCliJs() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function resolveRealNodeExe(npmCli) {
  if (!process.versions.electron) return process.execPath;
  const candidates = [
    npmCli ? path.resolve(path.dirname(npmCli), '..', '..', '..', 'node.exe') : '',
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function runNpm(npmArgs) {
  const npmCli = resolveNpmCliJs();
  // 子命令运行 npm test / electron-builder 时清除 ELECTRON_RUN_AS_NODE，避免污染子进程
  // R1-A2：若当前由 Electron 以 ELECTRON_RUN_AS_NODE=1 启动，严禁去掉该变量后再拉 process.execPath（否则会拉起 GUI 抢锁并以 0 退出绕过单测！）
  const cleanEnv = { ...process.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  const nodeExe = resolveRealNodeExe(npmCli);
  if (npmCli && nodeExe) {
    execFileSync(nodeExe, [npmCli, ...npmArgs], { cwd: ROOT, stdio: 'inherit', env: cleanEnv });
    return;
  }
  // 兜底：直接调用系统 npm.cmd / npm
  const bin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(bin, npmArgs, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', env: cleanEnv });
}

function runGit(gitArgs, capture = false) {
  return execFileSync('git', gitArgs, {
    cwd: ROOT,
    stdio: capture ? 'pipe' : 'inherit',
    encoding: 'utf-8',
  });
}

function runGh(ghArgs, quiet = false) {
  return execFileSync('gh', ghArgs, {
    cwd: ROOT,
    stdio: quiet ? 'ignore' : 'inherit',
    encoding: 'utf-8',
  });
}

function loadPrivateKeyPem() {
  const keyPath =
    process.env.QILU_SIGNING_KEY_PATH?.trim() ||
    path.join(os.homedir(), '.qilu-radar-release', 'ed25519-private.pem');
  if (!fs.existsSync(keyPath)) {
    throw new Error(`未找到离线 Ed25519 签名私钥：${keyPath}`);
  }
  return fs.readFileSync(keyPath, 'utf-8');
}

const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
const version = pkg.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`package.json 版本号必须为严格三段 semver：${version}`);
}

const manifestPath = path.join(ROOT, 'updates', 'app-manifest.json');
const rulesManifestPath = path.join(ROOT, 'updates', 'rules-manifest.json');
let prevManifest = null;
let prevRulesManifest = null;
if (fs.existsSync(manifestPath)) {
  try {
    prevManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    prevManifest = null;
  }
}
if (fs.existsSync(rulesManifestPath)) {
  try {
    prevRulesManifest = JSON.parse(fs.readFileSync(rulesManifestPath, 'utf-8'));
  } catch {
    prevRulesManifest = null;
  }
}

if (!noPush) {
  const curBranch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], true).trim();
  if (curBranch !== 'main') {
    throw new Error(`正式发版必须在 main 分支执行（当前分支：${curBranch}）；如需本地预演请加 --no-push`);
  }
  // 在构建与改写清单前即拦截脏工作树（涵盖 workers / scripts / tsconfig），避免发版半途报错留脏文件
  const preDirty = runGit(
    [
      'status',
      '--porcelain',
      '--',
      'src',
      'scripts',
      'build',
      'resources/workers',
      'resources/scripts',
      'electron-builder.yml',
      'vite.config.ts',
      'tsconfig.json',
      'tsconfig.electron.json',
    ],
    true
  ).trim();
  if (preDirty) {
    throw new Error(
      `检测到源码或构建配置有未提交修改，请先 git commit 再正式发版，防止产物与源码不一致：\n${preDirty}`
    );
  }
}

// 0. 强制单测门禁（防未过测代码推出去）
if (!skipTests) {
  console.log('正在执行发版前单元测试门禁...');
  runNpm(['test']);
}

// 1. 先编译业务代码（轻量模式 ~3 秒；完整安装包模式打 NSIS）
if (!skipBuild) {
  if (includeFullInstaller) {
    console.log(`正在编译并打包 齐鲁编制雷达 v${version} Windows 完整安装包...`);
    runNpm(['run', withPortable ? 'dist:win:all' : 'dist:win']);
  } else {
    console.log(`正在编译 齐鲁编制雷达 v${version} 轻量热更代码包...`);
    runNpm(['run', 'build']);
  }
}

// 2. 加载编译后的热更模块与 Ed25519 签名模块
const hotManagerJs = path.join(ROOT, 'dist-electron', 'main', 'updater', 'hot-app-manager.js');
const cryptoJs = path.join(ROOT, 'dist-electron', 'shared', 'update-crypto.js');
const hotManagerMod = await import(pathToFileURL(hotManagerJs).href);
const cryptoMod = await import(pathToFileURL(cryptoJs).href);
const runtimeCompat = hotManagerMod.RUNTIME_COMPAT_VERSION || 2;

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
    runNpm(['run', withPortable ? 'dist:win:all' : 'dist:win']);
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

// 3. 整理完整安装包元数据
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
    `已生成完整安装包: ${nsisFile} (${(stat.size / 1048576).toFixed(1)} MB, sha256=${installerSha256.slice(0, 12)})`
  );
}

const privateKeyPem = loadPrivateKeyPem();
const nextAppSeq = (Number(prevManifest?.sequence) || 0) + 1;
const unsignedAppManifest = {
  manifestVersion: 2,
  sequence: nextAppSeq,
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
const appSignature = cryptoMod.signManifestObject(
  'app_manifest',
  unsignedAppManifest,
  privateKeyPem,
  cryptoMod.ACTIVE_SIGNING_KEY_ID
);
const appManifest = { ...unsignedAppManifest, signature: appSignature };
const appVerify = cryptoMod.verifySignedManifest(appManifest, 'app_manifest', nextAppSeq);
if (!appVerify.valid) {
  throw new Error(`自检 app-manifest 验签失败：${appVerify.reason}`);
}

fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(appManifest, null, 2), 'utf-8');
console.log(
  `已生成并签名 updates/app-manifest.json: v${version} (seq=${nextAppSeq}, keyId=${appSignature.keyId})`
);

// 4. 当规则库内容变更、尚无规则清单，或需要将灰度规则晋升为全量/必升时，重新签名 updates/rules-manifest.json
const bundlePath = path.join(ROOT, 'resources', 'rules-bundle.json');
const bundleRaw = fs.readFileSync(bundlePath, 'utf-8');
const bundle = JSON.parse(bundleRaw);
const rulesSha = crypto.createHash('sha256').update(bundleRaw, 'utf-8').digest('hex');
const needsRulesPromote = Boolean(rolloutAll && prevRulesManifest?.rolloutAll === false);
const needsForceSync = Boolean(forceUpdate && !prevRulesManifest?.forceUpdate);
if (
  !prevRulesManifest ||
  prevRulesManifest.sha256 !== rulesSha ||
  prevRulesManifest.version !== bundle.version ||
  needsRulesPromote ||
  needsForceSync
) {
  const nextRulesSeq = (Number(prevRulesManifest?.sequence) || 0) + 1;
  const unsignedRulesManifest = {
    manifestVersion: 2,
    sequence: nextRulesSeq,
    version: bundle.version,
    updatedAt: bundle.updatedAt,
    changelog: bundle.changelog,
    minAppVersion: bundle.minAppVersion || '2.0.0',
    sourceCount: bundle.sources.length,
    sha256: rulesSha,
    bundlePath: 'resources/rules-bundle.json',
    rolloutAll,
    forceUpdate,
  };
  const rulesSignature = cryptoMod.signManifestObject(
    'rules_manifest',
    unsignedRulesManifest,
    privateKeyPem,
    cryptoMod.ACTIVE_SIGNING_KEY_ID
  );
  const rulesManifest = { ...unsignedRulesManifest, signature: rulesSignature };
  const rulesVerify = cryptoMod.verifySignedManifest(rulesManifest, 'rules_manifest', nextRulesSeq);
  if (!rulesVerify.valid) {
    throw new Error(`自检 rules-manifest 验签失败：${rulesVerify.reason}`);
  }
  fs.writeFileSync(rulesManifestPath, JSON.stringify(rulesManifest, null, 2), 'utf-8');
} else {
  console.log(`规则库内容未变更 (v${bundle.version})，保留现有 updates/rules-manifest.json 与推送范围不变`);
}

// 5. 清理历史过旧 release 产物（始终保留当前有效清单引用的底座安装包 + 最近 2 个版本）
function pruneOldReleaseArtifacts() {
  const keepNames = new Set([installerFileName, `${installerFileName}.blockmap`, patchFileName]);
  const allFiles = fs
    .readdirSync(releaseDir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(exe|blockmap|gz)$/i.test(e.name))
    .map((e) => ({ name: e.name, mtime: fs.statSync(path.join(releaseDir, e.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  // 额外保留最近 2 个 Setup 与 3 个 Patch
  let keptSetups = 0;
  let keptPatches = 0;
  for (const f of allFiles) {
    if (f.name.includes('-Setup-') && f.name.endsWith('.exe') && keptSetups < 2) {
      keepNames.add(f.name);
      keepNames.add(`${f.name}.blockmap`);
      keptSetups += 1;
    } else if (f.name.includes('-Patch-') && f.name.endsWith('.json.gz') && keptPatches < 3) {
      keepNames.add(f.name);
      keptPatches += 1;
    }
  }
  for (const f of allFiles) {
    if (!keepNames.has(f.name)) {
      try {
        fs.unlinkSync(path.join(releaseDir, f.name));
      } catch {
        // ignore
      }
    }
  }
}
pruneOldReleaseArtifacts();

async function purgeLegacyJsDelivr() {
  const targets = [
    'updates/app-manifest.json',
    'updates/rules-manifest.json',
    'resources/rules-bundle.json',
  ];
  for (const rel of targets) {
    try {
      await fetch(`https://purge.jsdelivr.net/gh/${REPO}@main/${rel}`, {
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      // ignore
    }
  }
}

if (!noPush) {
  const dirtyFiles = runGit(
    ['status', '--porcelain', '--', 'src', 'scripts', 'build', 'electron-builder.yml', 'vite.config.ts'],
    true
  ).trim();
  if (dirtyFiles) {
    throw new Error(
      `检测到源码或构建配置有未提交修改，请先 git commit 再正式发版，防止产物与源码不一致：\n${dirtyFiles}`
    );
  }

  // M05 铁律：必须先上传全部二进制资产（patch + NSIS + portable），最后再上传 app-manifest.json（杜绝清单领先于资产导致 404）
  const tag = `v${version}`;
  const uploadFiles = [patchPath];
  if (includeFullInstaller && nsisPath) uploadFiles.push(nsisPath);
  if (includeFullInstaller && portablePath) uploadFiles.push(portablePath);
  uploadFiles.push(manifestPath);

  let releaseExists = true;
  try {
    runGh(['release', 'view', tag], true);
  } catch {
    releaseExists = false;
  }
  if (!releaseExists) {
    const createArgs = [
      'release',
      'create',
      tag,
      ...(rolloutAll ? [] : ['--prerelease']),
      '--title',
      `齐鲁编制雷达 ${tag}`,
      '--notes',
      changelog,
    ];
    runGh(createArgs);
  }

  for (const filePath of uploadFiles) {
    console.log(`正在上传 Release 资产: ${path.basename(filePath)}...`);
    runGh(['release', 'upload', tag, filePath, '--clobber']);
  }

  // 校验资产已在 GitHub Releases 可见
  runGh(['release', 'view', tag], true);

  // 再提交并推送签名清单至 main
  runGit([
    'add',
    'updates/app-manifest.json',
    'updates/rules-manifest.json',
    'package.json',
    'resources/rules-bundle.json',
  ]);
  let hasStagedDiff = false;
  try {
    execFileSync('git', ['diff', '--cached', '--quiet'], { cwd: ROOT });
    hasStagedDiff = false;
  } catch {
    hasStagedDiff = true;
  }
  if (hasStagedDiff) {
    runGit(['commit', '-m', `release: v${version} ${changelog}`]);
  }
  runGit(['push', 'origin', 'main']);

  await purgeLegacyJsDelivr();
  console.log(
    `发布完成！已先验证 Release 资产再推送 Ed25519 签名清单 (v${version}, seq=${nextAppSeq})。`
  );
}
