import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const hasFlag = (name) => args.includes(name);
const getArgVal = (prefix) => {
  const hit = args.find((a) => a.startsWith(`${prefix}=`));
  return hit ? hit.slice(prefix.length + 1) : '';
};

const MODE_ALL = hasFlag('--all');
const MODE_CORE = hasFlag('--core');
const PROBE_HTTP_ONLY = hasFlag('--probe-http');
const LAYER_FILTER = getArgVal('--layer')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const IDS_FILTER = getArgVal('--ids')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const MIN_OK_RATE = Number(getArgVal('--min-ok-rate') || '0');
const JSON_OUT = getArgVal('--json-out');
const CONCURRENCY = Math.max(2, Math.min(24, Number(getArgVal('--concurrency') || '10')));

const OUT_OF_PROVINCE_TITLE_RE =
  /(广东省|梅州市|平远县|山西省|运城市|河南省|洛阳市|郑州市|江苏省|南京市|浙江省|杭州市|河北省|石家庄|湖北省|武汉市|湖南省|长沙市|四川省|成都市|陕西省|西安市|安徽省|合肥市|福建省|福州市|江西省|南昌市|辽宁省|沈阳市|吉林省|长春市|黑龙江|哈尔滨|广西|贵州|云南|甘肃|宁夏|青海|新疆|西藏|海南)/;
const SHANDONG_ANCHOR_RE =
  /(山东|齐鲁|济南|青岛|淄博|枣庄|东营|烟台|潍坊|济宁|泰安|威海|日照|临沂|德州|聊城|滨州|菏泽|历下|历城|槐荫|天桥|市中|章丘|市南|市北|崂山|黄岛|城阳|即墨|胶州|平度|莱西|平原|郓城|寿光|曹县|兰山)/;

const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources/rules-bundle.json'), 'utf-8'));

function selectSources() {
  const enabled = bundle.sources.filter((s) => s.enabled);
  if (IDS_FILTER.length > 0) {
    const set = new Set(IDS_FILTER);
    return bundle.sources.filter((s) => set.has(s.id));
  }
  if (LAYER_FILTER.length > 0) {
    const set = new Set(LAYER_FILTER);
    return enabled.filter((s) => set.has(s.layer));
  }
  if (MODE_ALL) {
    return enabled;
  }
  if (MODE_CORE) {
    return enabled.filter(
      (s) =>
        s.layer === 'provincial' ||
        s.layer === 'city' ||
        s.priority <= 2 ||
        ['济南', '青岛'].includes(s.city)
    );
  }
  const sampleIds = new Set([
    'prov-gzw-soe',
    'prov-wsjkw-qlws',
    'prov-edu-gx',
    'prov-hrss-notice',
    'city-jn-hrss-sydw',
    'city-qd-hrss',
    'city-yt-hrss',
    'city-wf-hrss',
    'county-061',
    'county-108',
    'county-130',
    'county-134',
    'hosp-001',
    'hosp-028',
    'agg-offcn-sydw',
  ]);
  return bundle.sources.filter((s) => sampleIds.has(s.id));
}

