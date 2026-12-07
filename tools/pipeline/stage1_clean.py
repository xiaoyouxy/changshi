from collections import Counter, defaultdict
from pathlib import Path

from common import (
    DISPUTED_NOTE_RE,
    ERA_OBSOLETE_RE,
    LAW_SENSITIVE_RE,
    OPTION_REF_RE,
    PIPELINE_DIR,
    RAW_JSON_PATH,
    TRADITIONAL_CHAR_RE,
    DedupSignature,
    build_dedup_signature,
    core_trigrams,
    match_near_duplicate,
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


def _entry_quality_key(entry: dict, preserve_ids: set[str] | None) -> tuple[int, int, int, int]:
    flags = set(entry["flags"])
    return (
        1 if (preserve_ids and entry["sourceId"] in preserve_ids) else 0,
        answer_richness(entry["answer"]),
        0 if "traditional_chars" in flags else 1,
        0 if "option_ref" in flags else 1,
    )


def _index_signature(
    idx: int,
    sig: DedupSignature,
    exact_map: dict[str, int],
    by_core: dict[str, list[int]],
    by_ans: dict[str, list[int]],
    by_neg: dict[str, list[int]],
    by_trigram: dict[str, list[int]],
) -> None:
    exact_map[sig.exact_key] = idx
    by_core[sig.core_key].append(idx)
    if sig.norm_answer is not None:
        by_ans[sig.norm_answer].append(idx)
    if sig.neg_target_key is not None:
        by_neg[sig.neg_target_key].append(idx)
    for tg in core_trigrams(sig.core_key):
        by_trigram[tg].append(idx)


def run_clean(
    raw_path: Path = RAW_JSON_PATH,
    out_dir: Path = PIPELINE_DIR,
    preserve_ids: set[str] | None = None,
) -> dict:
    raw_items = read_json(raw_path)
    kept_entries: list[dict] = []
    kept_sigs: list[DedupSignature] = []
    exact_map: dict[str, int] = {}
    by_core: dict[str, list[int]] = defaultdict(list)
    by_ans: dict[str, list[int]] = defaultdict(list)
    by_neg: dict[str, list[int]] = defaultdict(list)
    by_trigram: dict[str, list[int]] = defaultdict(list)

    exact_dups: list[dict] = []
    near_dups: list[dict] = []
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
        sig = build_dedup_signature(stem, answer)

        matched_idx = exact_map.get(sig.exact_key)
        match_reason: str | None = "exact" if matched_idx is not None else None

        if matched_idx is None:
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
                reason = match_near_duplicate(kept_sigs[prev_idx], sig)
                if reason is not None:
                    matched_idx = prev_idx
                    match_reason = reason
                    break

        if matched_idx is None:
            new_idx = len(kept_entries)
            kept_entries.append(entry)
            kept_sigs.append(sig)
            _index_signature(new_idx, sig, exact_map, by_core, by_ans, by_neg, by_trigram)
            continue

        existing = kept_entries[matched_idx]
        if _entry_quality_key(entry, preserve_ids) > _entry_quality_key(existing, preserve_ids):
            kept_entries[matched_idx] = entry
            kept_sigs[matched_idx] = sig
            _index_signature(matched_idx, sig, exact_map, by_core, by_ans, by_neg, by_trigram)
            kept_item, dropped_item = entry, existing
        else:
            kept_item, dropped_item = existing, entry

        dup_record = {
            "kind": "exact" if match_reason == "exact" else "near",
            "reason": match_reason,
            "droppedId": dropped_item["sourceId"],
            "keptId": kept_item["sourceId"],
            "stem": kept_item["stem"],
            "droppedStem": dropped_item["stem"],
        }
        if match_reason == "exact":
            exact_dups.append(dup_record)
        else:
            near_dups.append(dup_record)

    cleaned = kept_entries
    out_path = out_dir / "01_cleaned.json"
    write_json(out_path, cleaned)

    flag_counts = Counter(f for item in cleaned for f in item["flags"])
    type_counts = Counter(item["rawType"] for item in cleaned)
    total_dups = len(exact_dups) + len(near_dups)

    report_lines = [
        "# 阶段 1：清洗与去重报告",
        "",
        f"- 原始输入：{len(raw_items)} 题",
        f"- 去重后留存：{len(cleaned)} 题（合并重复题干 {total_dups} 题：精确重复 {len(exact_dups)} 题，近重复 {len(near_dups)} 题）",
        f"- 引号规范修复：{quote_fixed} 题",
        "- 题型分布：" + "，".join(f"{k} {v}" for k, v in type_counts.most_common()),
        "",
        "## 质量标签统计",
        "",
        *(f"- `{k}`：{v} 题" for k, v in flag_counts.most_common()),
        "",
        "## 合并的精确重复题干",
        "",
        *(
            f"- 保留 `#{d['keptId']}`，合并 `#{d['droppedId']}`：{d['stem']}"
            for d in exact_dups
        ),
        "",
        "## 合并的近重复题干",
        "",
        *(
            f"- [{d['reason']}] 保留 `#{d['keptId']}`（{d['stem']}），合并 `#{d['droppedId']}`（{d['droppedStem']}）"
            for d in near_dups
        ),
        "",
    ]
    report_path = out_dir / "01_clean.report.md"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text("\n".join(report_lines), encoding="utf-8")

    return {
        "rawCount": len(raw_items),
        "cleanedCount": len(cleaned),
        "droppedDups": total_dups,
        "droppedExactDups": len(exact_dups),
        "droppedNearDups": len(near_dups),
        "quoteFixed": quote_fixed,
        "flagCounts": dict(flag_counts),
        "outPath": str(out_path),
        "reportPath": str(report_path),
    }
