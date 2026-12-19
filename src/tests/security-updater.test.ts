import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  assertPathInsideRoot,
  assertPublicHttpUrl,
  isPrivateOrLocalHostname,
  isSafeArchiveRelPath,
  parseSafeExternalUrl,
} from '../main/security/net-guard';
import {
  buildSigningPayloadBytes,
  canonicalizeForSignature,
  sha256Hex,
  signManifestObject,
  verifySignedManifest,
} from '../shared/update-crypto';
import {
  HotAppManager,
  HotAppPatchArchive,
  RUNTIME_COMPAT_VERSION,
} from '../main/updater/hot-app-manager';

test('B01/B02 Ed25519 清单验签：合法签名放行，篡改/错用途/重放/吊销公钥/非法文件名一律拦截', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const keyMap = { 'k-test-1': pubPem };

  // 1. 合法 app_manifest 验签通过（即使 JSON 键顺序重排）
  const baseApp: Record<string, unknown> = {
    manifestVersion: 2,
    version: '2.0.0',
    sequence: 100,
    installerFileName: 'QiluBianzhiRadar-2.0.0-Setup.exe',
    sha256: 'a'.repeat(64),
    hotPatch: {
      version: '2.0.0',
      runtimeCompat: 2,
      fileName: 'hot-patch-2.0.0.json.gz',
      sha256: 'b'.repeat(64),
    },
  };
  const sig = signManifestObject('app_manifest', baseApp, privPem, 'k-test-1');
  // 故意颠倒顶层键顺序验证 canonical JSON 稳定性
  const reordered = {
    sha256: baseApp.sha256,
    hotPatch: baseApp.hotPatch,
    version: baseApp.version,
    signature: sig,
    sequence: baseApp.sequence,
    manifestVersion: baseApp.manifestVersion,
    installerFileName: baseApp.installerFileName,
  };
  const okRes = verifySignedManifest(reordered, 'app_manifest', 50, keyMap);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.keyId, 'k-test-1');
  assert.equal(okRes.sequence, 100);
  assert.equal(
    canonicalizeForSignature(baseApp),
    canonicalizeForSignature(reordered)
  );
  assert.ok(buildSigningPayloadBytes('app_manifest', baseApp).toString('utf8').startsWith('QILU_RADAR_SIG_V2\napp_manifest\n'));

  // 2. 篡改任意 1 字节（如替换 installer sha256 最后一位）必须失败
  const tampered = { ...reordered, sha256: 'a'.repeat(63) + 'c' };
  const tamRes = verifySignedManifest(tampered, 'app_manifest', 50, keyMap);
  assert.equal(tamRes.valid, false);
  assert.ok((tamRes.reason || '').includes('签名'));

  // 3. 跨用途混用：用 app_manifest 的签名去充当 rules_manifest 必须失败
  const wrongPurpose = verifySignedManifest(reordered, 'rules_manifest', 50, keyMap);
  assert.equal(wrongPurpose.valid, false);

  // 4. 防回滚重放：sequence=100 < minAcceptedSequence=101 必须拒绝
  const replay = verifySignedManifest(reordered, 'app_manifest', 101, keyMap);
  assert.equal(replay.valid, false);
  assert.ok((replay.reason || '').includes('重放'));

  // 5. 未知或已吊销公钥 keyId 必须拒绝
  const revoked = verifySignedManifest(reordered, 'app_manifest', 50, {});
  assert.equal(revoked.valid, false);

  // 6. 路径穿越安装包文件名必须拒绝
  const badNameBase: Record<string, unknown> = {
    ...baseApp,
    installerFileName: '..\\evil.exe',
  };
  const badNameSigned = {
    ...badNameBase,
    signature: signManifestObject('app_manifest', badNameBase, privPem, 'k-test-1'),
  };
  assert.equal(verifySignedManifest(badNameSigned, 'app_manifest', 50, keyMap).valid, false);

  // 7. 合法 rules_manifest 验签通过
  const baseRules: Record<string, unknown> = {
    manifestVersion: 2,
    version: '2026.12.20.1',
    sequence: 12,
    sha256: sha256Hex('rules-content'),
  };
  const signedRules = {
    ...baseRules,
    signature: signManifestObject('rules_manifest', baseRules, privPem, 'k-test-1'),
  };
  assert.equal(verifySignedManifest(signedRules, 'rules_manifest', 12, keyMap).valid, true);
  assert.equal(verifySignedManifest(signedRules, 'rules_manifest', 13, keyMap).valid, false);
});