function probeSingleUrl(urlStr, opts = {}) {
  const { timeoutMs = 10000, legacyTls = false, maxRedirects = 5 } = opts;
  return new Promise((resolve) => {
    const t0 = Date.now();
    const doReq = (curUrl, hop) => {
      let u;
      try {
        u = new URL(curUrl);
      } catch (e) {
        return resolve({ ok: false, status: 0, finalUrl: curUrl, title: '', error: 'Invalid URL', latencyMs: 0 });
      }
      const isHttps = u.protocol === 'https:';
      const mod = isHttps ? https : http;
      const reqOpts = {
        method: 'GET',
        timeout: timeoutMs,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Accept-Encoding': 'gzip, deflate, br',
        },
        ...(isHttps
          ? legacyTls
            ? {
                rejectUnauthorized: false,
                minVersion: 'TLSv1',
                ciphers: 'DEFAULT:@SECLEVEL=0',
                secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
              }
            : { rejectUnauthorized: true }
          : {}),
      };

      const req = mod.request(curUrl, reqOpts, (res) => {
        const status = res.statusCode || 0;
        const loc = res.headers.location;
        if (status >= 300 && status < 400 && loc && hop < maxRedirects) {
          res.resume();
          try {
            return doReq(new URL(loc, curUrl).toString(), hop + 1);
          } catch {
            return resolve({ ok: false, status, finalUrl: curUrl, title: '', error: 'Bad redirect', latencyMs: Date.now() - t0 });
          }
        }
        const chunks = [];
        let total = 0;
        res.on('data', (c) => {
          total += c.length;
          if (total <= 512 * 1024) chunks.push(c);
        });
        res.on('end', () => {
          let buf = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          try {
            if (enc.includes('gzip')) buf = zlib.gunzipSync(buf, { maxOutputLength: 4 * 1024 * 1024 });
            else if (enc.includes('deflate')) buf = zlib.inflateSync(buf, { maxOutputLength: 4 * 1024 * 1024 });
            else if (enc.includes('br')) buf = zlib.brotliDecompressSync(buf, { maxOutputLength: 4 * 1024 * 1024 });
          } catch {
            // keep raw
          }
          let html = buf.toString('utf-8');
          if (/charset\s*=\s*["']?(?:gb2312|gbk|gb18030)/i.test(html.slice(0, 1500))) {
            try {
              const iconv = require('iconv-lite');
              html = iconv.decode(buf, 'gb18030');
            } catch {
              // ignore
            }
          }
          const tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          const title = tm ? tm[1].replace(/\s+/g, ' ').trim().slice(0, 80) : '';
          resolve({
            ok: status >= 200 && status < 400,
            status,
            finalUrl: curUrl,
            title,
            bodyLen: html.length,
            error: status >= 400 ? `HTTP ${status}` : '',
            latencyMs: Date.now() - t0,
          });
        });
        res.on('error', (err) => {
          resolve({ ok: false, status, finalUrl: curUrl, title: '', error: err.message, latencyMs: Date.now() - t0 });
        });
      });
      req.on('timeout', () => {
        req.destroy(new Error('ETIMEDOUT'));
      });
      req.on('error', (err) => {
        resolve({ ok: false, status: 0, finalUrl: curUrl, title: '', error: err.code || err.message, latencyMs: Date.now() - t0 });
      });
      req.end();
    };
    doReq(urlStr, 0);
  });
}

async function runHttpProbe(selected) {
  console.log(`正在执行轻量 HTTP/TLS/跨省巡检：共 ${selected.length} 个源（并发=${CONCURRENCY}）...`);
  const results = [];
  let cursor = 0;

  const workers = Array.from({ length: Math.min(CONCURRENCY, selected.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= selected.length) break;
      const src = selected[idx];
      let res = await probeSingleUrl(src.url, { legacyTls: Boolean(src.allowLegacyTls) });
      let needsLegacyTls = false;
      let needsHttpFallback = false;

      if (!res.ok && !src.allowLegacyTls && src.url.startsWith('https://')) {
        const legacyTry = await probeSingleUrl(src.url, { legacyTls: true, timeoutMs: 8000 });
        if (legacyTry.ok) {
          res = legacyTry;
          needsLegacyTls = true;
        } else if (src.url.startsWith('https://')) {
          const httpUrl = src.url.replace(/^https:\/\//i, 'http://');
          const httpTry = await probeSingleUrl(httpUrl, { timeoutMs: 8000 });
          if (httpTry.ok) {
            res = httpTry;
            needsHttpFallback = true;
          }
        }
      } else if (!res.ok && src.allowHttpFallback && src.url.startsWith('https://')) {
        const httpUrl = src.url.replace(/^https:\/\//i, 'http://');
        const httpTry = await probeSingleUrl(httpUrl, { timeoutMs: 8000 });
        if (httpTry.ok) {
          res = httpTry;
          needsHttpFallback = true;
        }
      }

      const outOfProvinceSuspect =
        Boolean(res.title) &&
        OUT_OF_PROVINCE_TITLE_RE.test(res.title) &&
        !SHANDONG_ANCHOR_RE.test(res.title);

      results.push({
        id: src.id,
        name: src.name,
        layer: src.layer,
        city: src.city,
        url: src.url,
        ...res,
        needsLegacyTls,
        needsHttpFallback,
        outOfProvinceSuspect,
      });
    }
  });

  await Promise.all(workers);
  results.sort((a, b) => a.id.localeCompare(b.id));

  const okCount = results.filter((r) => r.ok).length;
  const legacyCount = results.filter((r) => r.needsLegacyTls).length;
  const httpFallbackCount = results.filter((r) => r.needsHttpFallback).length;
  const suspectList = results.filter((r) => r.outOfProvinceSuspect);
  const failedList = results.filter((r) => !r.ok);
  const okRate = selected.length > 0 ? okCount / selected.length : 1;

  console.log(
    `\n完成！可达 ${okCount}/${selected.length} (${(okRate * 100).toFixed(1)}%) | 需 legacyTls=${legacyCount} | 需 httpFallback=${httpFallbackCount} | 疑似外省=${suspectList.length} | 失败=${failedList.length}`
  );
  if (suspectList.length > 0) {
    console.log('\n[警告] 疑似外省错配源：');
    for (const r of suspectList) {
      console.log(`  - ${r.id} (${r.name}) -> ${r.finalUrl} | title="${r.title}"`);
    }
  }
  if (legacyCount > 0) {
    console.log('\n[白名单建议] 严格 TLS 失败但 legacyTls 可达的源：');
    for (const r of results.filter((x) => x.needsLegacyTls)) {
      console.log(`  - ${r.id} (${r.name}) | ${r.url} | title="${r.title}"`);
    }
  }
  if (httpFallbackCount > 0) {
    console.log('\n[白名单建议] HTTPS 失败但 HTTP 可达的源：');
    for (const r of results.filter((x) => x.needsHttpFallback)) {
      console.log(`  - ${r.id} (${r.name}) | ${r.url} | title="${r.title}"`);
    }
  }
  if (failedList.length > 0) {
    console.log(`\n[失败样本（前 25 条）]：`);
    for (const r of failedList.slice(0, 25)) {
      console.log(`  - ${r.id.padEnd(20)} | ${r.name.padEnd(18)} | ${String(r.error || r.status).slice(0, 40)} | ${r.url}`);
    }
  }

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify({ summary: { total: selected.length, okCount, okRate, suspectCount: suspectList.length }, results }, null, 2), 'utf-8');
    console.log(`\n已写入 JSON 报告：${JSON_OUT}`);
  }

  if (suspectList.length > 0) {
    console.error('存在疑似外省错配源，退出码 2');
    process.exit(2);
  }
  if (MIN_OK_RATE > 0 && okRate < MIN_OK_RATE) {
    console.error(`可达率 ${(okRate * 100).toFixed(1)}% 低于门槛 ${(MIN_OK_RATE * 100).toFixed(1)}%`);
    process.exit(1);
  }
}

