import re
from collections import Counter
from pathlib import Path

from common import (
    ALL_PAID_BOOK_IDS,
    BOOK_BY_ID,
    DANGLING_CHOICE_RE,
    DISCIPLINE_IDS,
    OPTION_REF_RE,
    PIPELINE_DIR,
    RAW_SEPARATOR_RE,
    normalize_stem,
    read_json,
    read_jsonl,
    write_json,
)

CACHE_FILENAME = "03_mcq_cache.jsonl"

DEFAULT_BOOK_QUOTAS = {
    "trial": 120,
    "law": 150,
    "pol_eco": 110,
    "history_culture": 160,
    "geo_env": 130,
    "sci_tech": 130,
    "life_pedia": 0,
}

TRIAL_PER_DISCIPLINE = {
    "law": 26,
    "pol_eco": 22,
    "history_culture": 26,
    "geo_env": 23,
    "sci_tech": 23,
}

DISCIPLINE_RULES: dict[str, list[tuple[re.Pattern, int]]] = {
    "law": [
        (re.compile(r"《[^》]*(?:(?<!兵)法|法典|法全书|宪法大纲|条例|办法|通则|暂行规定|实施细则|公约)》"), 6),
        (re.compile(r"(宪法|民法典|民法通则|刑法|公司法|合同法|劳动法|劳动合同|行政法|行政处罚|行政诉讼|行政复议|刑事诉讼|民事诉讼|专利法|著作权法|商标法|破产法|票据法|保险法|证券法|婚姻法|继承法|担保法|物权法|反不正当竞争法|反垄断法|消费者权益保护法|治安管理处罚|产品质量法|环境保护法|环保法|教育法|收养法|国籍法|仲裁法|国家赔偿法|律师法|税法|老年人权益保障法)"), 6),
        (re.compile(r"(法院|检察院|公安机关|司法厅|司法部|司法|检察|法医|律政司|律师事务所|法官|律师|公证|仲裁|诉讼|起诉|原告|被告|辩护|公诉|自诉|审判|判决|裁定|判例|犯罪|共同犯罪|共犯|论处|正当防卫|紧急避险|拘传|取保候审|监视居住|逮捕|拘留|拘役|有期徒刑|无期徒刑|死刑|缓刑|假释|减刑|罚金|罚款|剥夺政治权利|刑事责任|民事责任|国家赔偿|法律约束力|法律效力|法律规定|违法|合法|违规|侵权|违约|走私|贪污|受贿|诈骗|盗窃|抢劫|敲诈)"), 5),
        (re.compile(r"(知识产权|著作权|版权|专利权|商标|工业产权|遗产|遗嘱|法定继承|收养子女|收养|法定婚龄|离婚|结婚登记|婚姻登记|遗弃|抚养费|诉讼费|夫妻共同财产|监护|赡养|抚养|债权|债务|抵押|质押|留置|定金|违约金|试用期|工伤|解除合同|股份有限公司|有限责任公司|合伙企业|合伙人|中外合资|中外合营|法人|法定代表人|股东|发起人|注册资本|公司章程|分公司|税务|土地使用税|所得税|增值税|营业税|印花税|产权证|房产证|过户手续|营业执照|工商执照|有奖销售|消费者|经营者|双重国籍|丧失.*国籍|国籍|护照|签证|强制戒毒|国际公约|空中犯罪|负全部责任|工作时间|立法|执法|守法|法规|规章|坐牢|罪犯)"), 4),
        (re.compile(r"(条例|规定|条款|权利|义务|赔偿|保修|退换货|承租|出租|赠与|拍卖|佣金|支票|汇票|本票|保险人|投保人|受益人|法律|法制|法学|监狱|刑罚|判刑|量刑|自首|累犯|资质证书|房地产开发企业|合同|破产)"), 2),
    ],
    "pol_eco": [
        (re.compile(r"(全国人大|人民代表大会|政协|国务院|中央军委|监察委|特别行政区|民族区域自治|社会主义|中国共产党|党史|中共一大|党代会|两会|十一届三中全会|遵义会议|瓦窑堡|洛川会议|古田会议|八七会议|长征|红军|八路军|新四军|解放军|军衔|元帅|大将|解放战争|抗日战争|抗战|三大战役|辽沈战役|淮海战役|平津战役|渡江战役|抗美援朝|南昌起义|秋收起义|百团大战|西安事变|重庆谈判|建国|开国大典|和平共处五项原则|五项原则|可持续发展|竞争力|联合国宪章|联合国秘书处|联合国|安理会|世贸组织|WTO|APEC|IMF|OPEC|世界银行|世行|亚投行|欧盟|东盟|非盟|北约|G20|金砖|红十字会|世界卫生组织|教科文组织|外交|建交|大使馆|领事馆|外交豁免|公务员|文官制|国家元首|无产阶级|巴黎公社)"), 5),
        (re.compile(r"(GDP|GNP|CPI|PPI|国内生产总值|国民生产总值|恩格尔系数|基尼系数|通货膨胀|通货紧缩|通胀|通缩|货币政策|财政政策|央行|中央银行|人民银行|商业银行|政策性银行|利率|汇率|关税|海关|顺差|逆差|外汇储备|外汇|人民币|国际收支|国债|国库券|股票|股市|债券|基金|期货|期权|证券公司|市场经济|买方市场|卖方市场|供大于求|供不应求|宏观调控|机会成本|边际效用|边际成本|规模经济|比较优势|需求弹性|帕累托|公共物品|外部性|信息不对称|市场失灵|看不见的手|凯恩斯|亚当·斯密|垄断|寡头|完全竞争|上市公司|证券交易所|财政赤字|转移支付|反倾销|最惠国待遇|布雷顿森林|金本位|本位币|经济特区|保税区|自贸区|国有企业|民营企业|股份制|仓储超市|社会保险|财产保险|信用证)"), 5),
        (re.compile(r"(国旗|国徽|国歌|中国.*国庆|国庆|国家主席|国务院总理|总理|人民政府|政府|行政区|行政机关|预算|税收|纳税人|税率|契税|财政|金融|银行|货币|纸币|现钞|支票|汇票|信用卡|储蓄|贷款|利息|欧元|美元|英镑|日元|外贸|出口|进口|贸易|经济|消费|价格|物价|资本|投资|产业|商业|超市|市场|企业|工厂|公司|破产|上市|保险|航空公司|高速公路|铁路|小康|改革开放|一国两制|马克思主义|毛泽东|邓小平|周恩来|陈毅|朱德|彭德怀|主权|领土|内政|政体|国体|联邦制|议会|内阁|总统|首相|执政党|统一战线|实事求是)"), 3),
    ],
    "history_culture": [
        (re.compile(r"(商朝|周朝|西周|东周|春秋|战国|秦朝|汉朝|西汉|东汉|三国|晋朝|西晋|东晋|南北朝|隋朝|唐朝|盛唐|五代|宋朝|北宋|南宋|辽朝|辽代|金朝|金代|西夏|元朝|明朝|清朝|晚清|民国|夏朝|建安|二战|一战|帝国|王朝|皇帝|宰相|丞相|太监|诸侯|甲骨文|甲骨|青铜器|丝绸之路|科举|乡试|会试|殿试|状元|榜眼|探花|进士|举人|秀才|变法|初税亩|井田制|分封制|郡县制|三省六部|起义|维新|洋务运动|鸦片战争|甲午战争|八国联军|北伐战争|辛亥革命|五四运动|文艺复兴|工业革命|启蒙运动|法国大革命|美国独立战争|明治维新|十月革命|新航路|四大发明|西欧|农奴|中世纪|古罗马|古希腊|古埃及|古巴比伦|郑和下西洋|玄奘|鉴真|张骞|成吉思汗|秦始皇|汉武帝|唐太宗|武则天|康熙|乾隆|林则徐|孙中山|岳飞|文天祥|戚继光|郑成功|拿破仑|管仲|黄遵宪|白求恩|诺贝尔文学奖|茅盾文学奖)"), 5),
        (re.compile(r"(《(?![^》]*(?:(?<!兵)法|法典|法全书|宪法大纲|条例|条约|宪章|办法|公约|通则|准则|规定|细则|协定|纲要|白皮书)》)[^》]+》|大合唱|交响曲|交响|圆舞曲|乐章|民歌|作曲|诗词|绝句|律诗|词牌|对联|楹联|古文|文言|篆书|隶书|楷书|行书|草书|诗经|楚辞|汉赋|唐诗|宋词|元曲|史记|资治通鉴|二十四史|四书|五经|红楼梦|三国演义|水浒传|西游记|儒林外史|聊斋志异|论语|道德经|孙子兵法|本草纲目|天工开物|齐民要术|梦溪笔谈|水经注|兰亭序|清明上河图|永乐大典|富春山居图|蒙娜丽莎|最后的晚餐|景泰蓝|刺绣|皮影|大雁塔|兵马|陵墓|古迹)"), 5),
        (re.compile(r"(孔子|孟子|老子|庄子|韩非子|墨子|荀子|屈原|司马迁|李白|杜甫|白居易|王维|苏轼|苏东坡|辛弃疾|李清照|陆游|陶渊明|韩愈|柳宗元|欧阳修|王安石|关汉卿|曹雪芹|鲁迅|郭沫若|茅盾|巴金|老舍|朱自清|莎士比亚|雨果|托尔斯泰|巴尔扎克|歌德|贝多芬|莫扎特|肖邦|施特劳斯|达·芬奇|毕加索|梵高|米开朗基罗|张大千|齐白石|徐悲鸿)"), 4),
        (re.compile(r"(成语|典故|诗句|谜语|歇后语|俗语|谚语|名言|格言|汉字|姓氏|郡望|作者|作家|诗人|文学|小说|散文|戏剧|戏曲|京剧|昆曲|越剧|黄梅戏|秦腔|评剧|豫剧|川剧|粤剧|相声|评书|曲艺|电影|影片|导演|电影节|歌曲|乐队|书法|绘画|雕塑|陶瓷|彩瓷|青花瓷|唐三彩|素三彩|紫砂壶|剪纸|文房四宝|乐器|古琴|琵琶|二胡|笛子|编钟|钢琴|小提琴|唢呐|古筝|礼仪|鞠躬|叩拜|拜年|民俗|习俗|风俗|节日|春节|元宵|清明|端午|中秋|重阳|腊八|七夕|除夕|笄礼|冠礼|弱冠|而立|不惑|花甲|古稀|耄耋|期颐|弄璋|弄瓦|驸马|六书|别称|雅称|俗称|别号|谥号|双姓|复姓|佛教|道教|儒家|墨家|法家|道家|神话|传说|哲学|建筑|寺庙|佛塔|故宫|长城|敦煌|莫高窟|兵马俑|仰韶|半坡|河姆渡|良渚|三星堆|殷墟|石窟|遗址|文物|围棋|象棋|蹴鞠|图腾|古代|近代|现代)"), 3),
    ],
    "geo_env": [
        (re.compile(r"(长江|黄河|珠江|淮河|松花江|黑龙江|雅鲁藏布江|澜沧江|怒江|塔里木河|京杭大运河|苏伊士运河|巴拿马运河|尼罗河|亚马孙河|亚马逊河|密西西比河|多瑙河|莱茵河|伏尔加河|洞庭湖|鄱阳湖|青海湖|太湖|贝加尔湖|里海|死海|红海|黑海|地中海|青藏高原|黄土高原|云贵高原|内蒙古高原|塔里木盆地|准噶尔盆地|柴达木盆地|四川盆地|吐鲁番盆地|吐鲁番|东北平原|华北平原|长江中下游平原|珠穆朗玛峰|喜马拉雅|安第斯|阿尔卑斯|秦岭|太行山|昆仑山|天山|祁连山|大兴安岭|横断山|五岳|泰山|华山|衡山|恒山|嵩山|黄山|庐山|峨眉山|武夷山|长白山|神农架|都江堰|三峡|大峡谷|南水北调|西气东输|青藏铁路|撒哈拉|塔克拉玛干|威尼斯|天安门广场|磷土矿)"), 5),
        (re.compile(r"(经线|纬线|经度|纬度|赤道|回归线|极圈|本初子午线|时区|时差|日界线|公转|自转|近日点|远日点|二十四节气|节气|立春|雨水|惊蛰|春分|谷雨|立夏|小满|芒种|夏至|小暑|大暑|立秋|处暑|白露|秋分|寒露|霜降|立冬|小雪|大雪|冬至|小寒|大寒|季风|台风|龙卷风|寒潮|梅雨|冰雹|积雨云|雷电|厄尔尼诺|拉尼娜|大气层|对流层|平流层|臭氧层|臭氧空洞|温室效应|酸雨|沙尘暴|泥石流|海啸|地震|震级|烈度|板块|火山|洋流|潮汐|喀斯特|丹霞|雅丹|冰川|峡谷|瀑布|沙漠|戈壁|海峡|海湾|运河|半岛|群岛|极光|极昼|极夜)"), 5),
        (re.compile(r"(太阳系|地球|太阳|月亮|星球|行星|恒星|卫星|彗星|哈雷彗星|陨石|星系|银河系|黑洞|流星雨|水星|金星|火星|木星|土星|天王星|海王星|月球|日食|月食|光年|天文|星座|猎户座|北斗七星|北极星|农历|公历|日历|朔日|望日|闰年|闰月|首都|省份|省会|自治区|直辖市|五大洲|四大洋|南极洲|北冰洋|太平洋|大西洋|印度洋|渤海|黄海|东海|南海|亚欧大陆桥|西部大开发|水城|产金量|产煤|产油|稀土|一类保护动物|一级保护动物|二级保护动物|保护动物|珍稀动物|自然保护区|生态平衡|生物多样性|防风林|水土流失|荒漠化|环境标志|世界水日|世界环境日|冰城|春城|泉城|日光城|千岛之国|风车之国)"), 4),
        (re.compile(r"(省|海拔|河流|湖泊|山脉|高原|盆地|平原|气候|天气|降水|气压|湿度|地理|地质|地壳|化石|矿产|煤矿|煤炭|铁矿|石油|天然气|森林|草原|湿地|热带雨林|领海|大陆架|内陆国|岛国|丹顶鹤|大熊猫|金丝猴|白鳍豚|扬子鳄|朱鹮|藏羚羊)"), 2),
    ],
    "sci_tech": [
        (re.compile(r"(牛顿|爱因斯坦|居里夫人|达尔文|门捷列夫|法拉第|麦克斯韦|瓦特|爱迪生|诺贝尔|袁隆平|钱学森|屠呦呦|相对论|万有引力|电磁感应|能量守恒|热力学|量子|核裂变|核聚变|核能|核电|核电站|原子弹|氢弹|放射性|同位素|半导体|超导|激光|光纤|纳米|人工智能|芯片|SQL|Linux|CPU|RAM|HTTP|HTML|计算机|电脑|软件|硬件|编程|算法|二进制|互联网|因特网|Internet|蓝牙|卫星导航|神舟|嫦娥|天宫|火箭|空间站|航天|航空|雷达|声呐|潜水艇|导弹|转子|超声波|次声波|红外线|紫外线|X射线|克隆|转基因|杂交水稻|基因编辑|干细胞|石墨烯|干馏|蒸馏)"), 5),
        (re.compile(r"(DNA|RNA|基因|染色体|细胞|光合作用|光合|叶绿素|呼吸作用|蒸腾作用|新陈代谢|免疫|疫苗|抗体|抗原|抗生素|青霉素|胰岛素|血红蛋白|红细胞|白细胞|血小板|血型|血液|维生素|维生|蛋白质|蛋白|脂肪|碳水化合物|氨基酸|酶|激素|胆固醇|亚硝胺|病毒|细菌|真菌|酵母|霉菌|微生物|神经元|神经|反射弧|脑干|小脑|大脑|心脏|肝脏|肾脏|肺|胃|毛细血管|血压|心率|近视|远视|视网膜|晶状体|耳蜗|鼓膜|唾液|胃液|胆汁|糖尿病|高血压|白血病|贫血|坏血病|夜盲症|佝偻病|艾滋病|狂犬病|破伤风|疟疾|癌症|溃疡|中医学|中医|中药|西药|针灸|刮痧|心肺复苏)"), 5),
        (re.compile(r"(密度|压强|大气压|浮力|杠杆|摩擦力|惯性|离心|重力|引力|重心|加速度|频率|波长|声音|声波|音速|声速|光速|分贝|折射|反射|散射|色散|凸透镜|凹透镜|凸镜|凹镜|透镜|平面镜|沸点|熔点|冰点|温度|摄氏度|热量|比热容|比热|升华|凝华|汽化|液化|电流|电压|电阻|功率|电度表|千瓦|短路|静电|磁铁|磁场|电磁波|电磁辐射|分子|原子|电子|质子|中子|元素|周期表|氧化|还原|中和|催化|酸碱|酸性食物|碱性食物|pH|PH|碳酸|硫酸|盐酸|硝酸|甲烷|乙醇|甲醛|二氧化碳|一氧化碳|臭氧|氧气|氢气|氮气|干冰|小苏打|纯碱|烧碱|生石灰|熟石灰|食盐|氯化钠|煤油|汽油|柴油|石油|结晶|溶解|燃烧|爆炸|气泡|汽水|樟脑|萘|合金|不锈钢|生铁|熟铁|金属|玻璃|塑料|橡胶|纤维|铝|铜|汞|铅|钠|钾|钙|锌|碘|氟|网络|引擎)"), 4),
        (re.compile(r"(哺乳动物|哺乳|爬行动物|爬行|两栖动物|两栖|变温|恒温|鸟类|昆虫|鱼类|蜘蛛|蜜蜂|工蜂|蟋蟀|毒蛇|青蛙|海龟|乌龟|鳄鱼|鲸鱼|鲸类|海豚|鲨鱼|企鹅|鸵鸟|大熊猫|丹顶鹤|麋鹿|恐龙|蝙蝠|蚂蚁|蝴蝶|家蚕|蚕丝|蚯蚓|珊瑚|水母|章鱼|鱿鱼|骨骼|皮肤|眼睛|耳朵|牙齿|消化|呼吸|感冒|发烧|发酵|蘑菇|植物|树木|竹子|仙人掌|花粉|种子|根|茎|叶|花|果实|生态|食物链|物理|化学|生物|科学|医学|医院|医生|手术|营养|消毒|灭火|电池|发动机|内燃机|蒸汽机|汽车|火车|飞机|轮船|陶瓷|望远镜|显微镜|温度计|气压计|表面张力|毛细现象|热胀冷缩|传播|真空|传染病|急救|中暑|煤气中毒|致癌|热传递)"), 3),
    ],
}