test('B03 归档安全路径与 SSRF/外链网守：拦截危险协议、内网段、Clash TUN 段与 Windows 保留名', () => {
  // 外链协议与内网段拦截
  assert.equal(parseSafeExternalUrl('file:///C:/Windows/win.ini'), null);
  assert.equal(parseSafeExternalUrl('javascript:alert(1)'), null);
  assert.equal(parseSafeExternalUrl('data:text/html,<script>1</script>'), null);
  assert.equal(parseSafeExternalUrl('http://127.0.0.1:8080/a'), null);
  assert.equal(parseSafeExternalUrl('http://localhost/admin'), null);
  assert.equal(parseSafeExternalUrl('http://192.168.1.1/'), null);
  assert.equal(parseSafeExternalUrl('http://10.0.0.5/'), null);
  assert.equal(parseSafeExternalUrl('http://169.254.169.254/latest/meta-data/'), null);
  assert.equal(parseSafeExternalUrl('http://198.18.0.1/clash-tun'), null);
  assert.equal(parseSafeExternalUrl('http://[::1]:3000/'), null);
  assert.ok(parseSafeExternalUrl('https://hrss.shandong.gov.cn/articles/1.html'));

  assert.equal(isPrivateOrLocalHostname('198.18.0.1'), true);
  assert.equal(isPrivateOrLocalHostname('172.16.0.10'), true);
  assert.equal(isPrivateOrLocalHostname('172.32.0.10'), false);
  assert.throws(() => assertPublicHttpUrl('http://hrss.shandong.gov.cn/', true));
  assert.ok(assertPublicHttpUrl('https://hrss.shandong.gov.cn/', true));

  // 归档路径安全检验
  assert.equal(isSafeArchiveRelPath('dist-electron/main/app-main.js'), true);
  assert.equal(isSafeArchiveRelPath('../outside.js'), false);
  assert.equal(isSafeArchiveRelPath('a/../../etc/passwd'), false);
  assert.equal(isSafeArchiveRelPath('dist/CON.js'), false);
  assert.equal(isSafeArchiveRelPath('dist/NUL'), false);
  assert.equal(isSafeArchiveRelPath('dist/COM1.txt'), false);
  assert.equal(isSafeArchiveRelPath('dist/LPT1.json'), false);
  assert.equal(isSafeArchiveRelPath('C:\\Windows\\cmd.exe'), false);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-guard-'));
  try {
    assert.ok(assertPathInsideRoot(root, path.join(root, 'sub', 'ok.js')).startsWith(root));
    assert.throws(() => assertPathInsideRoot(root, path.join(root, '..', 'escape.js')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('B04 6态热更状态机：staged->trial->healthy、崩溃回滚、防无限重启熔断进 safe_mode 与单调序号记忆', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-b04-'));
  const userData = path.join(tmpDir, 'userData');
  const shellDir = path.join(tmpDir, 'shell');
  const builtinRules = path.resolve(__dirname, '..', '..', 'resources', 'rules-bundle.json');
  fs.mkdirSync(shellDir, { recursive: true });

  const makePatch = (ver: string, compat = RUNTIME_COMPAT_VERSION, badPath = false) => {
    const files: HotAppPatchArchive['files'] = {
      'dist-electron/main/app-main.js': { encoding: 'utf8', content: `exports.ver="${ver}";` },
      'dist-electron/preload/index.js': { encoding: 'utf8', content: 'exports.ok=true;' },
      'dist-renderer/index.html': { encoding: 'utf8', content: '<!doctype html><html></html>' },
      'resources/rules-bundle.json': { encoding: 'utf8', content: '{"version":"2026.12.20.1","sources":[]}' },
    };
    if (badPath) {
      files['dist-electron/CON.js'] = { encoding: 'utf8', content: 'bad' };
    }
    const archive: HotAppPatchArchive = {
      format: 'radar-hot-patch-v1',
      version: ver,
      runtimeCompat: compat,
      builtAt: new Date().toISOString(),
      rulesVersion: '2026.12.20.1',
      files,
    };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(archive), 'utf-8'));
    return { buf: gz, sha: sha256Hex(gz) };
  };

  try {
    const mgr = new HotAppManager(userData, '2.0.0', RUNTIME_COMPAT_VERSION);

    // 1. Windows 保留名补丁包必须被拒绝解包
    const badName = makePatch('2.0.1', RUNTIME_COMPAT_VERSION, true);
    assert.throws(() => mgr.stagePatchArchive(badName.buf, badName.sha, '2.0.1'));

    // 2. 不兼容 runtimeCompat 必须被拒绝
    const wrongCompat = makePatch('2.0.1', RUNTIME_COMPAT_VERSION + 1);
    assert.throws(() => mgr.stagePatchArchive(wrongCompat.buf, wrongCompat.sha, '2.0.1'));

    // 3. 合法 v2.0.1：staged -> resolveBootTarget 进入 trial -> confirmBootHealthy 转 healthy
    const p201 = makePatch('2.0.1');
    mgr.stagePatchArchive(p201.buf, p201.sha, '2.0.1');
    assert.equal(mgr.readState().bootPhase, 'staged');
    const b201 = mgr.resolveBootTarget(shellDir, builtinRules);
    assert.equal(b201.version, '2.0.1');
    assert.equal(b201.isTrial, true);
    assert.equal(b201.bootPhase, 'trial');
    assert.ok(b201.bootId.length > 0);
    // 伪造 bootId 不能确认转正
    assert.equal(mgr.confirmBootHealthy('2.0.1', true, 'fake-boot-id'), false);
    assert.equal(mgr.confirmBootHealthy('2.0.1', true, b201.bootId), true);
    assert.equal(mgr.readState().bootPhase, 'healthy');
    assert.equal(mgr.readState().lastGoodVersion, '2.0.1');

    // 4. 单调防重放 sequence 持久化校验（只升不降）
    mgr.recordTrustedSequence('app', 15);
    mgr.recordTrustedSequence('app', 10);
    assert.equal(mgr.getTrustedAppSequence(), 15);
    mgr.recordTrustedSequence('rules', 22);
    assert.equal(mgr.getTrustedRulesSequence(), 22);

    // 5. v2.0.2 启动异常 -> 自动回滚到 lastGood v2.0.1 并拉黑 2.0.2
    const p202 = makePatch('2.0.2');
    mgr.stagePatchArchive(p202.buf, p202.sha, '2.0.2');
    const b202 = mgr.resolveBootTarget(shellDir, builtinRules);
    assert.equal(b202.version, '2.0.2');
    const fb = mgr.markFailedAndGetFallback('2.0.2', shellDir, builtinRules);
    assert.equal(fb.target.version, '2.0.1');
    assert.equal(mgr.isBadVersion('2.0.2'), true);

    // 6. 连续超出 3 次回滚熔断进入 safe_mode（绝不无限重启）
    mgr.markFailedAndGetFallback('2.0.1', shellDir, builtinRules);
    mgr.markFailedAndGetFallback('2.0.0', shellDir, builtinRules);
    const safeBoot = mgr.resolveBootTarget(shellDir, builtinRules);
    assert.equal(safeBoot.bootPhase, 'safe_mode');
    assert.equal(safeBoot.isHotLoaded, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
