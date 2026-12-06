from collections import Counter
from pathlib import Path

from common import (
    DISPUTED_NOTE_RE,
    ERA_OBSOLETE_RE,
    LAW_SENSITIVE_RE,
    OPTION_REF_RE,
    PIPELINE_DIR,
    RAW_JSON_PATH,
    TRADITIONAL_CHAR_RE,
    canonical_stem_key,
    normalize_answer_value,
    normalize_stem,
    read_json,
    write_json,
)


def detect_flags(item_type: str, stem: str, answer) -> list[str]:
    answer_text = (
        "" if isinstance(answer, bool)
        else "、".join(answer) if isinstance(answer, list)
        else str(answer)
    )
    combined = f"{stem} {answer_text}"
    flags = []
    if OPTION_REF_RE.search(stem):
        flags.append("option_ref")
    if LAW_SENSITIVE_RE.search(combined):
        flags.append("law_sensitive")
    if ERA_OBSOLETE_RE.search(combined):
        flags.append("era_obsolete")
    if DISPUTED_NOTE_RE.search(combined):
        flags.append("disputed_note")
    if item_type == "multi":
        flags.append("multi_raw")
    if isinstance(answer, str) and len(answer) > 28:
        flags.append("long_answer")
    if TRADITIONAL_CHAR_RE.search(combined):
        flags.append("traditional_chars")
    return flags


def answer_richness(answer) -> int:
    if isinstance(answer, bool):
        return 1
    if isinstance(answer, list):
        return sum(len(x) for x in answer)
    return len(str(answer))


def run_clean(
    raw_path: Path = RAW_JSON_PATH,
    out_dir: Path = PIPELINE_DIR,
) -> dict:
    raw_items = read_json(raw_path)
    dedup_map: dict[str, dict] = {}
    dropped_dups: list[dict] = []
    quote_fixed = 0

    for raw in raw_items:
        raw_q = raw["q"]
        raw_a = raw["answer"]
        stem = normalize_stem(raw_q)
        answer = normalize_answer_value(raw_a)

        if '"' in raw_q or (isinstance(raw_a, str) and '"' in raw_a):
            if '"' not in stem and (not isinstance(answer, str) or '"' not in answer):
                quote_fixed += 1

        flags = detect_flags(raw["type"], stem, answer)
        entry = {
            "sourceId": raw["id"],
            "sourceRef": f"原题本第 {raw['id']} 题",
            "rawType": raw["type"],
            "stem": stem,
            "answer": answer,
            "flags": flags,
        }

        key = canonical_stem_key(stem)
        existing = dedup_map.get(key)
        if existing is None:
            dedup_map[key] = entry
            continue

        if answer_richness(entry["answer"]) > answer_richness(existing["answer"]):
            dropped_dups.append({
                "droppedId": existing["sourceId"],
                "keptId": entry["sourceId"],
                "stem": entry["stem"],
            })
            dedup_map[key] = entry
        else:
            dropped_dups.append({
                "droppedId": entry["sourceId"],
                "keptId": existing["sourceId"],
                "stem": existing["stem"],
            })

    cleaned = list(dedup_map.values())
    out_path = out_dir / "01_cleaned.json"
    write_json(out_path, cleaned)

    flag_counts = Counter(f for item in cleaned for f in item["flags"])
    type_counts = Counter(item["rawType"] for item in cleaned)

    report_lines = [
        "# 阶段 1：清洗与去重报告",
        "",
        f"- 原始输入：{len(raw_items)} 题",
        f"- 去重后留存：{len(cleaned)} 题（合并重复题干 {len(dropped_dups)} 题）",
        f"- 引号规范修复：{quote_fixed} 题",
        "- 题型分布：" + "，".join(f"{k} {v}" for k, v in type_counts.most_common()),
        "",
        "## 质量标签统计",
        "",
        *(f"- `{k}`：{v} 题" for k, v in flag_counts.most_common()),
        "",
        "## 合并的重复题干",
        "",
        *(
            f"- 保留 `#{d['keptId']}`，合并 `#{d['droppedId']}`：{d['stem']}"
            for d in dropped_dups
        ),
        "",
    ]
    report_path = out_dir / "01_clean.report.md"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text("\n".join(report_lines), encoding="utf-8")

    return {
        "rawCount": len(raw_items),
        "cleanedCount": len(cleaned),
        "droppedDups": len(dropped_dups),
        "quoteFixed": quote_fixed,
        "flagCounts": dict(flag_counts),
        "outPath": str(out_path),
        "reportPath": str(report_path),
    }