TRIVIAL_NOISE_RE = re.compile(
    r"(怎么洗|怎么去污|怎样除|怎么保存|怎样保存|怎么鉴别|怎么挑选|炒菜|煮饭|熬汤|做饭|好吃|"
    r"哪个牌子|什么品牌|哪位明星|哪部影片|电视剧|电影|歌曲|歌手|球星|球队|冠军是谁|国际奥委会|萨马兰奇|"
    r"发行的信用卡|哪一年.*创办|哪一年.*成立|第几届|举办地|奥运.*金牌|身高多少|体重多少|年龄多大)"
)


def classify_discipline(stem: str, answer) -> tuple[str, int, dict[str, int]]:
    answer_text = (
        "" if isinstance(answer, bool)
        else " ".join(answer) if isinstance(answer, list)
        else str(answer)
    )
    combined = f"{stem} {answer_text}"
    scores: dict[str, int] = {}
    for discipline, rules in DISCIPLINE_RULES.items():
        total = 0
        for pattern, weight in rules:
            hits = set(pattern.findall(combined))
            if hits:
                total += weight * min(len(hits), 3)
        scores[discipline] = total

    best_discipline = max(DISCIPLINE_IDS, key=lambda d: scores[d])
    best_score = scores[best_discipline]
    if best_score < 3:
        return "misc", best_score, scores
    return best_discipline, best_score, scores


