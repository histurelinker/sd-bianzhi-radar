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

function expandIpv6ToHextets(ip: string): number[] | null {
  const cleaned = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!cleaned) return null;
  let work = cleaned;
  // 处理末尾内嵌 IPv4 点分十进制（如 ::ffff:127.0.0.1）
  const lastColon = work.lastIndexOf(':');
  if (lastColon >= 0 && work.slice(lastColon + 1).includes('.')) {
    const v4 = work.slice(lastColon + 1);
    const octets = v4.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    work = `${work.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = work.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const fullParts = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (fullParts.length !== 8) return null;
  const hextets: number[] = [];
  for (const seg of fullParts) {
    if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
    hextets.push(parseInt(seg, 16));
  }
  return hextets;
}

function hextetsToIpv4(hi: number, lo: number): string {
  return `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * 判断 IPv6 地址是否属于环回/未指定/内网/链路本地/组播/内嵌私网 IPv4（兼容 WHATWG hex 规范化形式 ::ffff:7f00:1）
 */
export function isPrivateOrReservedIpv6(ip: string): boolean {
  const h = expandIpv6ToHextets(ip);
  if (!h) return true;
  const allZeroPrefix6 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
  // ::/128 (unspecified) & ::1/128 (loopback) & ::/96 (deprecated IPv4-compatible, e.g. ::127.0.0.1)
  if (allZeroPrefix6) {
    if (h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
    return isPrivateOrReservedIpv4(hextetsToIpv4(h[6], h[7]));
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6, e.g. ::ffff:7f00:1 / ::ffff:169.254.169.254)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isPrivateOrReservedIpv4(hextetsToIpv4(h[6], h[7]));
  }
  // 64:ff9b::/96 & 64:ff9b:1::/48 (NAT64 well-known / local-use)
  if (h[0] === 0x0064 && h[1] === 0xff9b) {
    if (h[2] === 0x0001) return true;
    if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      return isPrivateOrReservedIpv4(hextetsToIpv4(h[6], h[7]));
    }
  }
  // 2002::/16 (6to4 carrying embedded IPv4 in h[1..2])
  if (h[0] === 0x2002) {
    return isPrivateOrReservedIpv4(hextetsToIpv4(h[1], h[2]));
  }
  // fc00::/7 (Unique Local Address)
  if ((h[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-Local) & fec0::/10 (Site-Local)
  if ((h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (Multicast)
  if ((h[0] & 0xff00) === 0xff00) return true;
  // 100::/64 (Discard-Only)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
  return false;
}

/**
 * 判断主机名/IP 是否指向本机或内网（用于拦截爬虫/附件/SPA SSRF）
 */
export function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = (hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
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
  // 检查目标及已存在祖先目录不是 symlink/junction（用 lstatSync 防悬空软链绕过 existsSync）
  let cur = resolvedTarget;
  while (cur.length >= resolvedRoot.length) {
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`安全策略拒绝符号链接/目录联接：${cur}`);
      }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') throw e;
    }
    if (cur === resolvedRoot) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return resolvedTarget;
}
