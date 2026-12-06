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
]

BOOK_BY_ID = {b["id"]: b for b in BOOKS_CATALOG}
DISCIPLINE_IDS = ("law", "pol_eco", "history_culture", "geo_env", "sci_tech")

OPTION_REF_RE = re.compile(
    r"(下列|下面|以下|不属于|不包括|不正确的是|哪一项|哪一个|哪一种|哪两个|哪些|选出不同|以下哪种|下列哪种)"
)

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
    r"[漢衛廠東為歷敘國學經體會個這點萬與從開關門問時氣發動業產機電網書畫詩詞語說讀寫聽見觀覺愛樂歡歲號稱謂傳統廣應當實際對錯無麼誰裏]"
)


def normalize_quotes(text: str) -> str:
    s = text.replace("＂", '"').replace("''", '"')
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