def score_exam_value(item: dict, discipline: str, discipline_score: int) -> tuple[int, str | None]:
    flags = set(item["flags"])
    stem = item["stem"]
    answer = item["answer"]

    if "era_obsolete" in flags and "law_sensitive" not in flags:
        return -100, "era_obsolete"
    if discipline == "misc":
        return -50, "non_core_discipline"
    if TRIVIAL_NOISE_RE.search(stem) and "law_sensitive" not in flags:
        return -40, "trivial_entertainment_or_lifestyle"
    if "disputed_note" in flags:
        return -20, "disputed_or_estimated_source"
    if len(stem) < 6:
        return -30, "stem_too_short"

    score = min(discipline_score, 20) * 3
    if "law_sensitive" in flags:
        score += 18
    if item["rawType"] == "judge":
        score += 12
    elif item["rawType"] == "recall":
        ans_len = len(str(answer))
        if 1 <= ans_len <= 12:
            score += 14
        elif ans_len <= 24:
            score += 8
        else:
            score -= 10
    elif item["rawType"] == "multi":
        score += 4

    if "option_ref" in flags:
        score -= 4
    if "traditional_chars" in flags:
        score -= 3
    if "long_answer" in flags:
        score -= 8

    return score, None


def decide_target_type(item: dict, keep_multi: bool = False) -> str:
    raw_type = item["rawType"]
    flags = set(item["flags"])
    if raw_type == "judge":
        return "judge"
    if raw_type == "multi":
        return "multi" if keep_multi else "single"
    if "long_answer" in flags and "option_ref" not in flags:
        return "recall"
    return "single"


