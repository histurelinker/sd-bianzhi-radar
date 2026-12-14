import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// 直接调用编译后的真实主进程采集引擎，验证全流程（抓取真实山东官网 -> 解析报名期限与7类标签 -> 存入SQLite）
const { RadarDatabase } = require(path.join(ROOT, 'dist-electron/main/storage/db.js'));
const { CrawlEngine } = require(path.join(ROOT, 'dist-electron/main/crawler/engine.js'));

const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources/rules-bundle.json'), 'utf-8'));

// 选取覆盖 省级 + 市级 + 区县 + 医院 + 聚合 的真实核心样本做端到端活体抓取验证
const sampleIds = new Set([
  'prov-gzw-soe',
  'prov-wsjkw-qlws',
  'prov-edu-gx',
  'prov-hrss-notice',
  'city-jn-hrss-sydw',
  'city-qd-hrss',
  'city-yt-hrss',
  'city-wf-hrss',
  'county-061', // 寿光市
  'county-130', // 曹县
  'hosp-001',   // 齐鲁医院
  'agg-offcn-sydw',
]);

const selected = bundle.sources.filter((s) => sampleIds.has(s.id));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-live-verify-'));
const db = new RadarDatabase(
  path.join(tmpDir, 'live.db'),
  path.join(ROOT, 'node_modules/sql.js/dist/sql-wasm.wasm')
);

await db.init();
const settings = db.getSettings();
// 允许直连并在沙箱测试环境下合理超时
const engine = new CrawlEngine(
  db,
  () => selected,
  () => ({ ...settings, concurrency: 6, favoriteCities: ['济南', '青岛', '潍坊'] }),
  () => {},
  () => {}
);

console.log(`正在对 ${selected.length} 个跨层级真实山东网站执行端到端活体抓取验收...`);
const prog = await engine.run({ mode: 'full' });
const all = db.queryAnnouncements({ tab: 'all' });
const active = db.queryAnnouncements({ tab: 'active' });
const health = db.getAllSourceHealth();

console.log(`完成！成功源 ${prog.successSources}/${prog.totalSources}，入库总公告 ${all.length} 条，当前在报/待核实 ${active.length} 条`);
console.log('\n--- 真实入库样本（前 10 条）---');
for (const a of all.slice(0, 10)) {
  console.log(
    `[${a.status}] [${a.city}${a.county ? '·' + a.county : ''}] [${a.primaryCategory}] ${a.title.slice(0, 42)} | 截止=${a.regEndAt || '无'} | 源=${a.sourceName}`
  );
}
console.log('\n--- 站点健康度 ---');
for (const h of health) {
  console.log(`${h.sourceId.padEnd(20)} | ${h.status.padEnd(5)} | HTTP ${String(h.httpStatus || '-').padEnd(3)} | ${String(h.latencyMs || '-').padStart(5)}ms | 列表命中=${h.foundCount} | ${h.errorMessage || 'OK'}`);
}

db.close();
fs.rmSync(tmpDir, { recursive: true, force: true });
