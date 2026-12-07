from collections import Counter, defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
import hashlib
import json
import random
import re
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT_DIR / "data"
RAW_JSON_PATH = DATA_DIR / "4600q.json"
PIPELINE_DIR = DATA_DIR / "pipeline"
CURATED_DIR = DATA_DIR / "curated"

BOOKS_CATALOG = [
    {
        "id": "trial",
        "name": "高频精选体验册",
        "description": "国省考高频常识精编，覆盖法律、政治经济、历史人文、地理国情与科技生活",
        "access": "free",
        "sort": 0,
        "version": 1,
    },
    {
        "id": "law",
        "name": "法律常识",
        "description": "宪法、民法典、刑法、行政法、公司法与劳动法高频考点（已按现行法条核对）",
        "access": "paid",
        "sort": 1,
        "version": 1,
    },
    {
        "id": "pol_eco",
        "name": "政治经济",
        "description": "国家机构、党史国情、宏观经济指标与金融贸易基础",
        "access": "paid",
        "sort": 2,
        "version": 1,
    },
    {
        "id": "history_culture",
        "name": "历史人文",
        "description": "中国古代史、近现代史、世界史、文学典籍、哲学与传统艺术",
        "access": "paid",
        "sort": 3,
        "version": 1,
    },
    {
        "id": "geo_env",
        "name": "地理国情",
        "description": "自然地理、中国疆域山川、世界地理、天文历法与气候节气",
        "access": "paid",
        "sort": 4,
        "version": 1,
    },
    {
        "id": "sci_tech",
        "name": "科技生活",
        "description": "物理化学生物基础、航天信息科技、医学健康与日常科学原理",
        "access": "paid",
        "sort": 5,
        "version": 1,
    },
    {
        "id": "life_pedia",
        "name": "生活文体",
        "description": "体育奥运、饮食起居、礼仪民俗、动植物趣闻与综合生活百科",
        "access": "paid",
        "sort": 6,
        "version": 1,
    },
]

BOOK_BY_ID = {b["id"]: b for b in BOOKS_CATALOG}
DISCIPLINE_IDS = ("law", "pol_eco", "history_culture", "geo_env", "sci_tech")
ALL_PAID_BOOK_IDS = (*DISCIPLINE_IDS, "life_pedia")

OPTION_REF_RE = re.compile(
    r"(下列|下面|以下|不属于|不包括|不正确的是|哪一项|哪一个|哪一种|哪两个|哪些|选出不同|以下哪种|下列哪种)"
)
RAW_SEPARATOR_RE = re.compile(r"->|——|答[:：]")
DANGLING_CHOICE_RE = re.compile(r"(?:^|\s)[A-D][\.、．]")

LAW_SENSITIVE_RE = re.compile(
    r"(民法通则|民法典|宪法|刑法|公司法|股份有限公司|有限责任公司|合同法|物权法|婚姻法|继承法|"
    r"收养法|担保法|侵权责任法|著作权法|专利法|商标法|劳动法|劳动合同|个人所得税|企业所得税|营业税|"
    r"增值税|农业税|治安管理处罚|消费者权益保护法|反不正当竞争法|反垄断法|行政处罚|行政诉讼|行政复议|"
    r"刑事诉讼|民事诉讼|破产法|票据法|保险法|证券法|法定婚龄|法定退休|法定代表人|刑事责任年龄|"
    r"诉讼时效|试用期|注册资本|发起人|宣告死亡|宣告失踪|遗产继承|著作权保护期|专利权期限|商标有效期|"
    r"有奖销售|工伤|仲裁|拘留|拘役|有期徒刑|无期徒刑|死刑|缓刑|假释|追诉时效|共同犯罪)"
)

ERA_OBSOLETE_RE = re.compile(
    r"(下岗|感光胶片|135照相机|胶卷|公用电话亭|公用电话网|PSTN|电报表示汉字|寻呼机|BB机|BP机|"
    r"传呼机|软盘|VCD|录像带|小灵通|大哥大|粮票|暂住证|劳教|劳动教养|美元对马克|法兰克福外汇|"
    r"烤全羊烤的是|熨烫衣服|洗洁精|牛仔裤|领带|口红|香水瓶|指甲油|剃须刀|火腿中有|"
    r"哪一年.*申奥|哪届世界杯|点球大战|扑出几个球|CBA|NBA|甲A|甲B|红白机|任天堂|"
    r"哪首歌|哪部电影|主演是谁|导演是谁|格莱美|奥斯卡|金鸡奖|百花奖|戛纳电影节|"
    r"折枝山茶花|荷包蛋|煮菠菜|毛织物增黑|羽绒服|真丝衣服)"
)