def needs_llm_conversion(item: dict) -> bool:
    flags = set(item.get("flags", ()))
    raw_type = item.get("rawType")
    stem = str(item.get("stem", ""))
    normalized_stem = normalize_stem(stem)
    answer = item.get("answer")

    if raw_type == "multi":
        return True
    if flags & {"option_ref", "law_sensitive", "disputed_note", "traditional_chars"}:
        return True
    if len(stem.strip()) < 5 or len(normalized_stem) < 5:
        return True
    if RAW_SEPARATOR_RE.search(stem) or DANGLING_CHOICE_RE.search(stem) or OPTION_REF_RE.search(stem):
        return True
    if raw_type == "judge":
        return not isinstance(answer, bool)
    return not isinstance(answer, str) or not answer.strip()


def _allocate_trial_slots(
    trial_quota: int,
    locked_by_disc: Counter,
) -> dict[str, int]:
    locked_total = sum(locked_by_disc.values())
    remaining = max(0, trial_quota - locked_total)
    if remaining == 0:
        return {d: 0 for d in DISCIPLINE_IDS}

    base_sum = sum(TRIAL_PER_DISCIPLINE.values())
    desired: dict[str, int] = {}
    allocated = 0
    for d in DISCIPLINE_IDS:
        share = round(trial_quota * TRIAL_PER_DISCIPLINE[d] / base_sum)
        desired[d] = share
        allocated += share
    desired["law"] += trial_quota - allocated

    deficits = {d: max(0, desired[d] - locked_by_disc.get(d, 0)) for d in DISCIPLINE_IDS}
    deficit_sum = sum(deficits.values())
    if deficit_sum == remaining:
        return deficits

    alloc: dict[str, int] = {}
    used = 0
    weights = deficits if deficit_sum > 0 else TRIAL_PER_DISCIPLINE
    weight_sum = sum(weights.values())
    for d in DISCIPLINE_IDS:
        share = round(remaining * weights[d] / weight_sum)
        alloc[d] = share
        used += share
    alloc["law"] += remaining - used
    return alloc


