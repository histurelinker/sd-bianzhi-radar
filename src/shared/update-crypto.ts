import crypto from 'node:crypto';

export type SignedManifestPurpose = 'app_manifest' | 'rules_manifest';

/**
 * 底座硬编码的 Ed25519 根公钥表（支持 keyId 轮换与吊销）
 * 仅随完整安装包更新，热补丁不可覆盖此信任根。
 */
export const TRUSTED_UPDATE_PUBLIC_KEYS: Record<string, string> = {
  'qilu-root-2026-v1': [
    '-----BEGIN PUBLIC KEY-----',
    'MCowBQYDK2VwAyEAja5M1twaU5exvUfM0zhtUWDnTonoy5I55VVvHB14fZ4=',
    '-----END PUBLIC KEY-----',
  ].join('\n'),
};

export const ACTIVE_SIGNING_KEY_ID = 'qilu-root-2026-v1';

export const STRICT_SEMVER_RE = /^\d+\.\d+\.\d+$/;
export const STRICT_RULES_VER_RE = /^\d{4}\.\d{2}\.\d{2}\.\d+$/;
export const STRICT_SHA256_RE = /^[a-f0-9]{64}$/i;
export const STRICT_INSTALLER_FILENAME_RE = /^[A-Za-z0-9._-]+\.exe$/;
export const STRICT_PATCH_FILENAME_RE = /^[A-Za-z0-9._-]+\.json\.gz$/;

export interface ManifestSignatureEnvelope {
  algorithm: 'ed25519';
  keyId: string;
  purpose: SignedManifestPurpose;
  signature: string; // base64
}

export interface SignedManifestVerificationResult {
  valid: boolean;
  reason?: string;
  keyId?: string;
  sequence?: number;
}

/**
 * 确定性规范化 JSON（递归按键字典序排序，过滤 undefined，排除 signature 自身）
 */
export function canonicalizeForSignature(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeForSignature(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => k !== 'signature' && obj[k] !== undefined)
    .sort();
  const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeForSignature(obj[k])}`);
  return `{${entries.join(',')}}`;
}

/**
 * 构造带域分隔符的待签名字节，杜绝跨用途签名混用（app_manifest vs rules_manifest）
 */
export function buildSigningPayloadBytes(
  purpose: SignedManifestPurpose,
  manifestObj: Record<string, unknown>
): Buffer {
  const canonical = canonicalizeForSignature(manifestObj);
  return Buffer.from(`QILU_RADAR_SIG_V2\n${purpose}\n${canonical}`, 'utf-8');
}

/**
 * 使用离线 Ed25519 私钥为清单生成签名信封（仅限维护者离线发版脚本调用）
 */
export function signManifestObject(
  purpose: SignedManifestPurpose,
  manifestObj: Record<string, unknown>,
  privateKeyPem: string,
  keyId = ACTIVE_SIGNING_KEY_ID
): ManifestSignatureEnvelope {
  const payload = buildSigningPayloadBytes(purpose, manifestObj);
  const sigBuf = crypto.sign(null, payload, privateKeyPem);
  return {
    algorithm: 'ed25519',
    keyId,
    purpose,
    signature: sigBuf.toString('base64'),
  };
}

/**
 * 强校验已签名清单（验证签名用途、算法、keyId、Ed25519 数学验签、单调 sequence 及核心安全字段）
 */
export function verifySignedManifest(
  manifest: unknown,
  expectedPurpose: SignedManifestPurpose,
  minAcceptedSequence = 0,
  publicKeyMap: Record<string, string> = TRUSTED_UPDATE_PUBLIC_KEYS
): SignedManifestVerificationResult {
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, reason: '清单非合法 JSON 对象' };
  }
  const obj = manifest as Record<string, unknown>;
  if (obj.manifestVersion !== 2) {
    return { valid: false, reason: `清单协议版本不受支持 (${String(obj.manifestVersion)})` };
  }
  const seq = Number(obj.sequence);
  if (!Number.isInteger(seq) || seq <= 0) {
    return { valid: false, reason: '清单缺少合法单调递增序号 sequence' };
  }
  if (seq < minAcceptedSequence) {
    return { valid: false, reason: `检测到过期清单重放（sequence=${seq} < ${minAcceptedSequence}）` };
  }

  const env = obj.signature as Partial<ManifestSignatureEnvelope> | undefined;
  if (!env || typeof env !== 'object') {
    return { valid: false, reason: '清单缺少数字签名' };
  }
  if (env.algorithm !== 'ed25519') {
    return { valid: false, reason: `不支持的签名算法：${String(env.algorithm)}` };
  }
  if (env.purpose !== expectedPurpose) {
    return { valid: false, reason: `签名用途不匹配（期望 ${expectedPurpose}，实得 ${String(env.purpose)}）` };
  }
  if (typeof env.keyId !== 'string' || !publicKeyMap[env.keyId]) {
    return { valid: false, reason: `未知或已吊销的签名公钥 keyId=${String(env.keyId)}` };
  }
  if (typeof env.signature !== 'string' || !env.signature.trim()) {
    return { valid: false, reason: '签名字节为空' };
  }

  // 字段级强校验
  if (expectedPurpose === 'app_manifest') {
    if (typeof obj.version !== 'string' || !STRICT_SEMVER_RE.test(obj.version)) {
      return { valid: false, reason: `应用版本号非法：${String(obj.version)}` };
    }
    if (typeof obj.installerFileName !== 'string' || !STRICT_INSTALLER_FILENAME_RE.test(obj.installerFileName)) {
      return { valid: false, reason: `安装包文件名非法：${String(obj.installerFileName)}` };
    }
    if (typeof obj.sha256 !== 'string' || !STRICT_SHA256_RE.test(obj.sha256)) {
      return { valid: false, reason: '安装包缺少有效 64 位 SHA-256' };
    }
    if (obj.hotPatch && typeof obj.hotPatch === 'object') {
      const hp = obj.hotPatch as Record<string, unknown>;
      if (typeof hp.version !== 'string' || !STRICT_SEMVER_RE.test(hp.version)) {
        return { valid: false, reason: `热补丁版本号非法：${String(hp.version)}` };
      }
      if (typeof hp.fileName !== 'string' || !STRICT_PATCH_FILENAME_RE.test(hp.fileName)) {
        return { valid: false, reason: `热补丁文件名非法：${String(hp.fileName)}` };
      }
      if (typeof hp.sha256 !== 'string' || !STRICT_SHA256_RE.test(hp.sha256)) {
        return { valid: false, reason: '热补丁缺少有效 64 位 SHA-256' };
      }
    }
  } else if (expectedPurpose === 'rules_manifest') {
    if (typeof obj.version !== 'string' || !STRICT_RULES_VER_RE.test(obj.version)) {
      return { valid: false, reason: `规则库版本号非法：${String(obj.version)}` };
    }
    if (typeof obj.sha256 !== 'string' || !STRICT_SHA256_RE.test(obj.sha256)) {
      return { valid: false, reason: '规则库缺少有效 64 位 SHA-256' };
    }
  }

  try {
    const payload = buildSigningPayloadBytes(expectedPurpose, obj);
    const sigBuf = Buffer.from(env.signature, 'base64');
    const ok = crypto.verify(null, payload, publicKeyMap[env.keyId], sigBuf);
    if (!ok) {
      return { valid: false, reason: 'Ed25519 数字签名校验失败（清单可能被篡改）' };
    }
    return { valid: true, keyId: env.keyId, sequence: seq };
  } catch (err) {
    return {
      valid: false,
      reason: `验签过程异常：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}
