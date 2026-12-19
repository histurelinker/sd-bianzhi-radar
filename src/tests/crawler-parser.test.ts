import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { getRegistrableDomain } from '../main/crawler/adapters';
import { classifyNoticeStage, inferCityAndCounty } from '../main/parser/classifier';
import { extractRegistrationDeadline } from '../main/parser/deadline';
import { extractExamSchedule } from '../main/parser/exam-schedule';
import { applyHolidayCalendarOverride, addChineseWorkdays, formatDateYmd } from '../main/parser/holidays';
import { parseExcelBuffer } from '../main/parser/attachments';
import { parseLocalDateTimeMs } from '../shared/constants';
import { RulesBundle } from '../shared/types';

test('域名解析与规则库 v2.0.0 校准核验：错配外省源已修复、国企限定山东、2027 节假日已内置', () => {
  assert.equal(getRegistrableDomain('www.sdu.edu.cn'), 'sdu.edu.cn');
  assert.equal(getRegistrableDomain('rsj.jinan.gov.cn'), 'jinan.gov.cn');
  assert.equal(getRegistrableDomain('sub.a.com.cn'), 'a.com.cn');
  assert.equal(getRegistrableDomain('www.sd.gov.cn'), 'sd.gov.cn');

  const bundlePath = path.resolve(__dirname, '..', '..', 'resources', 'rules-bundle.json');
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf-8')) as RulesBundle;
  assert.equal(bundle.sources.length, 290);
  assert.equal(bundle.minAppVersion, '2.0.0');

  const byId = new Map(bundle.sources.map((s) => [s.id, s]));
  assert.ok(byId.get('county-108')?.url.includes('zgpingyuan.gov.cn'), '平原县不能指向广东平远');
  assert.ok(byId.get('county-134')?.url.includes('cnyc.gov.cn'), '郓城县不能指向山西运城');
  assert.ok(byId.get('hosp-028')?.url.includes('ly120.cn'), '临沂市人民医院不能指向洛阳医院');
  assert.ok(byId.get('univ-021')?.url.includes('sdjzu.edu.cn/rsce/'), '山东建筑大学旧 404 已修复');
  assert.ok((byId.get('hosp-005')?.extraUrls || []).some((u) => u.includes('sdszyy.net')));
  assert.ok(byId.get('soe-001')?.linkPattern?.includes('山东'));
  assert.ok(byId.get('soe-002')?.linkPattern?.includes('山东'));
  assert.ok(byId.get('soe-003')?.linkPattern?.includes('山东'));

  const tlsAllowCount = bundle.sources.filter((s) => s.allowLegacyTls).length;
  assert.ok(tlsAllowCount >= 25 && tlsAllowCount <= 40, `白名单 allowLegacyTls 数量合理，当前=${tlsAllowCount}`);

  // 2027 法定节假日已随规则包下发且可生效
  assert.ok((bundle.holidays?.holidays || []).includes('2027-01-01'));
  applyHolidayCalendarOverride(bundle.holidays);
  // 2026-12-31 + 1 个工作日跳过 2027-01-01..03 元旦假期 -> 2027-01-04
  assert.equal(formatDateYmd(addChineseWorkdays('2026-12-31', 1)), '2027-01-04');
});

test('公告阶段分类器：全面剔除考后/采购/政务/取消调整噪音，保留正式招考与延期公告', () => {
  const noiseCases = [
    '2026年济南市历下区事业单位公开招聘笔试成绩查询公告',
    '关于公布2026年青岛市公开招聘面试人员名单及资格复审通知',
    '2026年烟台市某医院公开招聘拟聘用人员公示',
    '关于2026年潍坊市公开招聘体检考察递补人员公告',
    '2026年临沂市某局办公家具政府采购竞争性磋商公告',
    '某医院医疗设备招标中标结果公示',
    '市委书记调研我市人社就业工作动态报道',
    '关于举办2026年春季高校毕业生专场招聘会暨党建活动的通知',
  ];
  for (const t of noiseCases) {
    const st = classifyNoticeStage(t);
    assert.ok(st === 'post_exam_noise' || st === 'irrelevant', `应拦截噪声：${t}，实际=${st}`);
  }

  assert.equal(
    classifyNoticeStage('关于取消、核减2026年淄博市事业单位公开招聘部分岗位的公告'),
    'cancel_adjust'
  );
  assert.equal(
    classifyNoticeStage('关于延长2026年威海市卫生健康系统招聘报名时间的补充公告'),
    'supplement_extend'
  );
  assert.equal(
    classifyNoticeStage('2026年山东大学齐鲁医院控制总量工作人员公开招聘简章'),
    'recruitment'
  );
});