def run_select(
    cleaned_path: Path | None = None,
    out_dir: Path = PIPELINE_DIR,
    quotas: dict[str, int] | None = None,
    keep_multi: bool = False,
    preserve_cached_books: tuple[str, ...] = ("trial",),
    include_all: bool = False,
) -> dict:
    source_path = cleaned_path or (out_dir / "01_cleaned.json")
    cleaned = read_json(source_path)
    target_quotas = dict(DEFAULT_BOOK_QUOTAS)
    if quotas:
        target_quotas.update(quotas)

    enriched_by_source_id: dict[str, dict] = {}
    enriched_list: list[tuple[dict, str | None]] = []
    for item in cleaned:
        discipline, disc_score, all_scores = classify_discipline(item["stem"], item["answer"])
        exam_score, reject_reason = score_exam_value(item, discipline, disc_score)

        enriched = {
            **item,
            "discipline": discipline,
            "disciplineScore": disc_score,
            "disciplineBreakdown": all_scores,
            "examScore": exam_score,
            "needsLawReview": "law_sensitive" in item["flags"],
        }
        enriched_by_source_id[item["sourceId"]] = enriched
        enriched_list.append((enriched, reject_reason))

    selected: list[dict] = []
    book_counters: Counter = Counter()
    locked_source_ids: set[str] = set()
    locked_entry_ids: set[str] = set()
    locked_trial_by_disc: Counter = Counter()
    preserved_count = 0

    cache_path = out_dir / CACHE_FILENAME
    book_order = {b["id"]: b["sort"] for b in BOOK_BY_ID.values()}
    expansion: list[dict] = []
    expansion_counters: Counter = Counter()
    rejected: list[dict] = []

    if include_all:
        if cache_path.exists():
            cached_rows = read_jsonl(cache_path)
            for row in sorted(cached_rows, key=lambda r: r.get("id", "")):
                bid = row.get("bookId")
                sid = row.get("sourceId")
                if bid not in BOOK_BY_ID or not sid or sid in locked_source_ids:
                    continue
                enriched = enriched_by_source_id.get(sid)
                if enriched is None:
                    continue
                locked_source_ids.add(sid)
                locked_entry_ids.add(row["id"])
                book_counters[bid] += 1
                preserved_count += 1
                selected.append({
                    "id": row["id"],
                    "bookId": bid,
                    "targetType": row["type"],
                    "passthroughEligible": False,
                    **enriched,
                })

        for enriched, _ in enriched_list:
            if enriched["sourceId"] in locked_source_ids:
                continue
            bid = enriched["discipline"] if enriched["discipline"] in DISCIPLINE_IDS else "life_pedia"
            llm_needed = needs_llm_conversion(enriched)
            target_type = "single" if llm_needed else ("judge" if enriched["rawType"] == "judge" else "recall")
            book_counters[bid] += 1
            selected.append({
                "id": f"{bid}-{enriched['sourceId']}",
                "bookId": bid,
                "targetType": target_type,
                "passthroughEligible": not llm_needed,
                **enriched,
            })

        selected.sort(
            key=lambda x: (
                book_order[x["bookId"]],
                0 if x["id"] in locked_entry_ids else (1 if not x.get("passthroughEligible", False) else 2),
                -x["examScore"],
                x["sourceId"],
            )
        )
    else:
        preserve_set = set(preserve_cached_books or ())
        if preserve_set and cache_path.exists():
            cached_rows = read_jsonl(cache_path)
            for row in sorted(cached_rows, key=lambda r: r.get("id", "")):
                bid = row.get("bookId")
                sid = row.get("sourceId")
                if bid not in preserve_set or not sid or sid in locked_source_ids:
                    continue
                if book_counters[bid] >= target_quotas.get(bid, 0):
                    continue
                enriched = enriched_by_source_id.get(sid)
                if enriched is None:
                    continue
                locked_source_ids.add(sid)
                locked_entry_ids.add(row["id"])
                book_counters[bid] += 1
                preserved_count += 1
                if bid == "trial" and enriched["discipline"] in DISCIPLINE_IDS:
                    locked_trial_by_disc[enriched["discipline"]] += 1
                selected.append({
                    "id": row["id"],
                    "bookId": bid,
                    "targetType": row.get("type") or decide_target_type(enriched, keep_multi=keep_multi),
                    **enriched,
                })

        candidates_by_disc: dict[str, list[dict]] = {d: [] for d in DISCIPLINE_IDS}
        life_candidates: list[dict] = []

        for enriched, reject_reason in enriched_list:
            if enriched["sourceId"] in locked_source_ids:
                continue
            if reject_reason is not None or enriched["examScore"] < 12:
                if (
                    target_quotas.get("life_pedia", 0) > 0
                    and enriched["discipline"] == "misc"
                    and "era_obsolete" not in enriched["flags"]
                    and len(enriched["stem"]) >= 6
                ):
                    life_candidates.append(enriched)
                else:
                    rejected.append({
                        **enriched,
                        "rejectReason": reject_reason or "low_exam_relevance",
                    })
            else:
                candidates_by_disc[enriched["discipline"]].append(enriched)

        for discipline in DISCIPLINE_IDS:
            candidates_by_disc[discipline].sort(
                key=lambda x: (-x["examScore"], -x["disciplineScore"], x["sourceId"])
            )

        trial_quota = target_quotas.get("trial", 0)
        trial_alloc = _allocate_trial_slots(trial_quota, locked_trial_by_disc)

        for discipline in DISCIPLINE_IDS:
            pool = candidates_by_disc[discipline]
            t_take = min(trial_alloc.get(discipline, 0), len(pool))
            paid_remaining = max(0, target_quotas.get(discipline, 0) - book_counters[discipline])
            d_take = min(paid_remaining, max(0, len(pool) - t_take))

            trial_slice = pool[:t_take]
            paid_slice = pool[t_take:t_take + d_take]
            rest_slice = pool[t_take + d_take:]

            for item in trial_slice:
                book_counters["trial"] += 1
                selected.append({
                    "id": f"trial-{item['sourceId']}",
                    "bookId": "trial",
                    "targetType": decide_target_type(item, keep_multi=keep_multi),
                    **item,
                })

            for item in paid_slice:
                book_counters[discipline] += 1
                selected.append({
                    "id": f"{discipline}-{item['sourceId']}",
                    "bookId": discipline,
                    "targetType": decide_target_type(item, keep_multi=keep_multi),
                    **item,
                })

            for item in rest_slice:
                expansion_counters[discipline] += 1
                expansion.append({
                    "bookId": discipline,
                    "targetType": decide_target_type(item, keep_multi=keep_multi),
                    **item,
                })

        life_quota = max(0, target_quotas.get("life_pedia", 0) - book_counters["life_pedia"])
        if life_quota > 0 and life_candidates:
            life_candidates.sort(key=lambda x: x["sourceId"])
            for item in life_candidates[:life_quota]:
                book_counters["life_pedia"] += 1
                selected.append({
                    "id": f"life_pedia-{item['sourceId']}",
                    "bookId": "life_pedia",
                    "targetType": decide_target_type(item, keep_multi=keep_multi),
                    **item,
                })
            for item in life_candidates[life_quota:]:
                rejected.append({
                    **item,
                    "rejectReason": "non_core_discipline",
                })

        selected.sort(key=lambda x: (book_order[x["bookId"]], -x["examScore"], x["sourceId"]))

    law_review_queue = [
        {
            "id": item["id"],
            "bookId": item["bookId"],
            "sourceId": item["sourceId"],
            "sourceRef": item["sourceRef"],
            "targetType": item["targetType"],
            "stem": item["stem"],
            "rawAnswer": item["answer"],
            "lawVerified": False,
            "revisionNeeded": None,
            "notes": "",
        }
        for item in selected
        if item["needsLawReview"]
    ]

    selected_path = out_dir / "02_selected.json"
    law_queue_path = out_dir / "02_law_review_queue.json"
    expansion_path = out_dir / "02_expansion_pool.json"
    rejected_path = out_dir / "02_rejected.json"

    write_json(selected_path, selected)
    write_json(law_queue_path, law_review_queue)
    write_json(expansion_path, expansion)
    write_json(rejected_path, rejected)

    type_counts = Counter(x["targetType"] for x in selected)
    reject_counts = Counter(x["rejectReason"] for x in rejected)
    mode_label = "全量 7 册池" if include_all else "精选第一期池"

    report_lines = [
        "# 阶段 2：学科筛选与分册报告",
        "",
        f"- 输入清洗池：{len(cleaned)} 题",
        f"- {mode_label}：**{len(selected)} 题**（免费体验册 {book_counters['trial']} 题，付费 {len(ALL_PAID_BOOK_IDS)} 册 {len(selected) - book_counters['trial']} 题）",
        f"- 保留已验证缓存题：{preserved_count} 题",
        f"- 留作扩充池：{len(expansion)} 题（"
        + "，".join(f"{d} {expansion_counters[d]}" for d in ALL_PAID_BOOK_IDS)
        + "）",
        f"- 淘汰池：{len(rejected)} 题",
        f"- 需法条核对队列：{len(law_review_queue)} 题（已导出至 `02_law_review_queue.json`）",
        "- 目标题型分布：" + "，".join(f"{k} {v}" for k, v in type_counts.most_common()),
        "",
        "## 各册题量分布",
        "",
        "| 题册 ID | 名称 | 权限 | 题量 | 扩充池 | 需法条核对 | 目标单选 | 目标判断 | 目标翻卡 | 其他 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for bid in ("trial", *ALL_PAID_BOOK_IDS):
        meta = BOOK_BY_ID[bid]
        b_items = [x for x in selected if x["bookId"] == bid]
        n_law = sum(1 for x in b_items if x["needsLawReview"])
        n_single = sum(1 for x in b_items if x["targetType"] == "single")
        n_judge = sum(1 for x in b_items if x["targetType"] == "judge")
        n_recall = sum(1 for x in b_items if x["targetType"] == "recall")
        n_other = len(b_items) - n_single - n_judge - n_recall
        exp_cell = "-" if bid == "trial" else str(expansion_counters[bid])
        report_lines.append(
            f"| `{bid}` | {meta['name']} | `{meta['access']}` | {len(b_items)} | {exp_cell} | {n_law} | {n_single} | {n_judge} | {n_recall} | {n_other} |"
        )

    report_lines.extend([
        "",
        "## 淘汰原因统计",
        "",
        *(f"- `{reason}`：{count} 题" for reason, count in reject_counts.most_common()),
        "",
    ])

    report_path = out_dir / "02_select.report.md"
    report_path.write_text("\n".join(report_lines), encoding="utf-8")

    return {
        "selectedCount": len(selected),
        "preservedCachedCount": preserved_count,
        "expansionCount": len(expansion),
        "expansionByBook": dict(expansion_counters),
        "rejectedCount": len(rejected),
        "lawReviewCount": len(law_review_queue),
        "bookCounts": dict(book_counters),
        "targetTypeCounts": dict(type_counts),
        "selectedPath": str(selected_path),
        "lawQueuePath": str(law_queue_path),
        "reportPath": str(report_path),
    }
