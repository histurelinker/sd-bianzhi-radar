import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/**
 * 构建全山东五层完整招聘信息源规则库（省直 + 16地市 + 136区县 + 45高校 + 31公立医院 + 28央国企 + 聚合补漏 + 16市公众号核查库）
 */

const PROVINCIAL_SOURCES = [
  {
    id: 'prov-hrss-notice',
    name: '山东省人社厅（通知公告/省属招考）',
    layer: 'provincial',
    city: '省直',
    url: 'http://hrss.shandong.gov.cn/channels/ch00330/',
    extraUrls: ['http://hrss.shandong.gov.cn/channels/ch00586/', 'http://hrss.shandong.gov.cn/'],
    adapter: 'inspur_channel',
    enabled: true,
    priority: 1,
    defaultCategory: 'public_official',
    notes: '省属事业单位公开招聘、三支一扶与全省人社核心公告母源',
  },
  {
    id: 'prov-rsks',
    name: '山东人事考试信息网（公务员与事业编）',
    layer: 'provincial',
    city: '省直',
    url: 'http://hrss.shandong.gov.cn/rsks/channels/ch03698/',
    extraUrls: ['http://hrss.shandong.gov.cn/rsks/channels/ch03525/', 'http://hrss.shandong.gov.cn/rsks/'],
    adapter: 'inspur_channel',
    enabled: true,
    priority: 1,
    defaultCategory: 'public_official',
    notes: '全省公务员及事业单位统一笔试官方主平台',
  },
  {
    id: 'prov-dtdjzx-gwy',
    name: '灯塔-党建在线（山东省考/选调生）',
    layer: 'provincial',
    city: '省直',
    url: 'https://www.dtdjzx.gov.cn/',
    extraUrls: ['https://www.dtdjzx.gov.cn/index.html?/gwy'],
    adapter: 'auto',
    enabled: true,
    priority: 1,
    defaultCategory: 'civil_servant',
    notes: '山东省公务员招录、选调生、遴选唯一省级官方首发平台',
  },
  {
    id: 'prov-gzw-soe',
    name: '山东省国资委「招聘专栏」（省属国企总汇）',
    layer: 'provincial',
    city: '省直',
    url: 'http://gzw.shandong.gov.cn/channels/ch00223/',
    adapter: 'inspur_channel',
    enabled: true,
    priority: 1,
    defaultCategory: 'soe_direct',
    notes: '单页静态直出 300+ 条省属一级国企及权属公司“才聚齐鲁”招聘公告',
  },
  {
    id: 'prov-wsjkw-qlws',
    name: '山东省卫健委「齐鲁卫生“职”等你」专区',
    layer: 'provincial',
    city: '省直',
    url: 'http://wsjkw.shandong.gov.cn/ztzl/rdzt/qlws/',
    extraUrls: ['http://wsjkw.shandong.gov.cn/zwgk/fdzdgknr/zkly/wsdw/'],
    adapter: 'trs_wcm',
    enabled: true,
    priority: 1,
    defaultCategory: 'control_quota',
    notes: '省属医院与重点三甲公立医院公开招聘及控制总量备案制核心母源',
  },
  {
    id: 'prov-edu-gx',
    name: '山东省教育厅（省属高校招聘/人才）',
    layer: 'provincial',
    city: '省直',
    url: 'http://edu.shandong.gov.cn/',
    adapter: 'dahan_jcms',
    enabled: true,
    priority: 1,
    defaultCategory: 'public_official',
    notes: '省属本科/高职高校高层次人才、博士及教职工招考公告',
  },
  {
    id: 'prov-sdgxbys',
    name: '山东高校毕业生就业信息网（机关事业与国企）',
    layer: 'provincial',
    city: '省直',
    url: 'https://www.sdgxbys.cn/col/jysc/index.html?cn=jgsydwzp',
    extraUrls: ['https://www.sdgxbys.cn/col/jysc/index.html?cn=zpzk'],
    adapter: 'auto',
    enabled: true,
    priority: 1,
    defaultCategory: 'public_official',
    notes: '高校毕业生机关事业单位、名校人才直通车与国企招聘专栏',
  },
  {
    id: 'prov-sdrc',
    name: '山东人才网（省属及市属国企引才）',
    layer: 'provincial',
    city: '省直',
    url: 'https://www.sdrc.com.cn/',
    adapter: 'auto',
    enabled: true,
    priority: 1,
    defaultCategory: 'soe_direct',
    notes: '山东人才发展集团主平台，汇聚省市国企与人才引进专场',
  },
  {
    id: 'prov-sdggjy',
    name: '山东省公共就业人才服务智慧平台',
    layer: 'provincial',
    city: '省直',
    url: 'https://www.sdggjyrcfw.cn/index/index.html',
    adapter: 'auto',
    enabled: true,
    priority: 1,
    notes: '全省公共就业与人才招聘综合服务平台',
  },
];

