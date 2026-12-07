from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from common import (
    BOOKS_CATALOG,
    CURATED_DIR,
    DANGLING_CHOICE_RE,
    OPTION_REF_RE,
    PIPELINE_DIR,
    RAW_SEPARATOR_RE,
    build_dedup_signature,
    canonical_stem_key,
    find_near_duplicate_pairs,
    read_json,
    write_json,
)
from stage3_mcq import load_cache


def _semantic_answer_for_dedup(question: dict):
    qtype = question["type"]
    answer = question["answer"]
    options = question.get("options")
    if qtype == "single":
        if isinstance(options, list) and isinstance(answer, int) and not isinstance(answer, bool) and 0 <= answer < len(options):
            return str(options[answer])
        return None
    if qtype == "judge":
        return answer if isinstance(answer, bool) else None
    if qtype == "recall":
        return answer if isinstance(answer, str) else None
    if qtype == "multi":
        if (
            isinstance(options, list)
            and isinstance(answer, list)
            and all(isinstance(i, int) and not isinstance(i, bool) and 0 <= i < len(options) for i in answer)
        ):
            return "、".join(str(options[i]) for i in sorted(answer))
    return None


def run_validate_and_build(
    pipeline_dir: Path = PIPELINE_DIR,
    curated_dir: Path = CURATED_DIR,
    allow_partial: bool = False,
    allow_unverified_law: bool = False,
) -> dict:
    selected = read_json(pipeline_dir / "02_selected.json")
    cache = load_cache(pipeline_dir)

    manual_rev_path = curated_dir / "revisions_manual.json"
    manual_revisions = read_json(manual_rev_path) if manual_rev_path.exists() else []

    errors: list[str] = []
    warnings: list[str] = []
    questions: list[dict] = []
    revisions: list[dict] = []
    seen_stems: dict[str, str] = {}
    seen_rev_ids: set[str] = set()
    single_answer_positions: Counter = Counter()

    missing_ids = [item["id"] for item in selected if item["id"] not in cache]
    if missing_ids and not allow_partial:
        errors.append(f"仍有 {len(missing_ids)} 题未完成单选化转换（示例：{', '.join(missing_ids[:5])}）")

    for item in selected:
        qid = item["id"]
        conv = cache.get(qid)
        if conv is None:
            continue

        qtype = conv["type"]
        stem = conv["stem"]
        options = conv["options"]
        answer = conv["answer"]
        explanation = conv["explanation"]

        if not stem or len(stem) < 5:
            errors.append(f"{qid}: 题干过短或为空")
        if RAW_SEPARATOR_RE.search(stem):
            errors.append(f"{qid}: 题干残留原始分隔符")
        if '"' in stem:
            warnings.append(f"{qid}: 题干含半角引号")

        stem_key = canonical_stem_key(stem)
        if stem_key in seen_stems:
            errors.append(f"{qid}: 与 {seen_stems[stem_key]} 题干重复")
        else:
            seen_stems[stem_key] = qid

        if not explanation or len(explanation.strip()) < 8:
            errors.append(f"{qid}: 缺少有效解析")

        if qtype == "single":
            if not isinstance(options, list) or len(options) != 4:
                errors.append(f"{qid}: 单选题 options 必须为 4 项")
            elif len(set(options)) != 4 or any(not str(o).strip() for o in options):
                errors.append(f"{qid}: 单选题 options 存在空值或重复项")
            if not isinstance(answer, int) or isinstance(answer, bool) or not (0 <= answer < 4):
                errors.append(f"{qid}: 单选题 answer 必须为 0..3 整数")
            else:
                single_answer_positions[answer] += 1
        elif qtype == "judge":
            if options != ["对", "错"]:
                errors.append(f"{qid}: 判断题 options 必须严格为 ['对', '错']")
            if not isinstance(answer, bool):
                errors.append(f"{qid}: 判断题 answer 必须为布尔值")
        elif qtype == "recall":
            if OPTION_REF_RE.search(stem):
                errors.append(f"{qid}: 问答题不得保留“下列/以下/哪一项”等选项指代措辞")
            if DANGLING_CHOICE_RE.search(stem):
                errors.append(f"{qid}: 问答题题干残留残缺选项标记")
            if not isinstance(answer, str) or not answer.strip():
                errors.append(f"{qid}: 问答题 answer 必须为非空字符串")
        elif qtype == "multi":
            if not isinstance(options, list) or len(options) < 4:
                errors.append(f"{qid}: 多选题 options 至少需要 4 项")
            if (
                not isinstance(answer, list)
                or not answer
                or not all(isinstance(i, int) and not isinstance(i, bool) and 0 <= i < len(options) for i in answer)
            ):
                errors.append(f"{qid}: 多选题 answer 必须为合法下标数组")
        else:
            errors.append(f"{qid}: 未知题型 {qtype}")

        if item["needsLawReview"] and not conv.get("lawVerified"):
            msg = f"{qid}: 涉及法条或法规但尚未标记 lawVerified=true"
            if allow_unverified_law:
                warnings.append(msg)
            else:
                errors.append(msg)

        item_revisions = []
        rev = conv.get("revision")
        if rev is not None:
            if rev["id"] in seen_rev_ids:
                errors.append(f"{qid}: 重复的修订 ID {rev['id']}")
            else:
                seen_rev_ids.add(rev["id"])
                item_revisions.append(rev)
                revisions.append(rev)

        question_record = {
            "id": qid,
            "bookId": item["bookId"],
            "type": qtype,
            "stem": stem,
            "explanation": explanation,
            "sourceRef": item["sourceRef"],
            "version": 1,
            "revisions": item_revisions,
            "answer": answer,
        }
        if qtype != "recall":
            question_record["options"] = options

        questions.append(question_record)

    sig_items = [
        (q["id"], build_dedup_signature(q["stem"], _semantic_answer_for_dedup(q)))
        for q in questions
    ]
    near_dup_errors, near_dup_warnings = find_near_duplicate_pairs(sig_items)
    for prev_id, cur_id, reason in near_dup_errors:
        errors.append(f"{cur_id}: 与 {prev_id} 存在高置信度近重复（{reason}）")
    for prev_id, cur_id, reason in near_dup_warnings:
        warnings.append(f"{cur_id}: 与 {prev_id} 存在疑似近重复（{reason}）")

    question_by_id = {q["id"]: q for q in questions}
    for mrev in manual_revisions:
        rid = mrev["id"]
        target_qid = mrev["questionId"]
        if target_qid not in question_by_id:
            warnings.append(f"手工修订 {rid} 指向的题目 {target_qid} 不在当前精选集内，已跳过")
            continue
        if rid in seen_rev_ids:
            continue
        seen_rev_ids.add(rid)
        revisions.append(mrev)
        question_by_id[target_qid]["revisions"].append(mrev)

    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    books = [
        {
            **b,
            "updatedAt": now_iso,
        }
        for b in BOOKS_CATALOG
    ]

    type_counts = Counter(q["type"] for q in questions)
    book_counts = Counter(q["bookId"] for q in questions)

    report_lines = [
        "# 阶段 4：精选发布校验报告",
        "",
        f"- 校验模式：{'部分预览 (--allow-partial)' if allow_partial else '全量严格发布'}",
        f"- 通过题目数：{len(questions)} / {len(selected)}",
        f"- 修订记录数：{len(revisions)}",
        f"- 跨册近重复检查：阻断 {len(near_dup_errors)} 对，告警 {len(near_dup_warnings)} 对",
        f"- 阻断错误：**{len(errors)}**，警告：{len(warnings)}",
        "- 题型分布：" + ("，".join(f"{k} {v}" for k, v in type_counts.most_common()) or "无"),
        "",
    ]
    if single_answer_positions:
        labels = ["A", "B", "C", "D"]
        total_single = sum(single_answer_positions.values())
        dist = "，".join(
            f"{labels[i]} {single_answer_positions[i]} ({single_answer_positions[i] * 100 / total_single:.1f}%)"
            for i in range(4)
        )
        report_lines.append(f"- 单选正确答案位置分布：{dist}")
        report_lines.append("")

    report_lines.extend([
        "## 各册产出统计",
        "",
        "| 题册 ID | 名称 | 权限 | 已产出题量 |",
        "| --- | --- | --- | --- |",
        *(
            f"| `{b['id']}` | {b['name']} | `{b['access']}` | {book_counts[b['id']]} |"
            for b in books
        ),
        "",
    ])

    if errors:
        report_lines.extend(["## 阻断错误", "", *(f"- {e}" for e in errors[:100]), ""])
    if warnings:
        report_lines.extend(["## 警告", "", *(f"- {w}" for w in warnings[:100]), ""])

    curated_dir.mkdir(parents=True, exist_ok=True)
    report_path = curated_dir / "curated.report.md"
    report_path.write_text("\n".join(report_lines), encoding="utf-8")

    passed = len(errors) == 0
    if passed:
        write_json(curated_dir / "books.json", books)
        write_json(curated_dir / "questions.json", questions)
        write_json(curated_dir / "revisions.json", revisions)

    return {
        "passed": passed,
        "questionCount": len(questions),
        "selectedCount": len(selected),
        "revisionCount": len(revisions),
        "errorCount": len(errors),
        "warningCount": len(warnings),
        "nearDupErrors": len(near_dup_errors),
        "nearDupWarnings": len(near_dup_warnings),
        "errors": errors[:20],
        "warnings": warnings[:20],
        "reportPath": str(report_path),
    }
