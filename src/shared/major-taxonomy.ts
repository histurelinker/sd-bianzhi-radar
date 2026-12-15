import type { EducationLevel, MajorMatchKind } from './types';

/**
 * 教育部常见学科门类、一级专业类与具体专业对照库（纯本地离线、防误杀专用）
 * 覆盖山东省考、事业编统考、公立医院、高校与省属国企高频专业及常用统称别名。
 */

export interface MajorCategoryEntry {
  discipline: string;         // 学科门类，如 "工学"
  disciplineAliases: string[]; // 门类常见别名，如 ["理工类", "理工科", "工科"]
  category: string;           // 专业类，如 "计算机类"
  categoryAliases: string[];  // 专业类别名，如 ["计算机科学与技术类", "计算机及相关专业", "IT类"]
  majors: string[];           // 下属具体专业及常见简称
}

export const MAJOR_TAXONOMY: MajorCategoryEntry[] = [
  // ================= 工学 =================
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '计算机类',
    categoryAliases: [
      '计算机科学与技术类',
      '计算机及相关专业',
      '计算机专业',
      '信息技术类',
      '信息类',
      '软件工程类',
      '网络空间安全类',
      '大数据类',
      '人工智能类',
    ],
    majors: [
      '计算机科学与技术', '软件工程', '网络工程', '信息安全', '物联网工程',
      '数字媒体技术', '智能科学与技术', '空间信息与数字技术', '电子与计算机工程',
      '数据科学与大数据技术', '网络空间安全', '新媒体技术', '保密技术',
      '人工智能', '大数据技术', '计算机应用技术', '计算机网络技术', '软件技术',
      '云计算技术应用', '移动应用开发', '计算机', '电子信息',
    ],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '电子信息类',
    categoryAliases: ['电子信息科学与技术类', '信息与通信工程类', '通信类', '电子类', '电子科学与技术类', '信息技术类'],
    majors: [
      '电子信息工程', '电子科学与技术', '通信工程', '微电子科学与工程',
      '光电信息科学与工程', '信息工程', '广播电视工程', '水声工程',
      '电子封装技术', '集成电路设计与集成系统', '医学信息工程', '电磁场与无线技术',
      '电波传播与天线', '电子信息科学与技术', '电信工程及管理', '应用电子技术教育',
      '人工智能', '信息与通信工程', '电子信息', '现代通信技术', '物联网应用技术',
    ],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '自动化类',
    categoryAliases: ['控制科学与工程类', '自动控制类', '机电类'],
    majors: [
      '自动化', '轨道交通信号与控制', '机器人工程', '邮政工程',
      '核电技术与控制工程', '智能装备与系统', '工业智能', '控制科学与工程',
      '控制工程', '电气自动化技术', '机电一体化技术',
    ],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '电气类',
    categoryAliases: ['电气工程类', '电力类', '机电类'],
    majors: [
      '电气工程及其自动化', '智能电网信息工程', '光源与照明', '电气工程与智能控制',
      '电机电器智能化', '电缆工程', '能源互联网工程', '电气工程', '电力系统及其自动化',
      '供用电技术', '发电厂及电力系统',
    ],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '机械类',
    categoryAliases: ['机械工程类', '机电类', '装备制造类'],
    majors: [
      '机械工程', '机械设计制造及其自动化', '材料成型及控制工程', '机械电子工程',
      '工业设计', '过程装备与控制工程', '车辆工程', '汽车服务工程',
      '机械工艺技术', '微机电系统工程', '智能制造工程', '智能车辆工程',
      '新能源汽车工程', '机械制造及自动化', '数控技术', '模具设计与制造',
    ],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '土木类',
    categoryAliases: ['土木工程类', '土建类', '建筑工程类', '建筑土木类'],
    majors: [
      '土木工程', '建筑环境与能源应用工程', '给排水科学与工程', '建筑电气与智能化',
      '城市地下空间工程', '道路桥梁与渡河工程', '铁道工程', '智能建造',
      '土木水利', '结构工程', '岩土工程', '市政工程', '建筑工程技术',
      '道路与桥梁工程技术', '工程造价', '建设工程管理',
    ],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '建筑类',
    categoryAliases: ['建筑学类', '城乡规划类', '土建类'],
    majors: ['建筑学', '城乡规划', '风景园林', '历史建筑保护工程', '人居环境科学与技术', '城市设计'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '水利类',
    categoryAliases: ['水利工程类'],
    majors: ['水利水电工程', '水文与水资源工程', '港口航道与海岸工程', '水务工程', '水利科学与工程', '农业水利工程'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '测绘类',
    categoryAliases: ['测绘科学与技术类', '地理信息类'],
    majors: ['测绘工程', '遥感科学与技术', '导航工程', '地理国情监测', '地理空间信息工程', '工程测量技术'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '化工与制药类',
    categoryAliases: ['化学工程与技术类', '化工类', '制药类'],
    majors: [
      '化学工程与工艺', '制药工程', '资源循环科学与工程', '能源化学工程',
      '化学工程与工业生物工程', '化工安全工程', '涂料工程', '精细化工',
      '应用化工技术', '石油化工技术', '化学工程',
    ],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '材料类',
    categoryAliases: ['材料科学与工程类', '冶金类', '新材料类'],
    majors: [
      '材料科学与工程', '材料物理', '材料化学', '冶金工程', '金属材料工程',
      '无机非金属材料工程', '高分子材料与工程', '复合材料与工程', '粉体材料科学与工程',
      '宝石及材料工艺学', '焊接技术与工程', '功能材料', '纳米材料与技术', '新能源材料与器件',
    ],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '能源动力类',
    categoryAliases: ['动力工程及工程热物理类', '能源类'],
    majors: ['能源与动力工程', '能源与环境系统工程', '新能源科学与工程', '储能科学与工程', '热能与动力工程'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '交通运输类',
    categoryAliases: ['交通工程类', '铁道运输类'],
    majors: ['交通运输', '交通工程', '航海技术', '轮机工程', '飞行技术', '交通设备与控制工程', '轨道交通电气与控制', '铁道交通运营管理'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '环境科学与工程类',
    categoryAliases: ['环境类', '环保类'],
    majors: ['环境科学与工程', '环境工程', '环境科学', '环境生态工程', '环保设备工程', '资源环境科学', '水质科学与技术'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '食品科学与工程类',
    categoryAliases: ['食品类'],
    majors: ['食品科学与工程', '食品质量与安全', '粮食工程', '乳品工程', '酿酒工程', '葡萄与葡萄酒工程', '食品营养与检验教育', '烹饪与营养教育', '食品营养与健康'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '安全科学与工程类',
    categoryAliases: ['安全工程类', '应急管理类'],
    majors: ['安全工程', '应急技术与管理', '职业卫生工程', '安全科学与工程', '消防工程'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '矿业类',
    categoryAliases: ['地质矿业类', '采矿类', '地质类'],
    majors: ['采矿工程', '石油工程', '矿物加工工程', '油气储运工程', '矿物资源工程', '海洋油气工程', '地质工程', '勘查技术与工程', '资源勘查工程'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '生物医学工程类',
    categoryAliases: ['生物工程类'],
    majors: ['生物医学工程', '假肢矫形工程', '临床工程技术', '生物工程', '生物制药'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '仪器类',
    categoryAliases: ['仪器科学与技术类'],
    majors: ['测控技术与仪器', '精密仪器', '智能感知工程'],
  },
  {
    discipline: '工学',
    disciplineAliases: ['理工类', '理工科', '工科', '工学类', '工学门类'],
    category: '海洋工程类',
    categoryAliases: ['船舶与海洋工程类'],
    majors: ['船舶与海洋工程', '海洋工程与技术', '海洋资源开发技术', '海洋机器人'],
  },

  // ================= 经济学 =================
  {
    discipline: '经济学',
    disciplineAliases: ['经济类', '财经类', '经管类', '经济学类', '经济学门类'],
    category: '经济学类',
    categoryAliases: ['理论经济学类', '应用经济学类', '经济类', '财经类', '经管类'],
    majors: ['经济学', '经济统计学', '国民经济管理', '资源与环境经济学', '商务经济学', '能源经济', '劳动经济学', '经济工程', '数字经济', '区域经济学', '产业经济学'],
  },
  {
    discipline: '经济学',
    disciplineAliases: ['经济类', '财经类', '经管类', '经济学门类'],
    category: '财政学类',
    categoryAliases: ['财税类', '财经类', '财会类', '经管类'],
    majors: ['财政学', '税收学', '国际税收', '财税大数据应用'],
  },
  {
    discipline: '经济学',
    disciplineAliases: ['经济类', '财经类', '经管类', '经济学门类'],
    category: '金融学类',
    categoryAliases: ['金融类', '财经类', '经管类'],
    majors: ['金融学', '金融工程', '保险学', '投资学', '金融数学', '信用管理', '经济与金融', '精算学', '互联网金融', '金融科技', '金融服务与管理'],
  },
  {
    discipline: '经济学',
    disciplineAliases: ['经济类', '财经类', '经管类', '经济学门类'],
    category: '经济与贸易类',
    categoryAliases: ['国贸类', '贸易类', '财经类', '经管类'],
    majors: ['国际经济与贸易', '贸易经济', '国际商务', '跨境电子商务'],
  },

  // ================= 管理学 =================
  {
    discipline: '管理学',
    disciplineAliases: ['管理类', '经管类', '财经类', '管理学类', '管理学门类'],
    category: '工商管理类',
    categoryAliases: ['企业管理类', '商科类', '经管类', '管理类'],
    majors: [
      '工商管理', '市场营销', '国际商务', '人力资源管理',
      '物业管理', '文化产业管理', '劳动关系', '体育经济与管理',
      '市场营销教育', '工商企业管理', '企业管理', 'MBA',
    ],
  },
  {
    discipline: '管理学',
    disciplineAliases: ['管理类', '经管类', '财经类', '管理学类', '管理学门类'],
    category: '会计审计与财会类',
    categoryAliases: ['工商管理类', '财会类', '财务会计类', '会计类', '会计审计类', '财经类', '经管类'],
    majors: [
      '会计学', '财务管理', '审计学', '资产评估', '财务会计教育',
      '大数据与会计', '大数据与财务管理', '大数据与审计', '会计', '审计', 'MPAcc',
    ],
  },
  {
    discipline: '管理学',
    disciplineAliases: ['管理类', '经管类', '管理学门类'],
    category: '公共管理类',
    categoryAliases: ['行政管理类', '社保类', '管理类'],
    majors: [
      '公共事业管理', '行政管理', '劳动与社会保障', '土地资源管理', '城市管理',
      '海关管理', '交通管理', '海事管理', '公共关系学', '健康服务与管理',
      '海警后勤管理', '医疗产品管理', '医疗保险', '养老服务管理', '应急管理', '公共管理',
    ],
  },
  {
    discipline: '管理学',
    disciplineAliases: ['管理类', '经管类', '管理学门类'],
    category: '管理科学与工程类',
    categoryAliases: ['工程管理类', '信息管理类', '管理类'],
    majors: ['管理科学', '信息管理与信息系统', '工程管理', '房地产开发与管理', '工程造价', '保密管理', '邮政管理', '大数据管理与应用', '工程审计', '计算金融'],
  },
  {
    discipline: '管理学',
    disciplineAliases: ['管理类', '经管类', '管理学门类'],
    category: '物流管理与工程类',
    categoryAliases: ['物流类', '供应链类'],
    majors: ['物流管理', '物流工程', '采购管理', '供应链管理', '现代物流管理'],
  },
  {
    discipline: '管理学',
    disciplineAliases: ['管理类', '经管类', '管理学门类'],
    category: '电子商务类',
    categoryAliases: ['电商类'],
    majors: ['电子商务', '电子商务及法律', '跨境电子商务'],
  },
  {
    discipline: '管理学',
    disciplineAliases: ['管理类', '经管类', '管理学门类'],
    category: '旅游管理类',
    categoryAliases: ['旅游类', '文旅类'],
    majors: ['旅游管理', '酒店管理', '会展经济与管理', '旅游管理与服务教育'],
  },
  {
    discipline: '管理学',
    disciplineAliases: ['管理类', '经管类', '管理学门类'],
    category: '图书情报与档案管理类',
    categoryAliases: ['信息资源管理类', '图情档类', '档案类'],
    majors: ['图书馆学', '档案学', '信息资源管理', '图书情报'],
  },
  {
    discipline: '管理学',
    disciplineAliases: ['管理类', '经管类', '管理学门类'],
    category: '农业经济管理类',
    categoryAliases: ['农林经济管理类'],
    majors: ['农林经济管理', '农村区域发展'],
  },

  // ================= 法学 =================
  {
    discipline: '法学',
    disciplineAliases: ['法学类', '法律类', '政法类', '文史类', '法学门类'],
    category: '法学类',
    categoryAliases: ['法律类', '法律事务类', '政法类'],
    majors: ['法学', '知识产权', '监狱学', '信用风险管理与法律防控', '国际经贸规则', '司法警察学', '社区矫正', '纪检监察', '法律', '法律事务', '民商法学', '刑法学', '行政法学'],
  },
  {
    discipline: '法学',
    disciplineAliases: ['文史类', '政法类', '法学门类'],
    category: '政治学类',
    categoryAliases: ['政治类', '党建类'],
    majors: ['政治学与行政学', '国际政治', '外交学', '国际事务与国际关系', '政治学、经济学与哲学', '中共党史'],
  },
  {
    discipline: '法学',
    disciplineAliases: ['文史类', '法学门类'],
    category: '马克思主义理论类',
    categoryAliases: ['思政类', '马克思主义类', '党建类'],
    majors: ['科学社会主义', '中国共产党历史', '思想政治教育', '马克思主义理论', '党的建设'],
  },
  {
    discipline: '法学',
    disciplineAliases: ['文史类', '法学门类'],
    category: '社会学类',
    categoryAliases: ['社会工作类'],
    majors: ['社会学', '社会工作', '人类学', '女性学', '家政学', '老年学'],
  },
  {
    discipline: '法学',
    disciplineAliases: ['政法类', '法学门类'],
    category: '公安学类',
    categoryAliases: ['公安类', '警务类'],
    majors: ['治安学', '侦查学', '边防管理', '禁毒学', '警犬技术', '经济犯罪侦查', '边防指挥', '消防指挥', '警卫学', '公安情报学', '犯罪学', '公安管理学', '涉外警务', '国内安全保卫', '警务指挥与战术', '网络安全与执法'],
  },

  // ================= 文学 =================
  {
    discipline: '文学',
    disciplineAliases: ['文史类', '人文社科类', '中文类', '文学门类'],
    category: '中国语言文学类',
    categoryAliases: ['中文类', '汉语言文学类', '文秘类', '语言文学类', '语言文字类'],
    majors: [
      '汉语言文学', '汉语言', '汉语国际教育', '中国少数民族语言文学', '古典文献学',
      '应用语言学', '秘书学', '中国语言与文化', '中文', '文秘', '现代文秘', '国际中文教育',
    ],
  },
  {
    discipline: '文学',
    disciplineAliases: ['文史类', '人文社科类', '文学门类'],
    category: '新闻传播学类',
    categoryAliases: ['新闻类', '传媒类', '传播学类', '宣传类'],
    majors: [
      '新闻学', '广播电视学', '广告学', '传播学', '编辑出版学',
      '网络与新媒体', '数字出版', '时尚传播', '国际新闻与传播', '会展', '新闻与传播', '融媒体技术与运营',
    ],
  },
  {
    discipline: '文学',
    disciplineAliases: ['文史类', '人文社科类', '文学门类'],
    category: '外国语言文学类',
    categoryAliases: ['外语类', '英语类', '小语种类'],
    majors: ['英语', '俄语', '德语', '法语', '西班牙语', '阿拉伯语', '日语', '朝鲜语', '韩语', '翻译', '商务英语', '应用英语'],
  },

  // ================= 教育学 =================
  {
    discipline: '教育学',
    disciplineAliases: ['教育类', '师范类', '文史类', '教育学门类'],
    category: '教育学类',
    categoryAliases: ['师范类', '教师教育类', '教育类'],
    majors: [
      '教育学', '科学教育', '人文教育', '教育技术学', '艺术教育', '学前教育',
      '小学教育', '特殊教育', '华文教育', '教育康复学', '卫生教育', '认知科学与技术',
      '早期教育', '学科教学', '课程与教学论',
    ],
  },
  {
    discipline: '教育学',
    disciplineAliases: ['教育类', '体育类', '教育学门类'],
    category: '体育学类',
    categoryAliases: ['体育类'],
    majors: ['体育教育', '运动训练', '社会体育指导与管理', '武术与民族传统体育', '运动人体科学', '运动康复', '休闲体育', '体能训练', '冰雪运动', '足球运动'],
  },

  // ================= 理学 =================
  {
    discipline: '理学',
    disciplineAliases: ['理工类', '理工科', '理科', '理学类', '理学门类'],
    category: '数学类',
    categoryAliases: ['数学与应用数学类', '数理类'],
    majors: ['数学与应用数学', '信息与计算科学', '数理基础科学', '数据计算及应用', '数学', '应用数学'],
  },
  {
    discipline: '理学',
    disciplineAliases: ['理工类', '理工科', '理科', '理学类', '理学门类'],
    category: '统计学类',
    categoryAliases: ['统计类', '财经类', '数理统计类'],
    majors: ['统计学', '应用统计学', '应用统计', '经济统计学'],
  },
  {
    discipline: '理学',
    disciplineAliases: ['理工类', '理工科', '理科', '理学类', '理学门类'],
    category: '物理学类',
    categoryAliases: ['物理类', '数理类'],
    majors: ['物理学', '应用物理学', '核物理', '声学', '系统科学与工程'],
  },
  {
    discipline: '理学',
    disciplineAliases: ['理工类', '理工科', '理科', '理学类', '理学门类'],
    category: '化学类',
    categoryAliases: ['化学化工类'],
    majors: ['化学', '应用化学', '化学生物学', '分子科学与工程', '能源化学'],
  },
  {
    discipline: '理学',
    disciplineAliases: ['理工类', '理工科', '理科', '理学类', '理学门类'],
    category: '生物科学类',
    categoryAliases: ['生物类', '生命科学类'],
    majors: ['生物科学', '生物技术', '生物信息学', '生态学', '整合科学', '神经科学', '生物学'],
  },
  {
    discipline: '理学',
    disciplineAliases: ['理工类', '理工科', '理科', '理学类', '理学门类'],
    category: '地理科学类',
    categoryAliases: ['地理类', '地信类'],
    majors: ['地理科学', '自然地理与资源环境', '人文地理与城乡规划', '地理信息科学'],
  },
  {
    discipline: '理学',
    disciplineAliases: ['理工类', '教育类', '理学门类'],
    category: '心理学类',
    categoryAliases: ['心理类'],
    majors: ['心理学', '应用心理学', '应用心理'],
  },
  {
    discipline: '理学',
    disciplineAliases: ['理工类', '理科', '理学门类'],
    category: '海洋科学类',
    categoryAliases: ['海洋类'],
    majors: ['海洋科学', '海洋技术', '海洋资源与环境', '军事海洋学'],
  },

  // ================= 医学 =================
  {
    discipline: '医学',
    disciplineAliases: ['医药卫生类', '医疗卫生类', '医学类', '医学门类'],
    category: '临床医学类',
    categoryAliases: ['临床类', '医疗类', '临床医学'],
    majors: [
      '临床医学', '麻醉学', '医学影像学', '眼视光医学', '精神医学', '放射医学',
      '儿科学', '内科学', '外科学', '妇产科学', '神经病学', '肿瘤学', '急诊医学',
      '重症医学', '全科医学', '康复医学与理疗学', '皮肤病与性病学', '耳鼻咽喉科学', '眼科学',
    ],
  },
  {
    discipline: '医学',
    disciplineAliases: ['医药卫生类', '医疗卫生类', '医学门类'],
    category: '护理学类',
    categoryAliases: ['护理类', '护士类'],
    majors: ['护理学', '助产学', '护理', '助产'],
  },
  {
    discipline: '医学',
    disciplineAliases: ['医药卫生类', '医疗卫生类', '医学门类'],
    category: '公共卫生与预防医学类',
    categoryAliases: ['预防医学类', '公卫类'],
    majors: ['预防医学', '食品卫生与营养学', '妇幼保健医学', '卫生监督', '全球健康学', '公共卫生', '流行病与卫生统计学'],
  },
  {
    discipline: '医学',
    disciplineAliases: ['医药卫生类', '医疗卫生类', '医学门类'],
    category: '药学类',
    categoryAliases: ['药学', '医药类'],
    majors: ['药学', '药物制剂', '临床药学', '药事管理', '药物分析', '药物化学', '海洋药学', '制药工程'],
  },
  {
    discipline: '医学',
    disciplineAliases: ['医药卫生类', '医疗卫生类', '医学门类'],
    category: '中药学类',
    categoryAliases: ['中药类', '中医药类'],
    majors: ['中药学', '中药资源与开发', '中草药栽培与鉴定', '中药制药', '藏药学', '蒙药学'],
  },
  {
    discipline: '医学',
    disciplineAliases: ['医药卫生类', '医疗卫生类', '医学门类'],
    category: '医学技术类',
    categoryAliases: ['医技类', '检验影像类'],
    majors: ['医学检验技术', '医学实验技术', '医学影像技术', '眼视光学', '康复治疗学', '口腔医学技术', '卫生检验与检疫', '听力与言语康复学', '医学检验', '医学影像'],
  },
  {
    discipline: '医学',
    disciplineAliases: ['医药卫生类', '医疗卫生类', '医学门类'],
    category: '口腔医学类',
    categoryAliases: ['口腔类'],
    majors: ['口腔医学', '口腔基础医学', '口腔临床医学'],
  },
  {
    discipline: '医学',
    disciplineAliases: ['医药卫生类', '医疗卫生类', '医学门类'],
    category: '中医学类',
    categoryAliases: ['中医类', '中西医结合类'],
    majors: ['中医学', '针灸推拿学', '藏医学', '蒙医学', '中医康复学', '中医养生学', '中医儿科学', '中医骨伤科学', '中西医临床医学', '中西医结合'],
  },
  {
    discipline: '医学',
    disciplineAliases: ['医药卫生类', '医学门类'],
    category: '基础医学类',
    categoryAliases: ['法医学类'],
    majors: ['基础医学', '生物医学', '法医学'],
  },

  // ================= 农学 =================
  {
    discipline: '农学',
    disciplineAliases: ['农林类', '农业类', '涉农类', '农学门类'],
    category: '植物生产类',
    categoryAliases: ['农学类', '园艺类', '植保类', '农林类'],
    majors: ['农学', '园艺', '植物保护', '植物科学与技术', '种子科学与工程', '设施农业科学与工程', '茶学', '烟草', '应用生物科学', '农艺教育', '智慧农业'],
  },
  {
    discipline: '农学',
    disciplineAliases: ['农林类', '农业类', '涉农类', '农学门类'],
    category: '动物医学类',
    categoryAliases: ['兽医类', '畜牧兽医类', '动物生产类'],
    majors: ['动物医学', '动物药学', '动植物检疫', '实验动物学', '中兽医学', '动物科学', '畜牧兽医', '畜牧学', '兽医学'],
  },
  {
    discipline: '农学',
    disciplineAliases: ['农林类', '农业类', '农学门类'],
    category: '林学类',
    categoryAliases: ['园林类', '水产类', '农林类'],
    majors: ['林学', '园林', '森林保护', '经济林', '水产养殖学', '海洋渔业科学与技术', '水族科学与技术', '农业资源与环境', '水土保持与荒漠化防治', '草业科学'],
  },

  // ================= 艺术学 / 历史学 / 哲学 =================
  {
    discipline: '艺术学',
    disciplineAliases: ['艺术类', '艺术学门类'],
    category: '设计学类',
    categoryAliases: ['艺术设计类', '设计类', '美术设计类'],
    majors: ['艺术设计学', '视觉传达设计', '环境设计', '产品设计', '服装与服饰设计', '公共艺术', '工艺美术', '数字媒体艺术', '艺术与科技', '平面设计', '室内设计'],
  },
  {
    discipline: '艺术学',
    disciplineAliases: ['艺术类', '艺术学门类'],
    category: '音乐与舞蹈学类',
    categoryAliases: ['音乐类', '舞蹈类'],
    majors: ['音乐表演', '音乐学', '作曲与作曲技术理论', '舞蹈表演', '舞蹈学', '舞蹈编导', '舞蹈教育', '航空服务艺术与管理', '流行音乐', '音乐教育'],
  },
  {
    discipline: '艺术学',
    disciplineAliases: ['艺术类', '艺术学门类'],
    category: '美术学类',
    categoryAliases: ['美术类'],
    majors: ['美术学', '绘画', '雕塑', '摄影', '书法学', '中国画', '文物保护与修复', '美术教育'],
  },
  {
    discipline: '艺术学',
    disciplineAliases: ['艺术类', '传媒类', '艺术学门类'],
    category: '戏剧与影视学类',
    categoryAliases: ['播音主持类', '影视类'],
    majors: ['表演', '戏剧学', '电影学', '戏剧影视文学', '广播电视编导', '戏剧影视导演', '戏剧影视美术设计', '录音艺术', '播音与主持艺术', '动画', '影视摄影与制作'],
  },
  {
    discipline: '历史学',
    disciplineAliases: ['文史类', '人文社科类', '历史学门类'],
    category: '历史学类',
    categoryAliases: ['历史类', '文博类'],
    majors: ['历史学', '世界史', '考古学', '文物与博物馆学', '文物保护技术', '外国语言与外国历史'],
  },
  {
    discipline: '哲学',
    disciplineAliases: ['文史类', '人文社科类', '哲学门类'],
    category: '哲学类',
    categoryAliases: ['哲学'],
    majors: ['哲学', '逻辑学', '宗教学', '伦理学'],
  },
];

export interface ExpandedMajorProfile {
  rawMajors: string[];
  exactTerms: string[];
  categoryTerms: string[];
  disciplineTerms: string[];
  displayLabels: string[]; // 用于界面给用户看“已自动关联的大类”
  lawNonLawOnly?: boolean; // 区分 法律（非法学） vs 法律（法学）
}

const MAJOR_ALIAS_MAP: Record<string, string> = {
  MBA: '工商管理',
  EMBA: '工商管理',
  MPA: '公共管理',
  MPACC: '会计学',
  JM: '法律',
};

export function normalizeMajorToken(s: string): string {
  const upper = s.trim().toUpperCase();
  if (MAJOR_ALIAS_MAP[upper]) return MAJOR_ALIAS_MAP[upper];
  return s
    .replace(/[（(][^)）]{0,24}[)）]/g, '') // 去除专业代码或后缀括号如 (080902) / (师范)
    .replace(/[A-Za-z0-9.\-_]+/g, '')
    .replace(/\s+/g, '')
    .replace(/(?:及|等)?相关(?:专业|学科)?$/g, '')
    .replace(/(专业|方向)$/g, '')
    .trim();
}

/**
 * 将用户填写的 1~3 个专业名自动展开为：精确专业名 + 同类专业大类 + 所属学科门类（严格有向，防误交叉）
 */
export function expandUserMajors(rawMajors: string[]): ExpandedMajorProfile {
  const cleanInputs = rawMajors
    .flatMap((m) => m.split(/[、,，;；/|\s]+/))
    .map((m) => m.trim())
    .filter((m) => m.length >= 2);

  const exactSet = new Set<string>();
  const categorySet = new Set<string>();
  const disciplineSet = new Set<string>();
  const displaySet = new Set<string>();
  let lawNonLawOnly = false;

  for (const input of cleanInputs) {
    if (/法律[（(]非法学[)）]/.test(input)) {
      lawNonLawOnly = true;
    }
    const norm = normalizeMajorToken(input);
    if (!norm) continue;
    exactSet.add(norm);
    // 仅在安全条件下保留去“学”短称（防止 医学影像学 缩成 医学影像 后误匹配 医学影像技术，防止 药学 缩成 药）
    if (norm.length >= 3 && norm.endsWith('学') && !/(医学影像学|口腔医学|临床医学|中医学|预防医学|基础医学)/.test(norm)) {
      exactSet.add(norm.slice(0, -1));
    }

    for (const entry of MAJOR_TAXONOMY) {
      const hitMajor = entry.majors.some((m) => {
        const mn = normalizeMajorToken(m);
        if (!mn) return false;
        if (mn === norm) return true;
        // 严格防误匹配：中药学≠药学，医学影像技术≠医学影像学
        if (/(?:中药|中医学|中医)/.test(mn) !== /(?:中药|中医学|中医)/.test(norm)) return false;
        if (/技术$/.test(mn) !== /技术$/.test(norm)) return false;
        return (
          (norm.length >= 4 && mn.includes(norm)) ||
          (mn.length >= 4 && norm.includes(mn))
        );
      });
      const hitCategory =
        entry.category === norm ||
        entry.category.replace(/类$/, '') === norm ||
        entry.categoryAliases.some((a) => a === norm || a.replace(/类$/, '') === norm);

      if (hitMajor || hitCategory) {
        categorySet.add(entry.category);
        if (entry.category.length >= 4) {
          categorySet.add(entry.category.replace(/类$/, ''));
        }
        for (const alias of entry.categoryAliases) {
          categorySet.add(alias);
          // 仅对 >=4 字的专有类别名去“类”（如 计算机类 -> 计算机），严禁把“管理类/经济类”截成裸2字“管理/经济”误穿其他专业！
          if (alias.endsWith('类') && alias.length >= 4) {
            categorySet.add(alias.slice(0, -1));
          }
        }
        disciplineSet.add(entry.discipline);
        for (const da of entry.disciplineAliases) {
          disciplineSet.add(da);
        }
        displaySet.add(`${entry.category}（${entry.discipline}）`);
      }
    }
  }

  return {
    rawMajors: cleanInputs,
    exactTerms: [...exactSet],
    categoryTerms: [...categorySet],
    disciplineTerms: [...disciplineSet],
    displayLabels: [...displaySet],
    lawNonLawOnly,
  };
}

export interface MajorMatchOutcome {
  status: 'match' | 'uncertain' | 'mismatch';
  kind: MajorMatchKind;
  reason: string;
}

const UNLIMITED_MAJOR_RE =
  /(^|[^\u4e00-\u9fa5])(专业不限|不限专业|无专业限制|专业无限制|不限制专业|不限学科|不限|无要求|均可|所有专业|各专业)([^\u4e00-\u9fa5]|$)/;

const REFER_TABLE_RE = /(详见|见|按|参照).{0,8}(岗位表|职位表|附件|汇总表|需求表|计划表|目录)/;

const SPECIFIC_MAJOR_SIGNAL_RE =
  /(类|专业|学|工程|技术|管理|医学|护理|教育|师范|法律|法学|会计|财务|审计|金融|经济|中文|汉语|新闻|英语|数学|物理|化学|生物|地理|计算机|软件|网络|电子|通信|自动化|电气|机械|土木|建筑|水利|测绘|化工|材料|能源|交通|环境|食品|安全|临床|口腔|药学|中药|中医|检验|影像|康复|预防|农学|园艺|园林|林学|兽医|艺术|音乐|美术|舞蹈|体育|设计|播音|历史|哲学|心理|统计|物流|电商|旅游|档案|公安|思政|政法|机电|土建|文秘|财会|财经)/;

/**
 * 若岗位专业要求按学历分段（如 “本科：护理学；研究生：不限专业”），按候选人学历精确抽取对应段，避免本科被研究生段误放行
 */
export function selectMajorTextForEducation(
  rawRequirement: string,
  userEdu?: EducationLevel | '',
  majorByEducation?: { college?: string; bachelor?: string; master?: string; doctor?: string }
): string {
  if (majorByEducation && userEdu) {
    if (userEdu === 'doctor' && (majorByEducation.doctor || majorByEducation.master)) {
      return majorByEducation.doctor || majorByEducation.master || rawRequirement;
    }
    if (userEdu === 'master' && majorByEducation.master) {
      return majorByEducation.master;
    }
    if (userEdu === 'bachelor' && majorByEducation.bachelor) {
      return majorByEducation.bachelor;
    }
    if (userEdu === 'college' && majorByEducation.college) {
      return majorByEducation.college;
    }
  }

  const s = (rawRequirement || '').trim();
  if (!s || !userEdu) return s;

  const markerRe = /(大专|专科|本科|大学本科|硕士|硕士研究生|研究生|博士|博士研究生)\s*(?:专业)?\s*[：:]/g;
  const matches = [...s.matchAll(markerRe)];
  if (matches.length === 0) return s;

  const branches: Partial<Record<EducationLevel, string>> = {};
  for (let i = 0; i < matches.length; i++) {
    const label = matches[i][1];
    const start = (matches[i].index || 0) + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index || s.length : s.length;
    const seg = s.slice(start, end).replace(/^[；;、,，\s]+|[；;、,，\s]+$/g, '').trim();
    if (!seg) continue;
    if (/博士/.test(label)) branches.doctor = seg;
    else if (/硕士|研究生/.test(label)) branches.master = seg;
    else if (/本科/.test(label)) branches.bachelor = seg;
    else if (/大专|专科/.test(label)) branches.college = seg;
  }

  if (userEdu === 'doctor') return branches.doctor || branches.master || s;
  if (userEdu === 'master') return branches.master || branches.bachelor || s;
  if (userEdu === 'bachelor') return branches.bachelor || s;
  if (userEdu === 'college') return branches.college || s;
  return s;
}

/**
 * 判断一条岗位或公告的“专业要求原文”是否与用户所学专业匹配（带严格结构化证据 kind、括号排除、学历分支与防空单元格误绿）
 */
export function matchMajorRequirement(
  requirementText: string,
  expanded: ExpandedMajorProfile,
  isFromPositionTable = false,
  userEdu?: EducationLevel | '',
  majorByEducation?: { college?: string; bachelor?: string; master?: string; doctor?: string }
): MajorMatchOutcome {
  if (!expanded.rawMajors.length) {
    return { status: 'uncertain', kind: 'unknown', reason: '你尚未填写所学专业' };
  }

  const selected = selectMajorTextForEducation(requirementText, userEdu, majorByEducation);
  const clean = (selected || '').replace(/\s+/g, ' ').trim();
  // 铁律：岗位表专业列空白或占位符一律返回 unknown（待核对），严禁冒充“不限专业”判绿！
  if (!clean || /^[-—/\\无\s]+$/.test(clean)) {
    return {
      status: 'uncertain',
      kind: 'unknown',
      reason: isFromPositionTable ? '岗位表未写明专业要求，建议核对原文' : '正文未写明专业要求，请查看岗位表',
    };
  }

  // 1. 先检查括号排除条款，如“工商管理类（不含工商管理）”“法学类（法律非法学除外）”
  const exclMatches = [
    ...clean.matchAll(/[（(]\s*(?:不含|不包括|除去|不含以下|仅限非)([^)）]{2,40})[)）]/g),
    ...clean.matchAll(/[（(]\s*([^)）]{2,30}?)(?:除外|不招)[)）]/g),
  ];
  for (const em of exclMatches) {
    const excludedSeg = em[1] || '';
    const exclTokens = excludedSeg
      .split(/[、,，;；/|\s]+/)
      .map((t) => normalizeMajorToken(t))
      .filter((t) => t.length >= 2);
    for (const exact of expanded.exactTerms) {
      if (exclTokens.some((et) => et === exact)) {
        return {
          status: 'mismatch',
          kind: 'conflict',
          reason: `岗位明确排除「${exact}」专业`,
        };
      }
    }
  }

  // 2. 区分 法律（非法学） vs 法律（法学）
  if (expanded.lawNonLawOnly && /法律[（(]法学[)）]/.test(clean) && !/法律[（(]非法学[)）]|法学类|法律硕士/.test(clean)) {
    return {
      status: 'mismatch',
      kind: 'conflict',
      reason: '岗位限法律（法学），不含法律（非法学）',
    };
  }

  // 3. 明确写明“专业不限”
  const cleanWithoutExcl = clean.replace(/[（(][^()（）]{0,40}(?:不含|除外)[^()（）]{0,40}[)）]/g, '');
  if (UNLIMITED_MAJOR_RE.test(cleanWithoutExcl)) {
    return { status: 'match', kind: 'unlimited', reason: '明确注明专业不限' };
  }

  if (REFER_TABLE_RE.test(cleanWithoutExcl) && cleanWithoutExcl.length < 36) {
    return { status: 'uncertain', kind: 'unknown', reason: '专业要求写在附件岗位表中' };
  }

  // 拆分为独立片段：严禁按“与/及/和”切分（会拆碎“交通运输规划与管理”“计算机科学与技术”“海洋经济与管理”等教育部标准专业名！）
  const rawTokens = cleanWithoutExcl
    .split(/[、,，;；。\n\r/|]+|以及|或者|或/)
    .map((t) => normalizeMajorToken(t))
    .filter((t) => t.length >= 2);

  // 4. 精确匹配用户具体专业（严格边界：token 不以“类”结尾，且防 中药学/药学、医学影像技术/医学影像学 误穿）
  for (const exact of expanded.exactTerms) {
    const exactHit = rawTokens.some((tk) => {
      if (tk.endsWith('类') || tk.endsWith('门类')) return false;
      if (tk === exact) return true;
      // 防 中药学 命中 药学、医学影像技术 命中 医学影像学
      if (/(?:中药|中医)/.test(tk) !== /(?:中药|中医)/.test(exact)) return false;
      if (/技术$/.test(tk) !== /技术$/.test(exact)) return false;
      return false;
    });
    if (exactHit) {
      return { status: 'match', kind: 'exact', reason: `直接命中专业「${exact}」` };
    }
  }

  // 5. 专业大类匹配（如“计算机类”“工商管理类”“会计类”）
  for (const cat of expanded.categoryTerms) {
    if (cat.length < 2) continue;
    const catCore = cat.replace(/类$/, '');
    const catPattern = new RegExp(
      `(?:^|[、,，;；\\s(（/])${catCore}(?:类|及相关专业|相关专业|门类|方向)(?:$|[、,，;；\\s)）/|])`
    );
    const tokenHit = rawTokens.some(
      (tk) =>
        tk === cat ||
        tk === `${catCore}类` ||
        tk === `${catCore}相关` ||
        tk === `${catCore}专业`
    );
    if (catPattern.test(cleanWithoutExcl) || tokenHit) {
      return {
        status: 'match',
        kind: 'category',
        reason: `符合大类「${catCore}类」`,
      };
    }
  }

  // 6. 学科门类放宽匹配（如“工学门类”“理工类”“经管类”“医药卫生类”）
  for (const disc of expanded.disciplineTerms) {
    if (disc.length < 2) continue;
    const discCore = disc.replace(/(?:门类|类)$/, '');
    const isBroadToken = rawTokens.some(
      (tk) => tk === disc || tk === `${discCore}类` || tk === `${discCore}门类` || tk === `${discCore}科`
    );
    const broadRe = new RegExp(
      `(?:^|[、,，;；\\s(（])${discCore}(?:门类|类|科|专业|及相关)?(?:$|[、,，;；\\s)）])`
    );
    if (isBroadToken || broadRe.test(cleanWithoutExcl)) {
      return { status: 'match', kind: 'discipline', reason: `符合学科门类「${disc}」` };
    }
  }

  // 7. 没命中时，确认原文确实明确列出了其他具体专业才判 conflict；否则保守标 unknown 防误杀
  if (
    (/相关专业$/.test(cleanWithoutExcl) && cleanWithoutExcl.length <= 8) ||
    /符合岗位|满足岗位|与岗位相符|详见/.test(cleanWithoutExcl)
  ) {
    return {
      status: 'uncertain',
      kind: 'unknown',
      reason: `专业表述较宽泛（${cleanWithoutExcl.slice(0, 22)}），建议人工核对`,
    };
  }

  if (SPECIFIC_MAJOR_SIGNAL_RE.test(cleanWithoutExcl) && (isFromPositionTable || rawTokens.length > 0)) {
    const shortReq = cleanWithoutExcl.length > 26 ? `${cleanWithoutExcl.slice(0, 26)}…` : cleanWithoutExcl;
    return { status: 'mismatch', kind: 'conflict', reason: `要求专业「${shortReq}」` };
  }

  return { status: 'uncertain', kind: 'unknown', reason: '专业要求未完全识别，建议核对原文' };
}
