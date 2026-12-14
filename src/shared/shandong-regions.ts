export interface CityRegion {
  city: string;
  code: string;
  counties: string[];
}

// 山东省官方行政区划：16 个地级市、136 个县级行政区（58 市辖区 + 26 县级市 + 52 县）
export const SHANDONG_REGIONS: CityRegion[] = [
  {
    city: '济南',
    code: '3701',
    counties: [
      '历下区', '市中区', '槐荫区', '天桥区', '历城区',
      '长清区', '章丘区', '济阳区', '莱芜区', '钢城区',
      '平阴县', '商河县',
    ],
  },
  {
    city: '青岛',
    code: '3702',
    counties: [
      '市南区', '市北区', '黄岛区', '崂山区', '李沧区',
      '城阳区', '即墨区', '胶州市', '平度市', '莱西市',
    ],
  },
  {
    city: '淄博',
    code: '3703',
    counties: [
      '淄川区', '张店区', '博山区', '临淄区', '周村区',
      '桓台县', '高青县', '沂源县',
    ],
  },
  {
    city: '枣庄',
    code: '3704',
    counties: [
      '市中区', '薛城区', '峄城区', '台儿庄区', '山亭区', '滕州市',
    ],
  },
  {
    city: '东营',
    code: '3705',
    counties: ['东营区', '河口区', '垦利区', '利津县', '广饶县'],
  },
  {
    city: '烟台',
    code: '3706',
    counties: [
      '芝罘区', '福山区', '牟平区', '莱山区', '蓬莱区',
      '龙口市', '莱阳市', '莱州市', '招远市', '栖霞市', '海阳市',
    ],
  },
  {
    city: '潍坊',
    code: '3707',
    counties: [
      '潍城区', '寒亭区', '坊子区', '奎文区', '临朐县', '昌乐县',
      '青州市', '诸城市', '寿光市', '安丘市', '高密市', '昌邑市',
    ],
  },
  {
    city: '济宁',
    code: '3708',
    counties: [
      '任城区', '兖州区', '微山县', '鱼台县', '金乡县', '嘉祥县',
      '汶上县', '泗水县', '梁山县', '曲阜市', '邹城市',
    ],
  },
  {
    city: '泰安',
    code: '3709',
    counties: ['泰山区', '岱岳区', '宁阳县', '东平县', '新泰市', '肥城市'],
  },
  {
    city: '威海',
    code: '3710',
    counties: ['环翠区', '文登区', '荣成市', '乳山市'],
  },
  {
    city: '日照',
    code: '3711',
    counties: ['东港区', '岚山区', '五莲县', '莒县'],
  },
  {
    city: '临沂',
    code: '3713',
    counties: [
      '兰山区', '罗庄区', '河东区', '沂南县', '郯城县', '沂水县',
      '兰陵县', '费县', '平邑县', '莒南县', '蒙阴县', '临沭县',
    ],
  },
  {
    city: '德州',
    code: '3714',
    counties: [
      '德城区', '陵城区', '宁津县', '庆云县', '临邑县', '齐河县',
      '平原县', '夏津县', '武城县', '乐陵市', '禹城市',
    ],
  },
  {
    city: '聊城',
    code: '3715',
    counties: [
      '东昌府区', '茌平区', '阳谷县', '莘县', '东阿县', '冠县', '高唐县', '临清市',
    ],
  },
  {
    city: '滨州',
    code: '3716',
    counties: ['滨城区', '沾化区', '惠民县', '阳信县', '无棣县', '博兴县', '邹平市'],
  },
  {
    city: '菏泽',
    code: '3717',
    counties: [
      '牡丹区', '定陶区', '曹县', '单县', '成武县', '巨野县', '郓城县', '鄄城县', '东明县',
    ],
  },
];

export const ALL_CITIES = ['省直', ...SHANDONG_REGIONS.map((r) => r.city)];

export const CATEGORY_META: Record<
  string,
  { label: string; shortLabel: string; color: string; bg: string; desc: string }
> = {
  civil_servant: {
    label: '公务员 / 选调',
    shortLabel: '公务员',
    color: '#b91c1c',
    bg: '#fef2f2',
    desc: '省考、国考山东岗、选调生、参公及公务员遴选',
  },
  public_official: {
    label: '正式事业编',
    shortLabel: '事业编',
    color: '#1d4ed8',
    bg: '#eff6ff',
    desc: '省市县统考或自主招考的正式事业编制（含公办教师编、医疗编）',
  },
  control_quota: {
    label: '控制总量备案制',
    shortLabel: '备案制',
    color: '#0f766e',
    bg: '#f0fdfa',
    desc: '山东高校与公立医院特有，同工同酬、待遇和稳定性基本看齐正式编',
  },
  talent_intro: {
    label: '人才引进',
    shortLabel: '人才引进',
    color: '#7c3aed',
    bg: '#f5f3ff',
    desc: '各地市/区县“青年优秀人才引进”“优才计划”“急需紧缺人才”等（多带编制或免笔试）',
  },
  soe_direct: {
    label: '央国企直签',
    shortLabel: '央国企',
    color: '#c2410c',
    bg: '#fff7ed',
    desc: '央企驻鲁、省属国企及市县城投/交投/水发/国有银行正式直签岗位',
  },
  grassroots: {
    label: '基层专项',
    shortLabel: '基层专项',
    color: '#15803d',
    bg: '#f0fdf4',
    desc: '三支一扶、社区工作者、军队文职、大学生乡村医生、特岗教师等',
  },
  contract_dispatch: {
    label: '编外 / 劳务派遣',
    shortLabel: '编外派遣',
    color: '#4b5563',
    bg: '#f3f4f6',
    desc: '政府购买服务、辅助人员（辅警/协管）、临聘合同制或劳务派遣岗位',
  },
};

export const LAYER_LABELS: Record<string, string> = {
  provincial: '省级直属',
  city: '地市官方',
  county: '区县官方',
  university: '省内高校',
  hospital: '公立医院',
  soe: '央企国企',
  aggregator: '聚合补漏',
};

export const STATUS_META: Record<
  string,
  { label: string; color: string; bg: string; border: string }
> = {
  urgent: { label: '即将截止', color: '#dc2626', bg: '#fef2f2', border: '#fecaca' },
  open: { label: '正在报名', color: '#16a34a', bg: '#f0fdf4', border: '#bbf7d0' },
  upcoming: { label: '即将开报', color: '#2563eb', bg: '#eff6ff', border: '#bfdbfe' },
  rolling: { label: '长期/招满即止', color: '#b45309', bg: '#fffbeb', border: '#fde68a' },
  needs_verify: { label: '时间待核实', color: '#ea580c', bg: '#fff7ed', border: '#fed7aa' },
  expired: { label: '已截止', color: '#6b7280', bg: '#f3f4f6', border: '#e5e7eb' },
};