test('报名截止时间、24:00 跨日边界、考务日程提取与功能区地市防误判', () => {
  // 24:00 精确表达次日 00:00:00
  const ms24 = parseLocalDateTimeMs('2026-12-20 24:00');
  const msNext0 = parseLocalDateTimeMs('2026-12-21 00:00:00');
  assert.equal(ms24, msNext0);

  // 报名区间 + 长期有效共存
  const lines = [
    '一、报名时间：2026年12月15日9:00至2026年12月25日16:00，逾期不再受理。',
    '二、报名网址：https://bm.sdpta.cn/2026/apply ，咨询邮箱：zhaopin@sdu.edu.cn',
    '三、缴费时间：2026年12月16日9:00至2026年12月26日16:00',
    '四、准考证打印时间：2027年1月5日9:00至2027年1月9日9:00',
    '五、笔试时间：2027年1月9日上午9:00-11:30',
    '六、面试时间：2027年1月23日',
  ];
  const dl = extractRegistrationDeadline(lines, '2026-12-14', new Date('2026-12-16T10:00:00'));
  assert.equal(dl.regStartAt, '2026-12-15 09:00');
  assert.equal(dl.regEndAt, '2026-12-25 16:00');
  assert.equal(dl.status, 'open');

  const sched = extractExamSchedule(
    lines,
    '<p><a href="https://bm.sdpta.cn/2026/apply">报名入口</a></p>',
    'https://hrss.shandong.gov.cn/notice/1.html',
    '2026-12-14'
  );
  assert.equal(sched.applyUrl, 'https://bm.sdpta.cn/2026/apply');
  assert.equal(sched.applyEmail, 'zhaopin@sdu.edu.cn');
  assert.equal(sched.payEndAt, '2026-12-26 16:00');
  assert.equal(sched.admitCardStartAt, '2027-01-05 09:00');
  assert.equal(sched.writtenExamAt, '2027-01-09 09:00');
  assert.equal(sched.interviewAt, '2027-01-23');

  // 功能区精准映射 + 正文提及外地不误覆写源地市
  const zone1 = inferCityAndCounty('2026年烟台黄渤海新区公开招聘教师公告', '', '烟台');
  assert.equal(zone1.city, '烟台');
  assert.equal(zone1.county, '福山区');

  const zone2 = inferCityAndCounty('2026年临沂沂河新区事业单位人才引进公告', '', '临沂');
  assert.equal(zone2.city, '临沂');
  assert.equal(zone2.county, '河东区');

  const antiOverride = inferCityAndCounty(
    '2026年东营市某中学公开招聘简章',
    '笔试成绩参照济南市事业单位标准执行，考点设在东营市区。',
    '东营'
  );
  assert.equal(antiOverride.city, '东营');
});

test('Excel 岗位表高级解析：表头下方偏移(第6行)与非 A1 起点合并单元格重建', () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['附件1：2026年某市事业单位公开招聘岗位汇总表'],
    ['填表说明：1.本表为最终招聘计划；'],
    ['2.年龄计算截止日期为报名首日；'],
    ['3.专业代码参照教育部目录；'],
    [''],
    ['岗位代码', '招聘单位', '岗位名称', '人数', '学历要求', '专业要求', '其他条件'],
    ['A001', '市住建局', '工程管理岗', '2', '本科及以上', '土木工程、工程管理', '35周岁以下'],
    ['A002', '', '综合文秘岗', '1', '硕士及以上', '中国语言文学类', '中共党员'],
  ]);
  // 模拟纵向合并（第 7~8 行第 2 列“市住建局”）
  ws['!merges'] = [{ s: { r: 6, c: 1 }, e: { r: 7, c: 1 } }];
  XLSX.utils.book_append_sheet(wb, ws, '岗位表');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const parsed = parseExcelBuffer(buf, '附件1：招聘岗位表.xlsx');
  assert.equal(parsed.positions.length, 2);
  assert.equal(parsed.positions[0].positionCode, 'A001');
  assert.equal(parsed.positions[1].unit, '市住建局', '纵向合并单位列必须继承给第 2 行');
  assert.equal(parsed.positions[1].major, '中国语言文学类');
});
