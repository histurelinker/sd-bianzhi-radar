import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

// Windows 保留设备名（不区分大小写，带扩展名如 CON.txt 同样非法）
const WIN_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
// Windows 路径非法字符与控制字符
const WIN_ILLEGAL_CHARS_RE = /[<>:"|?*\x00-\x1f]/;

/**
 * 严格校验外部可打开的 URL（防止 file:// / cmd: / 控制字符注入）
 */
export function parseSafeExternalUrl(rawUrl: string): URL | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    if (isPrivateOrLocalHostname(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * 判断 IPv4 地址是否属于本机/内网/链路本地/Clash TUN 保留网段（防 SSRF）
 */
export function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark / Clash TUN
  if (a >= 224) return true; // Multicast / Reserved
  return false;
}

/**
 * 判断 IPv6 地址是否属于环回/内网/链路本地
 */
export function isPrivateOrReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
  if (/^fe[89ab]/i.test(lower)) return true; // Link-local fe80::/10
  // IPv4-mapped IPv6 (::ffff:127.0.0.1)
  const v4Mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Mapped) return isPrivateOrReservedIpv4(v4Mapped[1]);
  return false;
}

/**
 * 判断主机名/IP 是否指向本机或内网（用于拦截爬虫/附件/SPA SSRF）
 */
export function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = (hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.lan')
  ) {
    return true;
  }
  const ipVer = net.isIP(h);
  if (ipVer === 4) return isPrivateOrReservedIpv4(h);
  if (ipVer === 6) return isPrivateOrReservedIpv6(h);
  // 拦截纯十进制/八进制/十六进制数字 IP 伪装（如 http://2130706433/）
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(h)) return true;
  return false;
}

/**
 * 校验爬虫/附件/SPA 请求 URL 必须为公网 http(s) 地址
 */
export function assertPublicHttpUrl(rawUrl: string, requireHttps = false): URL {
  const parsed = parseSafeExternalUrl(rawUrl);
  if (!parsed) {
    throw new Error(`非法 URL：${String(rawUrl).slice(0, 120)}`);
  }
  if (requireHttps && parsed.protocol !== 'https:') {
    throw new Error(`安全策略拒绝非 HTTPS 地址：${parsed.protocol}//${parsed.host}`);
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error(`安全策略拦截非公网地址：${parsed.hostname}`);
  }
  return parsed;
}

/**
 * 严格校验热更包/压缩包内的相对 POSIX 路径（兼容 Windows 保留设备名、尾随点空格、目录深度与越界防护）
 */
export function isSafeArchiveRelPath(rel: string, maxDepth = 12): boolean {
  if (!rel || typeof rel !== 'string') return false;
  if (rel.length > 240) return false;
  if (rel.startsWith('/') || rel.startsWith('\\') || rel.includes('\\') || rel.includes('\0')) {
    return false;
  }
  if (/^[a-zA-Z]:/.test(rel)) return false;
  const parts = rel.split('/');
  if (parts.length === 0 || parts.length > maxDepth) return false;
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..') return false;
    if (seg.endsWith(' ') || seg.endsWith('.')) return false;
    if (WIN_ILLEGAL_CHARS_RE.test(seg)) return false;
    if (WIN_RESERVED_DEVICE_RE.test(seg)) return false;
  }
  return true;
}

/**
 * 校验目标路径严格位于指定根目录内部，且沿途无符号链接/目录联接
 */
export function assertPathInsideRoot(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rootPrefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(rootPrefix)) {
    throw new Error(`路径越界拦截：${targetPath}`);
  }
  // 检查目标及已存在祖先目录不是 symlink/junction
  let cur = resolvedTarget;
  while (cur.length >= resolvedRoot.length) {
    if (fs.existsSync(cur)) {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`安全策略拒绝符号链接/目录联接：${cur}`);
      }
    }
    if (cur === resolvedRoot) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return resolvedTarget;
}
