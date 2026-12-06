import re
from collections import Counter
from pathlib import Path

from common import (
    BOOK_BY_ID,
    DISCIPLINE_IDS,
    PIPELINE_DIR,
    read_json,
    write_json,
)

DEFAULT_BOOK_QUOTAS = {
    "trial": 120,
    "law": 150,
    "pol_eco": 110,
    "history_culture": 160,
    "geo_env": 130,
    "sci_tech": 130,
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
        (re.compile(r"(宪法|民法典|民法通则|刑法|公司法|合同法|劳动法|劳动合同|行政法|行政处罚|行政诉讼|行政复议|刑事诉讼|民事诉讼|专利法|著作权法|商标法|破产法|票据法|保险法|证券法|婚姻法|继承法|担保法|物权法|反不正当竞争法|消费者权益保护法|治安管理处罚)"), 6),
        (re.compile(r"(法院|检察院|公安机关|法官|律师|公证|仲裁|诉讼|起诉|原告|被告|辩护|犯罪|共同犯罪|正当防卫|紧急避险|拘留|拘役|有期徒刑|无期徒刑|死刑|缓刑|假释|罚金|罚款|剥夺政治权利|刑事责任|民事责任|法律效力|违法|合法)"), 4),
        (re.compile(r"(知识产权|著作权|版权|专利权|商标|遗产|遗嘱|法定继承|监护|赡养|抚养|债权|债务|抵押|质押|留置|定金|违约金|试用期|工伤|解除合同|股份有限公司|有限责任公司|法人|股东|发起人|注册资本|税务|所得税|增值税|营业税|印花税)"), 4),
        (re.compile(r"(条例|规定|条款|权利|义务|赔偿|保修|侵权|违约|承租|出租|赠与|拍卖|支票|汇票|本票|保险人|投保人|受益人)"), 2),
    ],
    "pol_eco": [
        (re.compile(r"(全国人大|人民代表大会|政协|国务院|中央军委|监察委|特别行政区|民族区域自治|社会主义|中国共产党|党史|遵义会议|长征|红军|八路军|新四军|解放战争|抗日战争|建国|开国大典|和平共处五项原则|联合国|安理会|世贸组织|WTO|APEC|IMF|世界银行|外交)"), 5),
        (re.compile(r"(GDP|GNP|CPI|PPI|恩格尔系数|基尼系数|通货膨胀|通货紧缩|货币政策|财政政策|央行|中央银行|利率|汇率|关税|顺差|逆差|国债|股票|债券|基金|期货|市场经济|宏观调控|机会成本|边际效用|规模经济|垄断|寡头|完全竞争|上市公司|证券交易所)"), 5),
        (re.compile(r"(国旗|国徽|国歌|中国.*国庆|国家主席|国务院总理|总理|政府|行政|预算|税收|财政|金融|银行|货币|纸币|外贸|出口|进口|贸易|经济|消费|价格|资本|投资|产业|小康|改革开放|一国两制)"), 3),
    ],
    "history_culture": [
        (re.compile(r"(商朝|周朝|春秋|战国|秦朝|汉朝|西汉|东汉|三国|西晋|东晋|南北朝|隋朝|唐朝|宋朝|北宋|南宋|元朝|明朝|清朝|民国|夏朝|甲骨文|青铜器|丝绸之路|科举|乡试|会试|殿试|状元|榜眼|探花|变法|起义|条约|维新|洋务运动|辛亥革命|五四运动|文艺复兴|工业革命|启蒙运动|西欧|农奴|中世纪|古罗马|古希腊|古埃及|古巴比伦)"), 5),
        (re.compile(r"(《[^》]+》|大合唱|交响曲|乐章|诗经|楚辞|汉赋|唐诗|宋词|元曲|史记|资治通鉴|二十四史|四书|五经|红楼梦|三国演义|水浒传|西游记|儒林外史|聊斋志异|论语|道德经|孙子兵法|本草纲目|天工开物|齐民要术|梦溪笔谈|水经注|兰亭序|清明上河图)"), 5),
        (re.compile(r"(孔子|孟子|老子|庄子|韩非子|墨子|荀子|屈原|司马迁|李白|杜甫|白居易|王维|苏轼|辛弃疾|李清照|陆游|陶渊明|韩愈|柳宗元|欧阳修|王安石|关汉卿|曹雪芹|鲁迅|郭沫若|茅盾|巴金|老舍|朱自清|莎士比亚|雨果|托尔斯泰|巴尔扎克|歌德|贝多芬|莫扎特|肖邦|达·芬奇|毕加索|梵高|米开朗基罗)"), 4),
        (re.compile(r"(成语|典故|诗句|作者|作家|诗人|文学|小说|散文|戏剧|京剧|昆曲|越剧|黄梅戏|秦腔|书法|绘画|雕塑|乐器|古琴|琵琶|二胡|笛子|编钟|民俗|节日|春节|元宵|清明|端午|中秋|重阳|腊八|佛教|道教|儒家|墨家|法家|神话|哲学|建筑|故宫|长城|敦煌|兵马俑|仰韶|半坡|河姆渡|良渚)"), 3),
    ],
    "geo_env": [
        (re.compile(r"(长江|黄河|珠江|淮河|松花江|黑龙江|雅鲁藏布江|京杭大运河|苏伊士运河|巴拿马运河|洞庭湖|鄱阳湖|青海湖|太湖|贝加尔湖|青藏高原|黄土高原|云贵高原|内蒙古高原|塔里木盆地|准噶尔盆地|柴达木盆地|四川盆地|东北平原|华北平原|长江中下游平原|珠穆朗玛峰|喜马拉雅|安第斯|阿尔卑斯|秦岭|太行山|昆仑山|天山|祁连山)"), 5),
        (re.compile(r"(经线|纬线|赤道|回归线|极圈|本初子午线|时区|日界线|公转|自转|近日点|远日点|春分|夏至|秋分|冬至|二十四节气|季风|台风|龙卷风|寒潮|梅雨|厄尔尼诺|拉尼娜|大气层|对流层|平流层|臭氧层|温室效应|地震|震级|烈度|板块|火山|洋流|潮汐|喀斯特|丹霞|雅丹|冰川|沙漠|戈壁|海峡|半岛|群岛)"), 5),
        (re.compile(r"(太阳系|行星|恒星|卫星|彗星|银河系|水星|金星|火星|木星|土星|天王星|海王星|月球|日食|月食|光年|天文|农历|公历|朔日|望日|闰年|闰月|首都|省会|自治区|直辖市|五大洲|四大洋|南极洲|北冰洋|太平洋|大西洋|印度洋|亚欧大陆桥|西部大开发)"), 4),
        (re.compile(r"(省|海拔|河流|湖泊|山脉|高原|盆地|平原|气候|降水|气压|湿度|地理|地质|化石|矿产|煤炭|石油|天然气|森林|草原|湿地)"), 2),
    ],
    "sci_tech": [
        (re.compile(r"(牛顿|爱因斯坦|居里夫人|达尔文|门捷列夫|法拉第|麦克斯韦|瓦特|爱迪生|诺贝尔|袁隆平|钱学森|屠呦呦|相对论|万有引力|电磁感应|能量守恒|热力学|量子|核裂变|核聚变|半导体|超导|激光|光纤|纳米|人工智能|芯片|互联网|卫星|火箭|空间站|航天|航空|雷达|声呐|超声波|红外线|紫外线|X射线)"), 5),
        (re.compile(r"(DNA|RNA|基因|染色体|细胞|光合作用|呼吸作用|新陈代谢|免疫|疫苗|抗生素|青霉素|胰岛素|血红蛋白|红细胞|白细胞|血小板|血型|维生素|蛋白质|脂肪|碳水化合物|氨基酸|酶|激素|病毒|细菌|真菌|神经元|脑干|小脑|心脏|肝脏|肾脏|肺|胃|毛细血管|血压|心率|近视|远视)"), 5),
        (re.compile(r"(密度|压强|浮力|杠杆|摩擦力|加速度|频率|波长|折射|反射|散射|色散|电流|电压|电阻|功率|电磁波|电磁辐射|分子|原子|电子|质子|中子|元素|周期表|氧化|还原|中和|催化|酸碱|pH|PH|碳酸|硫酸|盐酸|硝酸|甲烷|乙醇|甲醛|二氧化碳|一氧化碳|臭氧|氧气|氢气|氮气|合金|不锈钢|生铁|熟铁|铝|铜|汞|铅|钠|钾|钙|碘|氟)"), 4),
        (re.compile(r"(哺乳动物|爬行动物|两栖动物|鸟类|昆虫|植物|种子|根|茎|叶|花|果实|生态|食物链|物理|化学|生物|科学|医学|营养|消毒|灭火|电池|发动机|内燃机|蒸汽机|望远镜|显微镜|温度计|气压计|表面张力|毛细现象|热胀冷缩)"), 3),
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
            hits = pattern.findall(combined)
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


def run_select(
    cleaned_path: Path | None = None,
    out_dir: Path = PIPELINE_DIR,
    quotas: dict[str, int] | None = None,
    keep_multi: bool = False,
) -> dict:
    source_path = cleaned_path or (out_dir / "01_cleaned.json")
    cleaned = read_json(source_path)
    target_quotas = dict(DEFAULT_BOOK_QUOTAS)
    if quotas:
        target_quotas.update(quotas)

    candidates_by_disc: dict[str, list[dict]] = {d: [] for d in DISCIPLINE_IDS}
    rejected: list[dict] = []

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

        if reject_reason is not None or exam_score < 12:
            rejected.append({
                **enriched,
                "rejectReason": reject_reason or "low_exam_relevance",
            })
        else:
            candidates_by_disc[discipline].append(enriched)

    for discipline in DISCIPLINE_IDS:
        candidates_by_disc[discipline].sort(
            key=lambda x: (-x["examScore"], -x["disciplineScore"], x["sourceId"])
        )

    selected: list[dict] = []
    expansion: list[dict] = []
    book_counters: Counter = Counter()

    trial_quota = target_quotas.get("trial", 0)
    trial_alloc = {}
    if trial_quota > 0:
        base_sum = sum(TRIAL_PER_DISCIPLINE.values())
        allocated = 0
        for d in DISCIPLINE_IDS:
            share = round(trial_quota * TRIAL_PER_DISCIPLINE[d] / base_sum)
            trial_alloc[d] = share
            allocated += share
        trial_alloc["law"] += trial_quota - allocated

    for discipline in DISCIPLINE_IDS:
        pool = candidates_by_disc[discipline]
        t_take = min(trial_alloc.get(discipline, 0), len(pool))
        d_take = min(target_quotas.get(discipline, 0), max(0, len(pool) - t_take))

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
            expansion.append({
                "bookId": discipline,
                "targetType": decide_target_type(item, keep_multi=keep_multi),
                **item,
            })

    book_order = {b["id"]: b["sort"] for b in BOOK_BY_ID.values()}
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

    report_lines = [
        "# 阶段 2：学科筛选与分册报告",
        "",
        f"- 输入清洗池：{len(cleaned)} 题",
        f"- 精选第一期池：**{len(selected)} 题**（免费体验册 {book_counters['trial']} 题，付费 5 册 {len(selected) - book_counters['trial']} 题）",
        f"- 留作第二期扩充池：{len(expansion)} 题",
        f"- 淘汰池：{len(rejected)} 题",
        f"- 需法条核对队列：{len(law_review_queue)} 题（已导出至 `02_law_review_queue.json`）",
        "- 目标题型分布：" + "，".join(f"{k} {v}" for k, v in type_counts.most_common()),
        "",
        "## 各册题量分布",
        "",
        "| 题册 ID | 名称 | 权限 | 题量 | 需法条核对 | 目标单选 | 目标判断 | 其他 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for bid in ("trial", *DISCIPLINE_IDS):
        meta = BOOK_BY_ID[bid]
        b_items = [x for x in selected if x["bookId"] == bid]
        n_law = sum(1 for x in b_items if x["needsLawReview"])
        n_single = sum(1 for x in b_items if x["targetType"] == "single")
        n_judge = sum(1 for x in b_items if x["targetType"] == "judge")
        n_other = len(b_items) - n_single - n_judge
        report_lines.append(
            f"| `{bid}` | {meta['name']} | `{meta['access']}` | {len(b_items)} | {n_law} | {n_single} | {n_judge} | {n_other} |"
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
        "expansionCount": len(expansion),
        "rejectedCount": len(rejected),
        "lawReviewCount": len(law_review_queue),
        "bookCounts": dict(book_counters),
        "targetTypeCounts": dict(type_counts),
        "selectedPath": str(selected_path),
        "lawQueuePath": str(law_queue_path),
        "reportPath": str(report_path),
    }