DISPUTED_NOTE_RE = re.compile(
    r"(有争议|估算结果|需重新计算|并非绝对|正确的成语应为|此后不再逆转|受地球自转和大气环流影响)"
)

TRADITIONAL_CHAR_RE = re.compile(
    r"[漢衛廠東為歷敘國學經體會個這點萬與從開關門問時氣發動業產機電網書畫詩詞語說讀寫聽見觀覺愛樂歡歲號稱謂傳統廣應當實際對錯無麼麽誰裏]"
)


def normalize_quotes(text: str) -> str:
    s = text.replace("＂", '"').replace("''", '"')
    s = re.sub(r"<<([^<>\n]{1,40})>>", r"《\1》", s)
    s = re.sub(r'"([^"“”\n]{1,40})”', r"“\1”", s)
    s = re.sub(r'“([^"“”\n]{1,40})"', r"“\1”", s)
    s = re.sub(r'"([^"“”\n]{1,40})"', r"“\1”", s)
    if s.count("“") == 0 and s.count("”") == 1 and '"' not in s:
        s = s.replace("”", "")
    if s.count('"') == 1:
        s = s.replace('"', "")
    return s


def normalize_text(text: str) -> str:
    s = normalize_quotes(text)
    s = s.replace("％", "%").replace("／", "/")
    s = re.sub(r"(?<=[\u4e00-\u9fff])\?", "？", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def normalize_stem(stem: str) -> str:
    s = normalize_text(stem)
    s = re.sub(r"[:：,，]\s*$", "", s).strip()
    return s


def normalize_answer_value(answer):
    if isinstance(answer, bool):
        return answer
    if isinstance(answer, list):
        return [normalize_text(x).rstrip(",，。;；").strip() for x in answer if normalize_text(x)]
    return normalize_text(str(answer)).rstrip(",，").strip()


def canonical_stem_key(stem: str) -> str:
    return re.sub(r"[？?。！!：:，,、\s“”\"'（）()《》]", "", stem)


ENTITY_RE = re.compile(r"“([^”\n]{1,40})”|《([^》\n]{1,40})》")
YEAR_RE = re.compile(r"(?<!\d)\d{4}(?!\d)")
ORDINAL_RE = re.compile(r"第[一二三四五六七八九十百千万两0-9]+")
CONTRAST_TOKEN_RE = re.compile(
    r"(最高|最低|最大|最小|最长|最短|最软|最硬|最多|最少|最早|最晚|最重|最轻|最深|最浅|最热|最冷|最红|最远|最近|最快|最慢|"
    r"中国|我国|世界|全球|亚洲|欧洲|非洲|美洲|大洋洲|南极洲|"
    r"日食|月食|太阳|月亮|"
    r"杏月|桃月|槐月|榴月|荷月|巧月|桂月|菊月|露月|冬月|腊月|"
    r"上游|中游|下游|男|女|春|夏|秋|冬)"
)
SCOPE_NORMALIZE = {"我国": "中国", "全球": "世界"}
CORE_VARIANT_REPLACEMENTS = (
    ("什麽", "什么"),
    ("哪一个", "哪个"),
    ("哪一种", "哪种"),
    ("那一个", "哪个"),
    ("那个", "哪个"),
    ("哪一条", "哪条"),
    ("哪一部", "哪部"),
    ("哪一", "哪"),
    ("慧星", "彗星"),
)
CORE_PUNCT_RE = re.compile(r"[？?。！!：:，,、\s“”\"'（）()《》\-—·]")
CORE_PREFIX_RE = re.compile(r"^(?:请问|一般而言|一般认为|一般说来|一般来说|通常来说|小说|电影|名画|油画|成语)")
CORE_SUFFIX_RE = re.compile(
    r"(?:是谁的作品|是谁的别号|的作者是谁|的作者是|作者是谁|作者是|的作品|原意是指|原指什么|原指|"
    r"是什么海|是什么|是哪里|在哪里|是谁|在哪|对吗|的是|是指|指的是|之一|吗|的|是)$"
)
NEG_EXCLUSION_RE = re.compile(
    r"^(?:请问)?(?:下列|下面|以下|以上)?(?:哪[一]?[个项种部座条位名片幅首句省国]?)?[^不是属包]{0,8}?(?:不属于|不是|不包括|不适用)"
)
NEG_SUFFIX_RE = re.compile(r"(?:之一|的有|的是|调整的是|的省或自治区|的省份|的|是)$")
BENIGN_DIFF_CHARS = frozenset("的了呢吗啊呀当为之于在有是中个们这那哪")
CLAUSE_STOP_RE = re.compile(r"[的在是否可以请问一般而言认为说来中个们该]")


@dataclass(frozen=True)
class DedupSignature:
    exact_key: str
    core_key: str
    entities: frozenset[str]
    discriminators: frozenset[str]
    norm_answer: str | None
    neg_target_key: str | None = None


def build_dedup_signature(stem: str, answer) -> DedupSignature:
    normalized_stem = normalize_stem(stem)
    exact_key = canonical_stem_key(normalized_stem)

    entities = frozenset(
        canonical_stem_key(m.group(1) or m.group(2)).replace("什麽", "什么")
        for m in ENTITY_RE.finditer(normalized_stem)
        if canonical_stem_key(m.group(1) or m.group(2))
    )

    disc: set[str] = set()
    disc.update(YEAR_RE.findall(normalized_stem))
    disc.update(ORDINAL_RE.findall(normalized_stem))
    for tok in CONTRAST_TOKEN_RE.findall(normalized_stem):
        disc.add(SCOPE_NORMALIZE.get(tok, tok))

    cleaned = normalized_stem
    for old, new in CORE_VARIANT_REPLACEMENTS:
        cleaned = cleaned.replace(old, new)
    cleaned = CORE_PUNCT_RE.sub("", cleaned)
    if cleaned.startswith("以上"):
        cleaned = "以下" + cleaned[2:]

    neg_target: str | None = None
    m_neg = NEG_EXCLUSION_RE.match(cleaned)
    if m_neg:
        rest = NEG_SUFFIX_RE.sub("", cleaned[m_neg.end():])
        if len(rest) >= 4:
            neg_target = rest

    core = cleaned
    while True:
        nxt = CORE_PREFIX_RE.sub("", core)
        if nxt == core or len(nxt) < 4:
            break
        core = nxt
    while True:
        nxt = CORE_SUFFIX_RE.sub("", core)
        if nxt == core or len(nxt) < 4:
            break
        core = nxt

    if isinstance(answer, str):
        na = canonical_stem_key(normalize_text(answer)).lower()
        norm_answer = na if na else None
    else:
        norm_answer = None

    return DedupSignature(
        exact_key=exact_key,
        core_key=core,
        entities=entities,
        discriminators=frozenset(disc),
        norm_answer=norm_answer,
        neg_target_key=neg_target,
    )


def core_trigrams(core_key: str) -> set[str]:
    if len(core_key) < 3:
        return {core_key} if core_key else set()
    return {core_key[i:i + 3] for i in range(len(core_key) - 2)}


def _entities_compatible(a: DedupSignature, b: DedupSignature) -> bool:
    if a.entities == b.entities:
        return True
    diff_a = a.entities - b.entities
    diff_b = b.entities - a.entities
    return all(e in b.core_key for e in diff_a) and all(e in a.core_key for e in diff_b)


def _only_benign_diffs(core_a: str, core_b: str) -> bool:
    sm = SequenceMatcher(None, core_a, core_b)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            continue
        seg_a = core_a[i1:i2]
        seg_b = core_b[j1:j2]
        if tag == "replace":
            if not (all(c in BENIGN_DIFF_CHARS for c in seg_a) and all(c in BENIGN_DIFF_CHARS for c in seg_b)):
                return False
        else:
            seg = seg_a or seg_b
            if not all(c in BENIGN_DIFF_CHARS for c in seg):
                return False
    return True


def _char_dice(s1: str, s2: str) -> float:
    if not s1 or not s2:
        return 0.0
    c1, c2 = Counter(s1), Counter(s2)
    inter = sum((c1 & c2).values())
    return 2 * inter / (len(s1) + len(s2))


def _bigram_dice(s1: str, s2: str) -> float:
    b1 = {s1[i:i + 2] for i in range(len(s1) - 1)}
    b2 = {s2[i:i + 2] for i in range(len(s2) - 1)}
    if not b1 or not b2:
        return 0.0
    return 2 * len(b1 & b2) / (len(b1) + len(b2))


def match_near_duplicate(a: DedupSignature, b: DedupSignature) -> str | None:
    if a.exact_key == b.exact_key:
        return "exact"
    if a.discriminators != b.discriminators:
        return None

    ratio = SequenceMatcher(None, a.core_key, b.core_key).ratio()

    if a.norm_answer is not None and a.norm_answer == b.norm_answer:
        if a.entities == b.entities:
            if a.entities and ratio >= 0.60:
                return "near_same_ans_entity"
            if ratio >= 0.80:
                return "near_same_ans_stem"
        elif _entities_compatible(a, b):
            if (a.entities & b.entities) and ratio >= 0.60:
                return "near_same_ans_entity"
            if ratio >= 0.85:
                return "near_same_ans_quote"

    if a.neg_target_key is not None and a.neg_target_key == b.neg_target_key and a.entities == b.entities:
        return "near_neg_exclusion"

    if a.entities == b.entities:
        if min(len(a.core_key), len(b.core_key)) >= 8 and ratio >= 0.90 and _only_benign_diffs(a.core_key, b.core_key):
            return "near_diff_ans"
        if a.norm_answer and b.norm_answer and a.norm_answer != b.norm_answer:
            short_sig, long_sig = (a, b) if len(a.norm_answer) < len(b.norm_answer) else (b, a)
            if len(short_sig.norm_answer) >= 2 and short_sig.norm_answer in long_sig.norm_answer:
                extra = long_sig.norm_answer.replace(short_sig.norm_answer, "", 1)
                if len(extra) >= 2 and extra in short_sig.core_key:
                    c1 = CLAUSE_STOP_RE.sub("", a.core_key + a.norm_answer)
                    c2 = CLAUSE_STOP_RE.sub("", b.core_key + b.norm_answer)
                    if min(len(c1), len(c2)) >= 12 and _bigram_dice(c1, c2) >= 0.60 and _char_dice(c1, c2) >= 0.75:
                        return "near_split_boundary"

    return None


def find_near_duplicate_pairs(
    items: list[tuple[str, DedupSignature]],
) -> tuple[list[tuple[str, str, str]], list[tuple[str, str, str]]]:
    blocking: list[tuple[str, str, str]] = []
    warnings: list[tuple[str, str, str]] = []

    by_core: dict[str, list[int]] = defaultdict(list)
    by_ans: dict[str, list[int]] = defaultdict(list)
    by_neg: dict[str, list[int]] = defaultdict(list)
    by_trigram: dict[str, list[int]] = defaultdict(list)

    for idx, (qid, sig) in enumerate(items):
        cand_indices: set[int] = set()
        cand_indices.update(by_core.get(sig.core_key, ()))
        if sig.norm_answer is not None:
            cand_indices.update(by_ans.get(sig.norm_answer, ()))
        if sig.neg_target_key is not None:
            cand_indices.update(by_neg.get(sig.neg_target_key, ()))
        tg_counts: Counter[int] = Counter()
        for tg in core_trigrams(sig.core_key):
            for prev_idx in by_trigram.get(tg, ()):
                tg_counts[prev_idx] += 1
        for prev_idx, cnt in tg_counts.items():
            if cnt >= 3:
                cand_indices.add(prev_idx)

        for prev_idx in sorted(cand_indices):
            prev_id, prev_sig = items[prev_idx]
            if prev_sig.exact_key == sig.exact_key:
                continue
            if prev_sig.discriminators != sig.discriminators:
                continue

            if (
                prev_sig.core_key == sig.core_key
                and len(sig.core_key) >= 4
                and _entities_compatible(prev_sig, sig)
                and (prev_sig.entities == sig.entities or (prev_sig.norm_answer and prev_sig.norm_answer == sig.norm_answer))
            ):
                blocking.append((prev_id, qid, "exact_core_key"))
                continue

            reason = match_near_duplicate(prev_sig, sig)
            if reason is None:
                continue

            ratio = SequenceMatcher(None, prev_sig.core_key, sig.core_key).ratio()
            if reason in ("near_same_ans_stem", "near_same_ans_quote", "near_neg_exclusion"):
                blocking.append((prev_id, qid, reason))
            elif reason == "near_same_ans_entity":
                if ratio >= 0.80:
                    blocking.append((prev_id, qid, reason))
                else:
                    warnings.append((prev_id, qid, reason))
            else:
                warnings.append((prev_id, qid, reason))

        by_core[sig.core_key].append(idx)
        if sig.norm_answer is not None:
            by_ans[sig.norm_answer].append(idx)
        if sig.neg_target_key is not None:
            by_neg[sig.neg_target_key].append(idx)
        for tg in core_trigrams(sig.core_key):
            by_trigram[tg].append(idx)

    return blocking, warnings


def shuffle_options(options: list[str], answer_index: int, seed_key: str) -> tuple[list[str], int]:
    if not (0 <= answer_index < len(options)):
        raise ValueError(f"answer_index {answer_index} out of range for {len(options)} options")
    indexed = list(enumerate(options))
    digest = hashlib.sha256(seed_key.encode("utf-8")).digest()
    rng = random.Random(int.from_bytes(digest[:8], "big"))
    rng.shuffle(indexed)
    new_options = [text for _, text in indexed]
    new_answer = next(pos for pos, (orig_idx, _) in enumerate(indexed) if orig_idx == answer_index)
    return new_options, new_answer


def read_json(path: Path):
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    rows = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def write_jsonl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
