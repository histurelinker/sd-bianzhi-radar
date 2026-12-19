import assert from 'node:assert/strict';
import test from 'node:test';
import moeMajors from '../shared/data/moe-majors.json';
import { expandUserMajors, matchMajorRequirement } from '../shared/major-taxonomy';

test('MOE 官方学科目录完整性：13 学科门类、本科类目、硕博一/二级代码与高职核心专业', () => {
  assert.ok(moeMajors.version.includes('moe-2026'));
  assert.ok(moeMajors.meta.undergradDisciplines >= 12);
  assert.ok(moeMajors.meta.undergradClasses >= 85);
  assert.ok(moeMajors.meta.postgradFirstLevel >= 50);
  assert.ok(moeMajors.entries.length >= 25);
  const totalConcrete = moeMajors.entries.reduce((sum, e) => sum + e.majors.length, 0);
  assert.ok(totalConcrete >= 150, `应覆盖丰富的教育部标准具体专业，实得 ${totalConcrete}`);
});

test('P0-1/P0-4 同门兄弟专业零串台：口腔医学不误中临床医学、电子信息不误中软件工程、护理学独立隔离', () => {
  const stomatology = expandUserMajors(['口腔医学']);
  // 口腔医学可以匹配口腔医学类或医学门类，但绝不可匹配临床医学或临床医学类！
  assert.equal(matchMajorRequirement('临床医学', stomatology).status, 'mismatch');
  assert.equal(matchMajorRequirement('临床医学类', stomatology).status, 'mismatch');
  assert.equal(matchMajorRequirement('口腔医学类', stomatology).status, 'match');
  assert.equal(matchMajorRequirement('口腔医学、口腔基础医学', stomatology).status, 'match');

  const nursing = expandUserMajors(['护理学']);
  assert.equal(matchMajorRequirement('临床医学、基础医学', nursing).status, 'mismatch');
  assert.equal(matchMajorRequirement('护理学类', nursing).status, 'match');

  const ee = expandUserMajors(['电子信息工程']);
  assert.equal(matchMajorRequirement('软件工程、网络空间安全', ee).status, 'mismatch');
  assert.equal(matchMajorRequirement('电子信息类', ee).status, 'match');

  const cs = expandUserMajors(['计算机科学与技术']);
  assert.equal(matchMajorRequirement('计算机类', cs).status, 'match');
  assert.equal(matchMajorRequirement('软件工程', cs).status, 'mismatch');
});

test('P0-6 复合专业名连接词保护、平衡括号排除/仅限与专业代码 4/6 位精准匹配', () => {
  // 复合带“与/及/和”专业不被错误拆碎
  const infoCalc = expandUserMajors(['信息与计算科学']);
  assert.equal(matchMajorRequirement('信息与计算科学', infoCalc).status, 'match');
  assert.equal(matchMajorRequirement('数学类', infoCalc).status, 'match');

  const bigData = expandUserMajors(['大数据管理与应用']);
  assert.equal(matchMajorRequirement('大数据管理与应用', bigData).status, 'match');
  assert.equal(matchMajorRequirement('管理科学与工程类', bigData).status, 'match');

  // 平衡括号排除（不含/除外）
  const dmt = expandUserMajors(['数字媒体技术']);
  assert.equal(matchMajorRequirement('计算机类（不含数字媒体技术）', dmt).status, 'mismatch');
  const cs = expandUserMajors(['计算机科学与技术']);
  assert.equal(matchMajorRequirement('计算机类（不含数字媒体技术）', cs).status, 'match');

  // 仅限子方向括号
  const lawNon = expandUserMajors(['法律（非法学）']);
  assert.equal(matchMajorRequirement('法律（非法学）', lawNon).status, 'match');
  const lawLegal = expandUserMajors(['法律（法学）']);
  assert.equal(matchMajorRequirement('法律（非法学）', lawLegal).status, 'mismatch');

  // 学科教学细分方向隔离
  const teachCn = expandUserMajors(['学科教学（语文）']);
  assert.equal(matchMajorRequirement('学科教学（语文）', teachCn).status, 'match');
  assert.equal(matchMajorRequirement('学科教学（数学）', teachCn).status, 'mismatch');

  // 4/6 位 MOE 代码匹配
  assert.equal(matchMajorRequirement('080901计算机科学与技术', cs).status, 'match');
  assert.equal(matchMajorRequirement('0809计算机类', cs).status, 'match');
  const aiMaster = expandUserMajors(['电子信息']);
  assert.equal(matchMajorRequirement('0854电子信息', aiMaster).status, 'match');
});

test('UNLIMITED_MAJOR_RE 收紧防误放：绝不把“性别不限/户籍不限，专业：法学”误当成专业不限', () => {
  const cs = expandUserMajors(['计算机科学与技术']);
  assert.equal(matchMajorRequirement('不限专业', cs).status, 'match');
  assert.equal(matchMajorRequirement('专业不限', cs).status, 'match');
  assert.equal(matchMajorRequirement('不限', cs).status, 'match');

  // “性别不限”或“户籍不限”后面跟着“法学”绝不可判为专业不限
  const res = matchMajorRequirement('法学（性别不限）', cs);
  assert.equal(res.status, 'mismatch');
});