async function runFullEngineVerify(selected) {
  const { RadarDatabase } = require(path.join(ROOT, 'dist-electron/main/storage/db.js'));
  const { CrawlEngine } = require(path.join(ROOT, 'dist-electron/main/crawler/engine.js'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-live-verify-'));
  const db = new RadarDatabase(
    path.join(tmpDir, 'live.db'),
    path.join(ROOT, 'node_modules/sql.js/dist/sql-wasm.wasm')
  );

  await db.init();
  const settings = db.getSettings();
  const engine = new CrawlEngine(
    db,
    () => selected,
    () => ({ ...settings, concurrency: CONCURRENCY, favoriteCities: ['济南', '青岛', '潍坊'] }),
    () => {},
    () => {}
  );

  console.log(`正在对 ${selected.length} 个真实山东站点执行全链路 CrawlEngine 抓取验收...`);
  const prog = await engine.run({ mode: 'full', skipBackgroundEnrich: true, ignoreBackoff: true });
  const all = db.queryAnnouncements({ tab: 'all' });
  const active = db.queryAnnouncements({ tab: 'active' });
  const health = db.getAllSourceHealth();
  const okRate = prog.totalSources > 0 ? prog.successSources / prog.totalSources : 1;

  console.log(
    `完成！可达源 ${prog.successSources}/${prog.totalSources} (${(okRate * 100).toFixed(1)}%)，入库总公告 ${all.length} 条，当前在报/待核实 ${active.length} 条`
  );
  console.log('\n--- 真实入库样本（前 15 条）---');
  for (const a of all.slice(0, 15)) {
    console.log(
      `[${a.status}] [${a.city}${a.county ? '·' + a.county : ''}] [${a.primaryCategory}] ${a.title.slice(0, 42)} | 截止=${a.regEndAt || '无'} | 源=${a.sourceName}`
    );
  }
  console.log('\n--- 站点健康度（前 30 条）---');
  for (const h of health.slice(0, 30)) {
    console.log(
      `${h.sourceId.padEnd(22)} | ${h.status.padEnd(5)} | HTTP ${String(h.httpStatus || '-').padEnd(3)} | ${String(h.latencyMs || '-').padStart(5)}ms | 列表=${String(h.foundCount).padStart(2)} | ${h.errorMessage || 'OK'}`
    );
  }

  if (JSON_OUT) {
    fs.writeFileSync(
      JSON_OUT,
      JSON.stringify({ progress: prog, totalAnnouncements: all.length, activeCount: active.length, health }, null, 2),
      'utf-8'
    );
    console.log(`\n已写入 JSON 报告：${JSON_OUT}`);
  }

  await db.flushAndCloseAsync();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  if (MIN_OK_RATE > 0 && okRate < MIN_OK_RATE) {
    console.error(`可达率 ${(okRate * 100).toFixed(1)}% 低于门槛 ${(MIN_OK_RATE * 100).toFixed(1)}%`);
    process.exit(1);
  }
}

const selected = selectSources();
if (PROBE_HTTP_ONLY) {
  await runHttpProbe(selected);
} else {
  await runFullEngineVerify(selected);
}