// 16 地市核心官方源（市人社 + 人才/考试 + 国资委）
const CITY_SOURCES = [
  // 济南
  { id: 'city-jn-hrss-sydw', name: '济南市人社局（事业单位公开招聘）', city: '济南', url: 'http://jnhrss.jinan.gov.cn/col/col18625/index.html', extraUrls: ['http://jnhrss.jinan.gov.cn/'], adapter: 'dahan_js_fragment', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-jn-gzw', name: '济南市国资委（市属国企招聘）', city: '济南', url: 'http://jngzw.jinan.gov.cn/', adapter: 'dahan_jcms', priority: 2, defaultCategory: 'soe_direct' },
  { id: 'city-jn-rc', name: '济南人才网（泉优计划/人才引进）', city: '济南', url: 'http://rc.jinan.gov.cn/', adapter: 'auto', priority: 2, defaultCategory: 'talent_intro' },
  // 青岛
  { id: 'city-qd-hrss', name: '青岛市人社局（招考录用与人才）', city: '青岛', url: 'https://hrss.qingdao.gov.cn/', adapter: 'trs_wcm', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-qd-rc', name: '青岛人才网（事业单位与国企招聘）', city: '青岛', url: 'https://rc.qingdao.gov.cn/', adapter: 'auto', priority: 1, defaultCategory: 'talent_intro' },
  { id: 'city-qd-gzw', name: '青岛市国资委（市属国企招聘）', city: '青岛', url: 'http://gzw.qingdao.gov.cn/', adapter: 'trs_wcm', priority: 2, defaultCategory: 'soe_direct' },
  // 淄博
  { id: 'city-zb-hrss', name: '淄博市人社局（招考与人才金政）', city: '淄博', url: 'https://hrss.zibo.gov.cn/', adapter: 'dahan_jcms', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-zb-gzw', name: '淄博市国资委（市属国企招聘）', city: '淄博', url: 'https://gzw.zibo.gov.cn/', adapter: 'dahan_jcms', priority: 2, defaultCategory: 'soe_direct' },
  // 枣庄
  { id: 'city-zz-hrss', name: '枣庄市人社局（事业编与榴枣归乡）', city: '枣庄', url: 'http://zzhrss.zaozhuang.gov.cn/', adapter: 'trs_wcm', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-zz-gzw', name: '枣庄市国资委（市属国企）', city: '枣庄', url: 'http://gzw.zaozhuang.gov.cn/', adapter: 'trs_wcm', priority: 2, defaultCategory: 'soe_direct' },
  // 东营
  { id: 'city-dy-hrss', name: '东营市人社局（事业编与人才引进）', city: '东营', url: 'http://dylss.dongying.gov.cn/', adapter: 'dahan_jcms', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-dy-gzw', name: '东营市国资委（市属国企）', city: '东营', url: 'http://gzw.dongying.gov.cn/', adapter: 'dahan_jcms', priority: 2, defaultCategory: 'soe_direct' },
  // 烟台
  { id: 'city-yt-hrss', name: '烟台市人社局（事业编与烟台优才）', city: '烟台', url: 'https://rshj.yantai.gov.cn/', extraUrls: ['https://rshj.yantai.gov.cn/col/col23357/index.html'], adapter: 'dahan_jcms', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-yt-gzw', name: '烟台市国资委（市属国企）', city: '烟台', url: 'https://gzw.yantai.gov.cn/', adapter: 'dahan_jcms', priority: 2, defaultCategory: 'soe_direct' },
  { id: 'city-yt-rc', name: '烟台人才网', city: '烟台', url: 'https://www.ytjob.com/', adapter: 'auto', priority: 2, defaultCategory: 'talent_intro' },
  // 潍坊
  { id: 'city-wf-hrss', name: '潍坊市人社局（事业编与才聚潍坊）', city: '潍坊', url: 'http://rsj.weifang.gov.cn/', adapter: 'auto', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-wf-gzw', name: '潍坊市国资委（市属国企）', city: '潍坊', url: 'http://gzw.weifang.gov.cn/', adapter: 'auto', priority: 2, defaultCategory: 'soe_direct' },
  // 济宁
  { id: 'city-jining-hrss', name: '济宁市人社局（事业编与优才计划）', city: '济宁', url: 'http://hrss.jining.gov.cn/', extraUrls: ['https://www.jining.gov.cn/'], adapter: 'dahan_jcms', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-jining-gzw', name: '济宁市国资委（市属国企）', city: '济宁', url: 'http://gzw.jining.gov.cn/', adapter: 'dahan_jcms', priority: 2, defaultCategory: 'soe_direct' },
  // 泰安
  { id: 'city-ta-hrss', name: '泰安市人社局（事业编与人才引进）', city: '泰安', url: 'https://rsj.taian.gov.cn/', adapter: 'dahan_jcms', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-ta-gzw', name: '泰安市国资委（市属国企）', city: '泰安', url: 'https://gzw.taian.gov.cn/', adapter: 'dahan_jcms', priority: 2, defaultCategory: 'soe_direct' },
  // 威海
  { id: 'city-wh-hrss', name: '威海市人社局（事业编与人才引育）', city: '威海', url: 'https://rsj.weihai.gov.cn/', adapter: 'dahan_jcms', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-wh-gzw', name: '威海市国资委（市属国企）', city: '威海', url: 'https://gzw.weihai.gov.cn/', adapter: 'dahan_jcms', priority: 2, defaultCategory: 'soe_direct' },
  // 日照
  { id: 'city-rz-hrss', name: '日照市人社局（事业编与招才引智）', city: '日照', url: 'http://rsj.rizhao.gov.cn/', adapter: 'auto', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-rz-gzw', name: '日照市国资委（市属国企）', city: '日照', url: 'http://gzw.rizhao.gov.cn/', adapter: 'auto', priority: 2, defaultCategory: 'soe_direct' },
  // 临沂
  { id: 'city-ly-hrss', name: '临沂市人社局（事业编与沂蒙优才）', city: '临沂', url: 'https://rsj.linyi.gov.cn/', adapter: 'auto', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-ly-gzw', name: '临沂市国资委（市属国企）', city: '临沂', url: 'https://gzw.linyi.gov.cn/', adapter: 'auto', priority: 2, defaultCategory: 'soe_direct' },
  // 德州
  { id: 'city-dz-hrss', name: '德州市人社局（事业编与天衢英才）', city: '德州', url: 'http://dzrs.dezhou.gov.cn/', adapter: 'auto', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-dz-gzw', name: '德州市国资委（市属国企）', city: '德州', url: 'http://gzw.dezhou.gov.cn/', adapter: 'auto', priority: 2, defaultCategory: 'soe_direct' },
  // 聊城
  { id: 'city-lc-hrss', name: '聊城市人社局（事业编与水城优才）', city: '聊城', url: 'http://rsj.liaocheng.gov.cn/', adapter: 'auto', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-lc-gzw', name: '聊城市国资委（市属国企）', city: '聊城', url: 'http://gzw.liaocheng.gov.cn/', adapter: 'auto', priority: 2, defaultCategory: 'soe_direct' },
  // 滨州
  { id: 'city-bz-hrss', name: '滨州市人社局（事业编与智耀滨州）', city: '滨州', url: 'http://rsj.binzhou.gov.cn/', adapter: 'auto', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-bz-gzw', name: '滨州市国资委（市属国企）', city: '滨州', url: 'http://gzw.binzhou.gov.cn/', adapter: 'auto', priority: 2, defaultCategory: 'soe_direct' },
  // 菏泽
  { id: 'city-hz-hrss', name: '菏泽市人社局（事业编与名校直通车）', city: '菏泽', url: 'http://hzrsj.heze.gov.cn/', adapter: 'auto', priority: 1, defaultCategory: 'public_official' },
  { id: 'city-hz-gzw', name: '菏泽市国资委（市属国企）', city: '菏泽', url: 'http://gzw.heze.gov.cn/', adapter: 'auto', priority: 2, defaultCategory: 'soe_direct' },
].map((s) => ({ ...s, layer: 'city', enabled: true }));

// 全山东 136 个县级行政区（58 市辖区 + 26 县级市 + 52 县）全量官方政府/人社门户
// 格式: [city, county, url, adapter]
const COUNTY_RAW = [
  // 1. 济南市 (12)
  ['济南', '历下区', 'http://www.lixia.gov.cn/', 'dahan_jcms'],
  ['济南', '市中区', 'http://www.shizhong.gov.cn/', 'dahan_jcms'],
  ['济南', '槐荫区', 'http://www.huaiyin.gov.cn/', 'dahan_jcms'],
  ['济南', '天桥区', 'http://www.tianqiao.gov.cn/', 'dahan_jcms'],
  ['济南', '历城区', 'http://www.licheng.gov.cn/', 'dahan_jcms'],
  ['济南', '长清区', 'http://www.jncq.gov.cn/', 'dahan_jcms'],
  ['济南', '章丘区', 'http://www.jnzq.gov.cn/', 'dahan_jcms'],
  ['济南', '济阳区', 'http://www.jiyang.gov.cn/', 'dahan_jcms'],
  ['济南', '莱芜区', 'http://www.laiwu.gov.cn/', 'dahan_jcms'],
  ['济南', '钢城区', 'http://www.gangcheng.gov.cn/', 'dahan_jcms'],
  ['济南', '平阴县', 'http://www.pingyin.gov.cn/', 'dahan_jcms'],
  ['济南', '商河县', 'http://www.shanghe.gov.cn/', 'dahan_jcms'],
  // 2. 青岛市 (10)
  ['青岛', '市南区', 'http://www.qdsn.gov.cn/', 'trs_wcm'],
  ['青岛', '市北区', 'http://www.qingdaoshibei.gov.cn/', 'trs_wcm'],
  ['青岛', '黄岛区', 'https://www.xihaian.gov.cn/', 'trs_wcm'],
  ['青岛', '崂山区', 'http://www.laoshan.gov.cn/', 'trs_wcm'],
  ['青岛', '李沧区', 'http://www.qdlc.gov.cn/', 'trs_wcm'],
  ['青岛', '城阳区', 'http://www.chengyang.gov.cn/', 'trs_wcm'],
  ['青岛', '即墨区', 'http://www.jimo.gov.cn/', 'trs_wcm'],
  ['青岛', '胶州市', 'http://www.jiaozhou.gov.cn/', 'trs_wcm'],
  ['青岛', '平度市', 'http://www.pingdu.gov.cn/', 'trs_wcm'],
  ['青岛', '莱西市', 'http://www.laixi.gov.cn/', 'trs_wcm'],
  // 3. 淄博市 (8)
  ['淄博', '淄川区', 'http://www.zichuan.gov.cn/', 'dahan_jcms'],
  ['淄博', '张店区', 'http://www.zhangdian.gov.cn/', 'dahan_jcms'],
  ['淄博', '博山区', 'http://www.boshan.gov.cn/', 'dahan_jcms'],
  ['淄博', '临淄区', 'http://www.linzi.gov.cn/', 'dahan_jcms'],
  ['淄博', '周村区', 'http://www.zhoucun.gov.cn/', 'dahan_jcms'],
  ['淄博', '桓台县', 'http://www.huantai.gov.cn/', 'dahan_jcms'],
  ['淄博', '高青县', 'http://www.gaoqing.gov.cn/', 'dahan_jcms'],
  ['淄博', '沂源县', 'http://www.yiyuan.gov.cn/', 'dahan_jcms'],
  // 4. 枣庄市 (6)
  ['枣庄', '市中区', 'http://www.zzszq.gov.cn/', 'trs_wcm'],
  ['枣庄', '薛城区', 'http://www.xuecheng.gov.cn/', 'trs_wcm'],
  ['枣庄', '峄城区', 'http://www.ycq.gov.cn/', 'trs_wcm'],
  ['枣庄', '台儿庄区', 'http://www.tez.gov.cn/', 'trs_wcm'],
  ['枣庄', '山亭区', 'http://www.shanting.gov.cn/', 'trs_wcm'],
  ['枣庄', '滕州市', 'http://www.tengzhou.gov.cn/', 'trs_wcm'],
  // 5. 东营市 (5)
  ['东营', '东营区', 'http://www.dyq.gov.cn/', 'dahan_jcms'],
  ['东营', '河口区', 'http://www.hekou.gov.cn/', 'dahan_jcms'],
  ['东营', '垦利区', 'http://www.kenli.gov.cn/', 'dahan_jcms'],
  ['东营', '利津县', 'http://www.lijin.gov.cn/', 'dahan_jcms'],
  ['东营', '广饶县', 'http://www.guangrao.gov.cn/', 'dahan_jcms'],
  // 6. 烟台市 (11)
  ['烟台', '芝罘区', 'https://www.zhifu.gov.cn/', 'dahan_jcms'],
  ['烟台', '福山区', 'https://www.ytfushan.gov.cn/', 'dahan_jcms'],
  ['烟台', '牟平区', 'https://www.muping.gov.cn/', 'dahan_jcms'],
  ['烟台', '莱山区', 'https://www.laishan.gov.cn/', 'dahan_jcms'],
  ['烟台', '蓬莱区', 'https://www.penglai.gov.cn/', 'dahan_jcms'],
  ['烟台', '龙口市', 'https://www.longkou.gov.cn/', 'dahan_jcms'],
  ['烟台', '莱阳市', 'https://www.laiyang.gov.cn/', 'dahan_jcms'],
  ['烟台', '莱州市', 'https://www.laizhou.gov.cn/', 'dahan_jcms'],
  ['烟台', '招远市', 'https://www.zhaoyuan.gov.cn/', 'dahan_jcms'],
  ['烟台', '栖霞市', 'https://www.sdqixia.gov.cn/', 'dahan_jcms'],
  ['烟台', '海阳市', 'https://www.haiyang.gov.cn/', 'dahan_jcms'],
  // 7. 潍坊市 (12)
  ['潍坊', '潍城区', 'http://www.weicheng.gov.cn/', 'auto'],
  ['潍坊', '寒亭区', 'http://www.hanting.gov.cn/', 'auto'],
  ['潍坊', '坊子区', 'http://www.fangzi.gov.cn/', 'auto'],
  ['潍坊', '奎文区', 'http://www.kuiwen.gov.cn/', 'auto'],
  ['潍坊', '临朐县', 'http://www.linqu.gov.cn/', 'auto'],
  ['潍坊', '昌乐县', 'http://www.changle.gov.cn/', 'auto'],
  ['潍坊', '青州市', 'http://www.qingzhou.gov.cn/', 'auto'],
  ['潍坊', '诸城市', 'http://www.zhucheng.gov.cn/', 'auto'],
  ['潍坊', '寿光市', 'https://www.shouguang.gov.cn/sgrsj/ztzl/sydwzp/', 'trs_wcm'],
  ['潍坊', '安丘市', 'http://www.anqiu.gov.cn/', 'auto'],
  ['潍坊', '高密市', 'http://www.gaomi.gov.cn/', 'auto'],
  ['潍坊', '昌邑市', 'http://www.changyi.gov.cn/', 'auto'],
  // 8. 济宁市 (11)
  ['济宁', '任城区', 'http://www.rencheng.gov.cn/', 'dahan_jcms'],
  ['济宁', '兖州区', 'http://www.yanzhou.gov.cn/', 'dahan_jcms'],
  ['济宁', '微山县', 'http://www.weishan.gov.cn/', 'dahan_jcms'],
  ['济宁', '鱼台县', 'http://www.yutai.gov.cn/', 'dahan_jcms'],
  ['济宁', '金乡县', 'http://www.jinxiang.gov.cn/', 'dahan_jcms'],
  ['济宁', '嘉祥县', 'http://www.jiaxiang.gov.cn/', 'dahan_jcms'],
  ['济宁', '汶上县', 'http://www.wenshang.gov.cn/', 'dahan_jcms'],
  ['济宁', '泗水县', 'http://www.sishui.gov.cn/', 'dahan_jcms'],
  ['济宁', '梁山县', 'http://www.liangshan.gov.cn/', 'dahan_jcms'],
  ['济宁', '曲阜市', 'http://www.qufu.gov.cn/', 'dahan_jcms'],
  ['济宁', '邹城市', 'http://www.zoucheng.gov.cn/', 'dahan_jcms'],
  // 9. 泰安市 (6)
  ['泰安', '泰山区', 'http://www.sdtaishan.gov.cn/', 'dahan_jcms'],
  ['泰安', '岱岳区', 'http://www.daiyue.gov.cn/', 'dahan_jcms'],
  ['泰安', '宁阳县', 'http://www.ningyang.gov.cn/', 'dahan_jcms'],
  ['泰安', '东平县', 'http://www.dongping.gov.cn/', 'dahan_jcms'],
  ['泰安', '新泰市', 'http://www.xintai.gov.cn/', 'dahan_jcms'],
  ['泰安', '肥城市', 'http://www.feicheng.gov.cn/', 'dahan_jcms'],
  // 10. 威海市 (4)
  ['威海', '环翠区', 'http://www.huancui.gov.cn/', 'dahan_jcms'],
  ['威海', '文登区', 'http://www.wendeng.gov.cn/', 'dahan_jcms'],
  ['威海', '荣成市', 'http://www.rongcheng.gov.cn/', 'dahan_jcms'],
  ['威海', '乳山市', 'http://www.rushan.gov.cn/', 'dahan_jcms'],
  // 11. 日照市 (4)
  ['日照', '东港区', 'http://www.rzdonggang.gov.cn/', 'auto'],
  ['日照', '岚山区', 'http://www.rzlanshan.gov.cn/', 'auto'],
  ['日照', '五莲县', 'http://www.wulian.gov.cn/', 'auto'],
  ['日照', '莒县', 'http://www.juxian.gov.cn/', 'auto'],
  // 12. 临沂市 (12)
  ['临沂', '兰山区', 'http://www.lyls.gov.cn/', 'auto'],
  ['临沂', '罗庄区', 'http://www.luozhuang.gov.cn/', 'auto'],
  ['临沂', '河东区', 'http://www.hedong.gov.cn/', 'auto'],
  ['临沂', '沂南县', 'http://www.yinan.gov.cn/', 'auto'],
  ['临沂', '郯城县', 'http://www.tancheng.gov.cn/', 'auto'],
  ['临沂', '沂水县', 'http://www.yishui.gov.cn/', 'auto'],
  ['临沂', '兰陵县', 'http://www.lanling.gov.cn/', 'auto'],
  ['临沂', '费县', 'http://www.feixian.gov.cn/', 'auto'],
  ['临沂', '平邑县', 'http://www.pingyi.gov.cn/', 'auto'],
  ['临沂', '莒南县', 'http://www.junan.gov.cn/', 'auto'],
  ['临沂', '蒙阴县', 'http://www.mengyin.gov.cn/', 'auto'],
  ['临沂', '临沭县', 'http://www.linshu.gov.cn/', 'auto'],
  // 13. 德州市 (11)
  ['德州', '德城区', 'http://www.decheng.gov.cn/', 'auto'],
  ['德州', '陵城区', 'http://www.dzlcq.gov.cn/', 'auto'],
  ['德州', '宁津县', 'http://www.sdningjin.gov.cn/', 'auto'],
  ['德州', '庆云县', 'http://www.qingyun.gov.cn/', 'auto'],
  ['德州', '临邑县', 'http://www.linyixian.gov.cn/', 'auto'],
  ['德州', '齐河县', 'http://www.qihe.gov.cn/', 'auto'],
  ['德州', '平原县', 'http://www.zgpingyuan.gov.cn/', 'auto'],
  ['德州', '夏津县', 'http://www.xiajin.gov.cn/', 'auto'],
  ['德州', '武城县', 'http://www.wucheng.gov.cn/', 'auto'],
  ['德州', '乐陵市', 'http://www.laoling.gov.cn/', 'auto'],
  ['德州', '禹城市', 'http://www.yuchengshi.gov.cn/', 'auto'],
  // 14. 聊城市 (8)
  ['聊城', '东昌府区', 'http://www.dongchangfu.gov.cn/', 'auto'],
  ['聊城', '茌平区', 'http://www.chiping.gov.cn/', 'auto'],
  ['聊城', '阳谷县', 'http://www.yanggu.gov.cn/', 'auto'],
  ['聊城', '莘县', 'http://www.sd芯片.gov.cn/'.replace('芯片', 'shenxian'), 'auto'],
  ['聊城', '东阿县', 'http://www.donge.gov.cn/', 'auto'],
  ['聊城', '冠县', 'http://www.guanxian.gov.cn/', 'auto'],
  ['聊城', '高唐县', 'http://www.gaotang.gov.cn/', 'auto'],
  ['聊城', '临清市', 'http://www.linqing.gov.cn/', 'auto'],
  // 15. 滨州市 (7)
  ['滨州', '滨城区', 'http://www.bincheng.gov.cn/', 'auto'],
  ['滨州', '沾化区', 'http://www.zhanhua.gov.cn/', 'auto'],
  ['滨州', '惠民县', 'http://www.huimin.gov.cn/', 'auto'],
  ['滨州', '阳信县', 'http://www.yangxin.gov.cn/', 'auto'],
  ['滨州', '无棣县', 'http://www.wudi.gov.cn/', 'auto'],
  ['滨州', '博兴县', 'http://www.boxing.gov.cn/', 'auto'],
  ['滨州', '邹平市', 'http://www.zouping.gov.cn/', 'auto'],
  // 16. 菏泽市 (9)
  ['菏泽', '牡丹区', 'http://www.mudan.gov.cn/', 'auto'],
  ['菏泽', '定陶区', 'http://www.dingtao.gov.cn/', 'auto'],
  ['菏泽', '曹县', 'http://www.caoxian.gov.cn/', 'auto'],
  ['菏泽', '单县', 'http://www.shanxian.gov.cn/', 'auto'],
  ['菏泽', '成武县', 'http://www.chengwu.gov.cn/', 'auto'],
  ['菏泽', '巨野县', 'http://www.juye.gov.cn/', 'auto'],
  ['菏泽', '郓城县', 'http://www.cnyc.gov.cn/', 'auto'],
  ['菏泽', '鄄城县', 'http://www.juancheng.gov.cn/', 'auto'],
  ['菏泽', '东明县', 'http://www.dongming.gov.cn/', 'auto'],
];

const COUNTY_SOURCES = COUNTY_RAW.map(([city, county, url, adapter], idx) => ({
  id: `county-${String(idx + 1).padStart(3, '0')}`,
  name: `${city}·${county}人民政府（招考招聘）`,
  layer: 'county',
  city,
  county,
  url,
  adapter,
  enabled: true,
  priority: 3,
  defaultCategory: 'public_official',
}));

// 省内重点公办高校人事处 / 人才招聘（博达 VSB 为主）
const UNIVERSITY_RAW = [
  ['济南', '山东大学人事部/人才招聘', 'https://www.rsrc.sdu.edu.cn/'],
  ['青岛', '中国海洋大学人事处', 'https://rsc.ouc.edu.cn/'],
  ['青岛', '中国石油大学（华东）人事处', 'https://rsc.upc.edu.cn/'],
  ['济南', '山东师范大学人力资源处', 'https://www.rsc.sdnu.edu.cn/'],
  ['青岛', '青岛大学人力资源处', 'https://rlzy.qdu.edu.cn/'],
  ['青岛', '山东科技大学人才招聘', 'https://hr.sdust.edu.cn/'],
  ['济南', '山东财经大学人事处', 'https://rsc.sdufe.edu.cn/'],
  ['济南', '齐鲁工业大学（省科学院）人事处', 'https://rsc.qlu.edu.cn/'],
  ['济南', '济南大学人力资源处', 'https://rsc.ujn.edu.cn/'],
  ['济南', '山东第一医科大学人事部', 'https://rsc.sdfmu.edu.cn/'],
  ['泰安', '山东农业大学人事处', 'https://rsc.sdau.edu.cn/'],
  ['青岛', '青岛科技大学人事处', 'https://rsc.qust.edu.cn/'],
  ['青岛', '青岛理工大学人事处', 'https://rsc.qut.edu.cn/'],
  ['青岛', '青岛农业大学人事处', 'https://rsc.qau.edu.cn/'],
  ['烟台', '烟台大学人事处', 'https://rsc.ytu.edu.cn/'],
  ['烟台', '鲁东大学人事处', 'https://rsc.ldu.edu.cn/'],
  ['济宁', '曲阜师范大学人事处', 'https://rsc.qfnu.edu.cn/'],
  ['聊城', '聊城大学人力资源处', 'https://rsc.lcu.edu.cn/'],
  ['临沂', '临沂大学人事处', 'https://rsc.lyu.edu.cn/'],
  ['淄博', '山东理工大学人才工作处', 'https://rshc.sdut.edu.cn/'],
  ['济南', '山东建筑大学人事处', 'https://www.sdjzu.edu.cn/rsc/'],
  ['济南', '山东中医药大学人事处', 'https://rsc.sdutcm.edu.cn/'],
  ['济南', '山东交通学院人事处', 'https://rsc.sdjtu.edu.cn/'],
  ['济南', '山东政法学院人事处', 'https://rsc.sdupsl.edu.cn/'],
  ['烟台', '滨州医学院人事处', 'https://rsc.bzmc.edu.cn/'],
  ['潍坊', '山东第二医科大学（潍医）人事处', 'https://rsc.sdsmu.edu.cn/'],
  ['济宁', '济宁医学院人事处', 'https://rsc.jnmc.edu.cn/'],
  ['烟台', '山东工商学院人事处', 'https://rsc.sdtbu.edu.cn/'],
  ['德州', '德州学院人事处', 'https://rsc.dzu.edu.cn/'],
  ['泰安', '泰山学院人事处', 'https://rsc.tsu.edu.cn/'],
  ['枣庄', '枣庄学院人事处', 'https://rsc.uzz.edu.cn/'],
  ['菏泽', '菏泽学院人事处', 'https://rsc.hezeu.edu.cn/'],
  ['滨州', '山东航空学院（滨州学院）人事处', 'https://rsc.sdua.edu.cn/'],
  ['潍坊', '潍坊学院人事处', 'https://rsc.wfu.edu.cn/'],
  ['济宁', '济宁学院人事处', 'https://rsc.jnxy.edu.cn/'],
  ['济南', '齐鲁师范学院人事处', 'https://rsc.qlnu.edu.cn/'],
  ['济南', '山东青年政治学院人事处', 'https://rsc.sdyu.edu.cn/'],
  ['济南', '山东女子学院人事处', 'https://rsc.sdwu.edu.cn/'],
  ['济南', '山东警察学院人事处', 'https://www.sdpc.edu.cn/'],
  ['济南', '山东艺术学院人事处', 'https://rsc.sdca.edu.cn/'],
  ['济南', '山东工艺美术学院人事处', 'https://rsc.sdada.edu.cn/'],
  ['济南', '山东体育学院人事处', 'https://rsc.sdpei.edu.cn/'],
  ['济南', '山东农业工程学院人事处', 'https://rsc.sdaeu.edu.cn/'],
  ['济南', '山东职业学院人才招聘', 'https://www.sdp.edu.cn/'],
  ['淄博', '淄博职业学院人才招聘', 'https://www.zbvc.edu.cn/'],
  ['日照', '日照职业技术学院人事处', 'https://www.rzpt.cn/'],
  ['威海', '威海职业学院人才招聘', 'https://www.weihaicollege.com/'],
];

const UNIVERSITY_SOURCES = UNIVERSITY_RAW.map(([city, name, url], idx) => ({
  id: `univ-${String(idx + 1).padStart(3, '0')}`,
  name,
  layer: 'university',
  city,
  url,
  adapter: 'boda_vsb',
  enabled: true,
  priority: 2,
  defaultCategory: 'control_quota',
}));

// 省/市重点三甲公立医院（控制总量备案制与医疗编核心源）
const HOSPITAL_RAW = [
  ['济南', '山东大学齐鲁医院（人才招聘）', 'https://www.qiluhospital.cn/', 'boda_vsb'],
  ['济南', '山东省立医院（人才招聘）', 'https://www.sph.com.cn/', 'auto'],
  ['济南', '山一大一附院/山东省千佛山医院', 'https://www.sdhospital.com.cn/', 'auto'],
  ['济南', '山东大学第二医院（招聘）', 'https://www.sdey.net/', 'auto'],
  ['济南', '山东中医药大学附属医院（省中医院）', 'https://www.sdzydfy.com/', 'auto'],
  ['济南', '山东省立第三医院', 'https://www.sdslsy.com/', 'auto'],
  ['济南', '山东省肿瘤医院', 'https://www.sd-cancer.com/', 'auto'],
  ['济南', '山东省公共卫生临床中心', 'https://www.sdsphcc.com/', 'auto'],
  ['济南', '山东省妇幼保健院', 'https://www.sdmch.org.cn/', 'auto'],
  ['济南', '济南市中心医院', 'https://www.zxyy.cn/', 'auto'],
  ['济南', '济南市人民医院', 'https://www.jnsrmyy.com/', 'auto'],
  ['青岛', '青岛大学附属医院', 'https://www.qyfy.cn/', 'auto'],
  ['青岛', '青岛市市立医院', 'https://www.qdslyy.cn/', 'auto'],
  ['青岛', '青岛市中心医院', 'https://www.qdzxyy.com/', 'auto'],
  ['青岛', '青岛市妇女儿童医院', 'https://www.qdfuer.com/', 'auto'],
  ['淄博', '淄博市中心医院', 'https://www.zbzxyy.com/', 'auto'],
  ['枣庄', '枣庄市立医院', 'https://www.zzslyy.com/', 'auto'],
  ['东营', '东营市人民医院', 'https://www.dyrmyy.com/', 'auto'],
  ['东营', '胜利油田中心医院', 'https://www.slytzxyy.com/', 'auto'],
  ['烟台', '烟台毓璜顶医院', 'https://www.ytyhdyy.com/', 'auto'],
  ['烟台', '烟台山医院', 'https://www.ytshospital.com/', 'auto'],
  ['潍坊', '潍坊市人民医院', 'https://www.wfph.cn/', 'auto'],
  ['济宁', '济宁医学院附属医院', 'https://www.jyfy.com.cn/', 'auto'],
  ['济宁', '济宁市第一人民医院', 'https://www.jnrmyy.com/', 'auto'],
  ['泰安', '泰安市中心医院', 'https://www.taishanhospital.com/', 'auto'],
  ['威海', '威海市立医院', 'https://www.whslyy.com.cn/', 'auto'],
  ['日照', '日照市人民医院', 'https://www.rzph.com/', 'auto'],
  ['临沂', '临沂市人民医院', 'https://www.ly120.cn/', 'auto'],
  ['德州', '德州市人民医院（山大齐鲁德州医院）', 'https://www.dzrmyy.com/', 'auto'],
  ['聊城', '聊城市人民医院', 'https://www.lchospital.cn/', 'auto'],
  ['滨州', '滨州医学院附属医院', 'https://www.byfy.cn/', 'auto'],
  ['菏泽', '菏泽市立医院', 'https://www.hzslyy.com.cn/', 'auto'],
];

const HOSPITAL_SOURCES = HOSPITAL_RAW.map(([city, name, url, adapter], idx) => ({
  id: `hosp-${String(idx + 1).padStart(3, '0')}`,
  name,
  layer: 'hospital',
  city,
  url,
  adapter,
  enabled: true,
  priority: 2,
  defaultCategory: 'control_quota',
}));

// 央企驻鲁 + 山东省属一级国企 + 省内主要国有/城商银行
const SOE_RAW = [
  ['省直', '国聘网（央国企山东招聘专区）', 'https://www.iguopin.com/', 'spa_browser', true],
  ['省直', '国家电网招聘平台（国网山东电力）', 'https://zhaopin.sgcc.com.cn/', 'spa_browser', true],
  ['省直', '中国烟草人才招聘平台（山东烟草）', 'http://www.tobacco.gov.cn/', 'auto', false],
  ['省直', '山东能源集团招聘平台', 'https://www.shandong-energy.com/', 'auto', false],
  ['省直', '山东高速集团招聘平台', 'https://zhaopin.sdhsg.com/', 'spa_browser', true],
  ['省直', '山东钢铁集团（山钢）', 'https://www.sdsteel.cc/', 'auto', false],
  ['省直', '浪潮集团招聘官网', 'https://career.inspur.com/', 'spa_browser', true],
  ['省直', '山东黄金集团官网', 'https://www.sd-gold.com/', 'auto', false],
  ['省直', '山东省港口集团', 'http://www.sd-port.com/', 'auto', false],
  ['省直', '山东重工集团（潍柴/重汽）', 'https://www.shig.com.cn/', 'auto', false],
  ['省直', '水发集团官网', 'http://www.shuifagroup.com/', 'auto', false],
  ['省直', '山东铁路投资控股集团', 'http://www.sdtzkg.com/', 'auto', false],
  ['省直', '山东省国有资产投资控股（山东国投）', 'http://www.sdgz.cn/', 'auto', false],
  ['省直', '鲁商集团（山东省商业集团）', 'https://www.lushang.com.cn/', 'auto', false],
  ['省直', '华鲁控股集团', 'http://www.hualuholdings.com/', 'auto', false],
  ['省直', '山东发展投资控股集团', 'http://www.sdfz.com.cn/', 'auto', false],
  ['省直', '山东省财金投资集团', 'http://www.sdcjtz.com/', 'auto', false],
  ['省直', '中泰证券人才招聘', 'https://www.zts.com.cn/', 'auto', false],
  ['省直', '山东省机场管理集团', 'http://www.sdairport.com/', 'auto', false],
  ['省直', '山东海洋集团', 'http://www.sdmg.com.cn/', 'auto', false],
  ['省直', '山东省土地发展集团', 'http://www.sdtdfz.com/', 'auto', false],
  ['省直', '山东省科创集团', 'http://www.sdkcjt.com/', 'auto', false],
  ['济南', '齐鲁银行人才招聘', 'https://www.qlbchina.com/', 'auto', false],
  ['青岛', '青岛银行人才招聘', 'https://www.qdccb.com/', 'auto', false],
  ['济南', '恒丰银行人才招聘', 'https://www.hfbank.com.cn/', 'auto', false],
  ['威海', '威海市商业银行招聘', 'https://www.whccb.com/', 'auto', false],
  ['日照', '日照银行招聘', 'https://www.bankofrizhao.com.cn/', 'auto', false],
  ['青岛', '青岛国信集团', 'http://www.qdgx.cn/', 'auto', false],
];

const SOE_SOURCES = SOE_RAW.map(([city, name, url, adapter, requiresBrowser], idx) => ({
  id: `soe-${String(idx + 1).padStart(3, '0')}`,
  name,
  layer: 'soe',
  city,
  url,
  adapter,
  requiresBrowser,
  enabled: true,
  priority: 2,
  defaultCategory: 'soe_direct',
}));

// 第 5 层：免登录公开聚合交叉补漏源（低优先级归并，自动补捞微信/长尾漏岗）
const AGGREGATOR_SOURCES = [
  {
    id: 'agg-offcn-sydw',
    name: '山东中公（事业编招考交叉补漏）',
    layer: 'aggregator',
    city: '省直',
    url: 'https://sd.offcn.com/html/shiyedanwei/zhaokaoxinxi/',
    extraUrls: [
      'https://sd.offcn.com/html/guoqi/zhaokaoxinxi/',
      'https://sd.offcn.com/html/jiaoshi/zhaokaoxinxi/',
      'https://sd.offcn.com/html/yiliaoweisheng/zhaokaoxinxi/',
    ],
    adapter: 'generic_html',
    enabled: true,
    priority: 2,
    notes: '覆盖部分区县微招聘与国企/教师/医疗汇总补漏',
  },
  {
    id: 'agg-gaoxiaojob',
    name: '高校人才网（山东高校/医院硕博补漏）',
    layer: 'aggregator',
    city: '省直',
    url: 'https://www.gaoxiaojob.com/',
    adapter: 'generic_html',
    enabled: true,
    priority: 2,
    defaultCategory: 'control_quota',
    notes: '补充省内高校、科研院所、三甲医院备案制与长期绿色通道招聘',
  },
  {
    id: 'agg-shiyebian',
    name: '山东事业单位招聘网（交叉补漏）',
    layer: 'aggregator',
    city: '省直',
    url: 'https://www.shiyebian.net/shandong/',
    adapter: 'generic_html',
    enabled: true,
    priority: 3,
    notes: '辅助交叉补漏源',
  },
];

// 全山东 16 地市高频独家/首发微信公众号核查目录（供亲属 1 分钟查漏）
const WECHAT_DIRECTORY = [
  { id: 'wx-prov-1', city: '省直', accountName: '山东人社', focus: '省属事业单位、三支一扶、全省人事政策首发', category: '事业编/综合' },
  { id: 'wx-prov-2', city: '省直', accountName: '山东国资', focus: '“才聚齐鲁”省属国企集中招聘与子企业社招', category: '省属国企' },
  { id: 'wx-prov-3', city: '省直', accountName: '健康山东', focus: '省属医院、三甲公立医院控制总量备案制招聘', category: '医疗/备案制' },
  { id: 'wx-prov-4', city: '省直', accountName: '山东大学齐鲁医院人事处', focus: '齐鲁医院编制/备案制/护理/博士后招聘首发', category: '医疗/备案制' },
  { id: 'wx-prov-5', city: '省直', accountName: '灯塔党建在线', focus: '山东省考公务员、选调生、遴选官方推送', category: '公务员/选调' },
  { id: 'wx-prov-6', city: '省直', accountName: '山能招聘', focus: '山东能源集团及旗下矿业/新能源权属公司直招', category: '省属国企' },
  { id: 'wx-prov-7', city: '省直', accountName: '浪潮招聘', focus: '浪潮集团社招/校招/研发与职能岗', category: '省属国企' },
  { id: 'wx-prov-8', city: '省直', accountName: '国网山东电力招聘', focus: '国家电网山东公司一二批校园与社会招聘', category: '央企驻鲁' },

  { id: 'wx-jn-1', city: '济南', accountName: '济南人社', focus: '济南市及12区县事业单位、泉优计划人才引进', category: '事业编/引才' },
  { id: 'wx-jn-2', city: '济南', accountName: '济南国资', focus: '济南城投、轨道交通、能源、水务等市属国企', category: '市属国企' },
  { id: 'wx-jn-3', city: '济南', accountName: '济南人才', focus: '青年优秀人才引进与市/区县急需紧缺岗位', category: '人才引进' },

  { id: 'wx-qd-1', city: '青岛', accountName: '青岛人社', focus: '青岛市及10区市事业单位、医疗/教师招聘', category: '事业编/综合' },
  { id: 'wx-qd-2', city: '青岛', accountName: '青岛国资', focus: '青岛国信、海尔/海信系国企、地铁、城投直招', category: '市属国企' },
  { id: 'wx-qd-3', city: '青岛', accountName: '青岛人才', focus: '青岛“金种子”及各区市人才引进专项', category: '人才引进' },

  { id: 'wx-zb-1', city: '淄博', accountName: '温暖淄博人社', focus: '淄博事业编、“人才金政”名校直通车及区县公告', category: '事业编/引才' },
  { id: 'wx-zb-2', city: '淄博', accountName: '淄博国资', focus: '淄博财金、城运、能源等市属国企招聘', category: '市属国企' },

  { id: 'wx-zz-1', city: '枣庄', accountName: '枣庄人社', focus: '枣庄及滕州等6区市事业编、“榴枣归乡”引才', category: '事业编/引才' },
  { id: 'wx-zz-2', city: '枣庄', accountName: '枣庄国资', focus: '枣矿/财金/交投等本地国企社招', category: '市属国企' },

  { id: 'wx-dy-1', city: '东营', accountName: '东营人社', focus: '东营5县区事业编、教师/医院备案制、青年引才', category: '事业编/引才' },
  { id: 'wx-dy-2', city: '东营', accountName: '东营人才', focus: '东营急需紧缺人才引进与油地重点国企', category: '人才引进/国企' },

  { id: 'wx-yt-1', city: '烟台', accountName: '烟台人社', focus: '烟台11区市事业编、卫健/教育招聘与烟台优才', category: '事业编/引才' },
  { id: 'wx-yt-2', city: '烟台', accountName: '烟台国资', focus: '万华、蓝天、国丰、交运等烟台国企招聘', category: '市属国企' },

  { id: 'wx-wf-1', city: '潍坊', accountName: '潍坊人社', focus: '潍坊12县市区事业编、“才聚潍坊”青年引才', category: '事业编/引才' },
  { id: 'wx-wf-2', city: '潍坊', accountName: '潍坊国资', focus: '潍坊城投、金控、水务、交运等市县国企', category: '市属国企' },

  { id: 'wx-jining-1', city: '济宁', accountName: '济宁人社', focus: '济宁11县市区事业编、优才计划与教育医疗岗', category: '事业编/引才' },
  { id: 'wx-jining-2', city: '济宁', accountName: '济宁国资', focus: '济宁能源、城投、国投等市属重点国企', category: '市属国企' },

  { id: 'wx-ta-1', city: '泰安', accountName: '泰安人社', focus: '泰安6县市区事业编、青年优秀人才引进', category: '事业编/引才' },
  { id: 'wx-ta-2', city: '泰安', accountName: '泰安国资', focus: '泰安泰山城建、财金、旅游等国企招聘', category: '市属国企' },

  { id: 'wx-wh-1', city: '威海', accountName: '威海人社发布', focus: '威海4区市事业编、医院备案制与人才引育', category: '事业编/引才' },
  { id: 'wx-wh-2', city: '威海', accountName: '威海国资', focus: '威海产投、城投、水务等市属国企招聘', category: '市属国企' },

  { id: 'wx-rz-1', city: '日照', accountName: '日照人社', focus: '日照4区县事业编、青年人才引进与基层专项', category: '事业编/引才' },
  { id: 'wx-rz-2', city: '日照', accountName: '日照国资', focus: '日照城投、交通能源、文旅等市属国企', category: '市属国企' },

  { id: 'wx-ly-1', city: '临沂', accountName: '临沂人社', focus: '临沂12县区事业编、“沂蒙优才”人才引进', category: '事业编/引才' },
  { id: 'wx-ly-2', city: '临沂', accountName: '临沂国资', focus: '临沂城投、投资发展、水务、公交等本地国企', category: '市属国企' },

  { id: 'wx-dz-1', city: '德州', accountName: '德州人社', focus: '德州11县市区事业编、“天衢英才”引才', category: '事业编/引才' },
  { id: 'wx-dz-2', city: '德州', accountName: '德州国资', focus: '德州德达、城投、财金等市属国企招聘', category: '市属国企' },

  { id: 'wx-lc-1', city: '聊城', accountName: '聊城人社', focus: '聊城8县市区事业编、“水城优才”引进', category: '事业编/引才' },
  { id: 'wx-lc-2', city: '聊城', accountName: '聊城国资', focus: '聊城昌润、财信、城投等本地国企招聘', category: '市属国企' },

  { id: 'wx-bz-1', city: '滨州', accountName: '滨州人社', focus: '滨州7县市区事业编、“智耀滨州”引才', category: '事业编/引才' },
  { id: 'wx-bz-2', city: '滨州', accountName: '滨州国资', focus: '滨州财金、城建、交投等本地国企招聘', category: '市属国企' },

  { id: 'wx-hz-1', city: '菏泽', accountName: '菏泽人社', focus: '菏泽9县区事业编、名校人才直通车及医疗招考', category: '事业编/引才' },
  { id: 'wx-hz-2', city: '菏泽', accountName: '菏泽国资', focus: '菏泽城投、财金、投资发展集团等市县国企', category: '市属国企' },
];

const ALL_SOURCES = [
  ...PROVINCIAL_SOURCES,
  ...CITY_SOURCES,
  ...COUNTY_SOURCES,
  ...UNIVERSITY_SOURCES,
  ...HOSPITAL_SOURCES,
  ...SOE_SOURCES,
  ...AGGREGATOR_SOURCES,
];

const bundle = {
  version: '2026.12.14.1',
  updatedAt: new Date().toISOString(),
  changelog: '初始全量五层规则库：覆盖省级超级母源、全16地市、全136区县、47所省内公办高校、32家重点公立医院、28家央国企及银行、3个免登录补漏源与16市公众号核查目录',
  minAppVersion: '1.0.0',
  sources: ALL_SOURCES,
  wechatDirectory: WECHAT_DIRECTORY,
};

const outDir = path.join(ROOT, 'resources');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'rules-bundle.json');
const forceOverwrite = process.argv.includes('--force');
if (fs.existsSync(outFile) && !forceOverwrite) {
  try {
    const existing = JSON.parse(fs.readFileSync(outFile, 'utf-8'));
    if (existing?.version && existing.version !== bundle.version) {
      console.error(
        `[build-rules-bundle] 拒绝覆盖更新版的规则库 (${existing.version} > 模板 ${bundle.version})。` +
          `\n本脚本仅用于初始化历史模板，请直接维护 resources/rules-bundle.json，或传 --force 强制覆盖。`
      );
      process.exit(1);
    }
  } catch {
    // fall through if corrupt
  }
}
fs.writeFileSync(outFile, JSON.stringify(bundle, null, 2), 'utf-8');

const byLayer = {};
for (const s of ALL_SOURCES) {
  byLayer[s.layer] = (byLayer[s.layer] || 0) + 1;
}
console.log(`Generated ${outFile}`);
console.log(`Total sources: ${ALL_SOURCES.length}, WeChat directory: ${WECHAT_DIRECTORY.length}`);
console.log('Breakdown by layer:', byLayer);
