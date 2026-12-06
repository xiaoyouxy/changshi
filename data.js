// 示例题库：原型用，共 27 题，均为自编常识题。
// type: single 单选（answer 为选项下标）/ judge 判断（answer 为 true/false）/ fill 填空（answer 为可接受答案数组）
// mark: 需要特别说明的题。kind: updated 法规/数据更新 · fixed 已修订（常见误传）· disputed 存疑
window.BOOKS = [
  { id: 'law', name: '法律常识', desc: '宪法、民法典、刑法、公司法' },
  { id: 'pol', name: '政治经济', desc: '国家机构与经济指标' },
  { id: 'his', name: '历史人文', desc: '史学、典籍、文学艺术' },
  { id: 'geo', name: '地理科技', desc: '自然地理与科技常识' },
];

window.QUESTIONS = [
  // 法律常识
  {
    id: 'law-1', book: 'law', type: 'judge',
    q: '我国现行宪法于 1982 年通过，至今共经历了五次修正。',
    answer: true,
    explain: '五次修正分别在 1988、1993、1999、2004、2018 年。',
  },
  {
    id: 'law-2', book: 'law', type: 'single',
    q: '根据《刑法》，已满（　）周岁不满十四周岁的人，犯故意杀人罪致人死亡、情节恶劣，经最高人民检察院核准追诉的，应当负刑事责任。',
    options: ['十', '十二', '十三', '十六'],
    answer: 1,
    explain: '这是刑事责任年龄在特定情形下的例外规定。',
    mark: {
      kind: 'updated',
      note: '《刑法修正案（十一）》将特定情形下的刑事责任年龄下调至十二周岁。部分旧资料仍写“未满十四周岁一律不负刑事责任”。',
      basis: '《刑法》第十七条，2021 年 3 月 1 日起施行',
    },
  },
  {
    id: 'law-3', book: 'law', type: 'single',
    q: '根据《民法典》，（　）周岁以上的未成年人为限制民事行为能力人。',
    options: ['六', '八', '十', '十二'],
    answer: 1,
    explain: '不满八周岁的未成年人为无民事行为能力人。',
    mark: {
      kind: 'updated',
      note: '《民法通则》规定为十周岁，《民法总则》起下调为八周岁，《民法典》沿用。',
      basis: '《民法典》第十九条、第二十条',
    },
  },
  {
    id: 'law-4', book: 'law', type: 'judge',
    q: '《民法典》施行后，《婚姻法》《合同法》《物权法》等法律同时废止。',
    answer: true,
    explain: '同时废止的还有《继承法》《民法通则》《收养法》《担保法》《侵权责任法》《民法总则》。',
    mark: {
      kind: 'updated',
      note: '旧题中引用《婚姻法》《合同法》条文的，应改为《民法典》对应条文。',
      basis: '《民法典》第一千二百六十条',
    },
  },
  {
    id: 'law-5', book: 'law', type: 'single',
    q: '2023 年修订的《公司法》规定，有限责任公司全体股东认缴的出资额，应当自公司成立之日起（　）年内缴足。',
    options: ['二', '三', '五', '十'],
    answer: 2,
    explain: '新法对认缴期限设了上限，改变了此前不设期限的做法。',
    mark: {
      kind: 'updated',
      note: '修订前的《公司法》对有限责任公司的认缴期限没有法定上限。',
      basis: '《公司法》（2023 年修订）第四十七条，2024 年 7 月 1 日起施行',
    },
  },
  {
    id: 'law-6', book: 'law', type: 'fill',
    q: '《民法典》自（　）年 1 月 1 日起施行。',
    answer: ['2021'],
    explain: '《民法典》于 2020 年 5 月 28 日通过，2021 年 1 月 1 日起施行。',
  },
  {
    id: 'law-7', book: 'law', type: 'fill',
    q: '我国法定婚龄，男不得早于（　）周岁。',
    answer: ['22', '二十二'],
    explain: '男不得早于二十二周岁，女不得早于二十周岁（《民法典》第一千零四十七条）。',
  },

  // 政治经济
  {
    id: 'pol-1', book: 'pol', type: 'single',
    q: '我国的根本政治制度是',
    options: ['人民代表大会制度', '中国共产党领导的多党合作和政治协商制度', '民族区域自治制度', '基层群众自治制度'],
    answer: 0,
    explain: '后三项属于基本政治制度。',
  },
  {
    id: 'pol-2', book: 'pol', type: 'judge',
    q: '全国人民代表大会每届任期五年。',
    answer: true,
    explain: '《宪法》第六十条。',
  },
  {
    id: 'pol-3', book: 'pol', type: 'single',
    q: '国家监察委员会是根据哪一年的宪法修正案设立的？',
    options: ['2004 年', '2012 年', '2018 年', '2023 年'],
    answer: 2,
    explain: '2018 年宪法修正案在第三章增设“监察委员会”一节。',
  },
  {
    id: 'pol-4', book: 'pol', type: 'judge',
    q: '国务院是我国的最高国家权力机关。',
    answer: false,
    explain: '最高国家权力机关是全国人民代表大会；国务院是最高国家行政机关。',
  },
  {
    id: 'pol-5', book: 'pol', type: 'single',
    q: '衡量居民生活消费品和服务价格变动、常用来观察通货膨胀程度的指标是',
    options: ['国内生产总值（GDP）', '居民消费价格指数（CPI）', '采购经理指数（PMI）', '基尼系数'],
    answer: 1,
    explain: 'PMI 反映经济景气程度，基尼系数反映收入差距。',
  },
  {
    id: 'pol-6', book: 'pol', type: 'fill',
    q: '中华人民共和国的国家机构实行（　）原则。',
    answer: ['民主集中制'],
    explain: '《宪法》第三条。',
  },

  // 历史人文
  {
    id: 'his-1', book: 'his', type: 'single',
    q: '我国第一部纪传体通史是',
    options: ['《史记》', '《汉书》', '《资治通鉴》', '《春秋》'],
    answer: 0,
    explain: '《汉书》是第一部纪传体断代史，《资治通鉴》是编年体通史。',
  },
  {
    id: 'his-2', book: 'his', type: 'judge',
    q: '张衡发明的候风地动仪可以测定地震发生的方位。',
    answer: true,
    explain: '按史书记载和教材通行说法作答。',
    mark: {
      kind: 'disputed',
      note: '《后汉书》记载地动仪能指示地震方向，但原物失传。1951 年王振铎的复原模型能否实际工作，学界有争议。考试一般按教材说法判“对”。',
      basis: '《后汉书·张衡传》',
    },
  },
  {
    id: 'his-3', book: 'his', type: 'judge',
    q: '在月球上用肉眼可以看到万里长城。',
    answer: false,
    explain: '月球距地球约 38 万公里，肉眼无法分辨长城这样窄的建筑。',
    mark: {
      kind: 'fixed',
      note: '常见误传。即使在近地轨道，肉眼也很难直接辨认长城。',
      basis: '航天员杨利伟 2003 年返回后的公开表述',
    },
  },
  {
    id: 'his-4', book: 'his', type: 'single',
    q: '《清明上河图》描绘的是哪座城市的风貌？',
    options: ['北宋都城东京（汴京）', '南宋都城临安', '唐代都城长安', '明代都城北京'],
    answer: 0,
    explain: '作者为北宋张择端，描绘的是东京（今河南开封）。',
    mark: {
      kind: 'fixed',
      note: '常见混淆：不是南宋临安（今杭州）。',
      basis: '故宫博物院藏品说明',
    },
  },
  {
    id: 'his-5', book: 'his', type: 'fill',
    q: '“学而时习之，不亦说乎”出自（　）。',
    answer: ['论语'],
    explain: '出自《论语·学而》。',
  },
  {
    id: 'his-6', book: 'his', type: 'single',
    q: '被后世称为“诗圣”的是',
    options: ['李白', '杜甫', '白居易', '王维'],
    answer: 1,
    explain: '李白称“诗仙”，王维称“诗佛”。',
  },
  {
    id: 'his-7', book: 'his', type: 'single',
    q: '郑和下西洋发生在哪个朝代？',
    options: ['宋', '元', '明', '清'],
    answer: 2,
    explain: '明成祖永乐三年（1405 年）首次出航，至宣德年间共七次。',
  },

  // 地理科技
  {
    id: 'geo-1', book: 'geo', type: 'single',
    q: '2020 年中尼两国联合公布的珠穆朗玛峰最新高程为（　）米。',
    options: ['8844.43', '8848.13', '8848.86', '8850.00'],
    answer: 2,
    explain: '8848.86 米为雪面高程。',
    mark: {
      kind: 'updated',
      note: '2005 年公布的 8844.43 米为岩面高程，旧资料多用此数。',
      basis: '2020 年 12 月 8 日中尼联合公布',
    },
  },
  {
    id: 'geo-2', book: 'geo', type: 'judge',
    q: '二十四节气已被列入联合国教科文组织人类非物质文化遗产代表作名录。',
    answer: true,
    explain: '2016 年 11 月列入。',
  },
  {
    id: 'geo-3', book: 'geo', type: 'single',
    q: '我国自主建造的空间站被命名为',
    options: ['天宫', '天和', '神舟', '天舟'],
    answer: 0,
    explain: '天和是核心舱，神舟是载人飞船，天舟是货运飞船。',
  },
  {
    id: 'geo-4', book: 'geo', type: 'judge',
    q: '光年是时间单位。',
    answer: false,
    explain: '光年是长度单位，指光在真空中一年传播的距离。',
  },
  {
    id: 'geo-5', book: 'geo', type: 'fill',
    q: '人体最大的器官是（　）。',
    answer: ['皮肤'],
    explain: '成人皮肤面积约 1.5～2 平方米。',
  },
  {
    id: 'geo-6', book: 'geo', type: 'single',
    q: '下列气体中，造成温室效应的最主要人为排放气体是',
    options: ['氧气', '氮气', '二氧化碳', '氩气'],
    answer: 2,
    explain: '甲烷、氧化亚氮等也是温室气体，但二氧化碳排放量最大。',
  },
  {
    id: 'geo-7', book: 'geo', type: 'judge',
    q: '我国最长的河流是黄河。',
    answer: false,
    explain: '最长的是长江，全长约 6300 公里；黄河约 5464 公里，居第二。',
  },
];
