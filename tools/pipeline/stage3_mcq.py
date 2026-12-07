import json
import os
import re
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from common import (
    DANGLING_CHOICE_RE,
    OPTION_REF_RE,
    PIPELINE_DIR,
    RAW_SEPARATOR_RE,
    normalize_stem,
    normalize_text,
    read_json,
    read_jsonl,
    shuffle_options,
    write_json,
    write_jsonl,
)

CACHE_FILENAME = "03_mcq_cache.jsonl"
VALID_REVISION_KINDS = frozenset({"correct", "law", "wording", "dispute", "verified"})
VALID_REVISION_FIELDS = frozenset({"stem", "answer", "explanation"})

CONVERSION_SYSTEM_PROMPT = """你是中国公务员考试（国考/省考）常识判断教研专家。
请将输入的原始题目批量转化为高质量、可直接上线的标准题库 JSON 数组，严格遵守以下规则：

1. targetType == "single"（单选题）：
   - 若原题干含“下列/下面/以下/哪一项/不属于/不包括”等缺选项措辞，必须补齐 4 个完整、同维度、高混淆度的选项，且只有一个正确答案。
   - 若原题为问答题，将题干润色为自然流畅的公考单选问法，保留核心考点，生成 1 个正确答案 + 3 个同类别强干扰项（长度相近、无明显凑数项）。
   - 若原题为多选题（rawType == "multi"），改写为“以下说法正确/错误的是”或“下列哪项属于/不属于……”的单选题。
   - 输出字段：`options`（长度严格为 4，顺序任意，正确答案放在 `correctOption` 或 `answerIndex` 指向的位置，系统后续会自动确定性洗牌）、`answerIndex`（0..3 整数）。

2. targetType == "judge"（判断题）：
   - 保持清晰陈述句或是非问句，核实事实与现行法条（按 2026 年现行有效法律，如《民法典》、2023 修订《公司法》、《刑法修正案（十二）》等）。
   - 输出字段：`options` 固定为 `["对", "错"]`，`answer` 为布尔值 `true` 或 `false`。

3. targetType == "recall"（翻卡题）：
   - 仅保留确实不适合拆选项的简答记忆点，题干不得出现“下列/以下/哪一项”等指代选项的措辞。
   - 输出字段：`answer`（非空字符串）。

4. 解析与法条勘误：
   - 每题必须提供简洁准确的 `explanation`（40-120 字，直击考点或法条依据）。
   - 若发现原题答案错误、法条已修订（如旧《民法通则》《合同法》《公司法》）或存在明显错别字，直接把题干与答案修正为现行正确版本，并在 `revision` 字段记录：
     `{"kind": "law"|"correct"|"wording", "field": "answer"|"stem", "before": "旧表述", "after": "现表述", "reason": "修订原因", "basis": "现行法规或权威出处", "basisUrl": null}`
   - 若原题 `needsLawReview` 为 true 且你已核对现行法条无误，设置 `"lawVerified": true`。

5. 严格输出 JSON 数组，每个元素包含：
   `{"id", "sourceId", "type", "stem", "options", "answer", "explanation", "lawVerified", "revision"}`
   - `type == "single"` 时 `answer` 为 0..3 整数，`options` 为 4 个不重复字符串。
   - `type == "judge"` 时 `answer` 为布尔值，`options` 为 `["对", "错"]`。
   - `type == "recall"` 时 `answer` 为非空字符串，`options` 为 `null`。
   - 无修订时 `revision` 为 `null`。
"""


def load_cache(out_dir: Path = PIPELINE_DIR) -> dict[str, dict]:
    rows = read_jsonl(out_dir / CACHE_FILENAME)
    return {row["id"]: row for row in rows}


def save_cache(cache: dict[str, dict], out_dir: Path = PIPELINE_DIR) -> Path:
    path = out_dir / CACHE_FILENAME
    ordered = sorted(cache.values(), key=lambda x: x["id"])
    write_jsonl(path, ordered)
    return path


def normalize_and_validate_converted(raw_entry: dict, selected_by_id: dict[str, dict]) -> dict:
    qid = raw_entry.get("id")
    if qid not in selected_by_id:
        raise ValueError(f"Unknown question id in conversion output: {qid!r}")
    src = selected_by_id[qid]

    qtype = raw_entry.get("type") or src["targetType"]
    if qtype not in ("single", "judge", "recall", "multi"):
        raise ValueError(f"{qid}: invalid type {qtype!r}")

    stem = normalize_stem(str(raw_entry.get("stem", "")))
    if len(stem) < 5:
        raise ValueError(f"{qid}: stem too short: {stem!r}")

    explanation = normalize_text(str(raw_entry.get("explanation", "")))
    if len(explanation) < 8:
        raise ValueError(f"{qid}: explanation missing or too short")

    if qtype == "single":
        raw_options = raw_entry.get("options")
        if not isinstance(raw_options, list) or len(raw_options) != 4:
            raise ValueError(f"{qid}: single question must have exactly 4 options")
        options = [normalize_text(str(o)) for o in raw_options]
        if any(not o for o in options) or len(set(options)) != 4:
            raise ValueError(f"{qid}: single options must be 4 unique non-empty strings")

        ans = raw_entry.get("answer")
        if ans is None and "answerIndex" in raw_entry:
            ans = raw_entry["answerIndex"]
        if not isinstance(ans, int) or isinstance(ans, bool) or not (0 <= ans < 4):
            raise ValueError(f"{qid}: single answer must be int 0..3, got {ans!r}")

        options, ans = shuffle_options(options, ans, seed_key=f"{qid}:{src['sourceId']}")
        answer_value = ans

    elif qtype == "judge":
        ans = raw_entry.get("answer")
        if not isinstance(ans, bool):
            raise ValueError(f"{qid}: judge answer must be boolean, got {ans!r}")
        options = ["对", "错"]
        answer_value = ans

    elif qtype == "recall":
        if OPTION_REF_RE.search(stem):
            raise ValueError(f"{qid}: recall stem cannot contain option reference wording: {stem!r}")
        ans = normalize_text(str(raw_entry.get("answer", "")))
        if not ans:
            raise ValueError(f"{qid}: recall answer cannot be empty")
        options = None
        answer_value = ans

    else:
        raw_options = raw_entry.get("options")
        ans = raw_entry.get("answer")
        if not isinstance(raw_options, list) or len(raw_options) < 4:
            raise ValueError(f"{qid}: multi question must have >= 4 options")
        options = [normalize_text(str(o)) for o in raw_options]
        if any(not o for o in options) or len(set(options)) != len(options):
            raise ValueError(f"{qid}: multi options must be unique non-empty strings")
        if (
            not isinstance(ans, list)
            or not ans
            or not all(isinstance(i, int) and not isinstance(i, bool) and 0 <= i < len(options) for i in ans)
        ):
            raise ValueError(f"{qid}: multi answer must be valid index array")
        answer_value = sorted(set(ans))

    revision = raw_entry.get("revision")
    normalized_revision = None
    if revision is not None:
        if not isinstance(revision, dict):
            raise ValueError(f"{qid}: revision must be object or null")
        kind = revision.get("kind")
        field = revision.get("field")
        if kind not in VALID_REVISION_KINDS:
            raise ValueError(f"{qid}: invalid revision kind {kind!r}")
        if field is not None and field not in VALID_REVISION_FIELDS:
            raise ValueError(f"{qid}: invalid revision field {field!r}")
        before = normalize_text(str(revision.get("before", "")))
        after = normalize_text(str(revision.get("after", "")))
        reason = normalize_text(str(revision.get("reason", "")))
        basis = normalize_text(str(revision.get("basis", "")))
        basis_url = revision.get("basisUrl")
        if not reason or not basis:
            raise ValueError(f"{qid}: revision requires non-empty reason and basis")
        normalized_revision = {
            "id": revision.get("id") or f"rev-{qid}-1",
            "questionId": qid,
            "kind": kind,
            "field": field,
            "before": before,
            "after": after,
            "reason": reason,
            "basis": basis,
            "basisUrl": basis_url if isinstance(basis_url, str) and basis_url.startswith("http") else None,
            "createdAt": revision.get("createdAt") or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }

    return {
        "id": qid,
        "bookId": src["bookId"],
        "sourceId": src["sourceId"],
        "sourceRef": src["sourceRef"],
        "type": qtype,
        "stem": stem,
        "options": options,
        "answer": answer_value,
        "explanation": explanation,
        "lawVerified": bool(raw_entry.get("lawVerified", not src["needsLawReview"])),
        "revision": normalized_revision,
    }


def export_batches(
    out_dir: Path = PIPELINE_DIR,
    batch_size: int = 25,
    book_id: str | None = None,
) -> dict:
    selected = read_json(out_dir / "02_selected.json")
    cache = load_cache(out_dir)

    pending = [
        item for item in selected
        if item["id"] not in cache and (book_id is None or item["bookId"] == book_id)
    ]

    in_dir = out_dir / "batches" / "in"
    out_batch_dir = out_dir / "batches" / "out"
    in_dir.mkdir(parents=True, exist_ok=True)
    out_batch_dir.mkdir(parents=True, exist_ok=True)

    for old_file in in_dir.glob("batch_*.json"):
        old_file.unlink()

    prompt_path = out_dir / "batches" / "CONVERSION_PROMPT.md"
    prompt_path.write_text(CONVERSION_SYSTEM_PROMPT.strip() + "\n", encoding="utf-8")

    batch_files = []
    for idx in range(0, len(pending), batch_size):
        chunk = pending[idx:idx + batch_size]
        batch_num = idx // batch_size + 1
        prefix = f"{book_id}_" if book_id else ""
        batch_path = in_dir / f"batch_{prefix}{batch_num:03d}.json"
        payload = {
            "batch": batch_num,
            "count": len(chunk),
            "bookFilter": book_id,
            "items": [
                {
                    "id": x["id"],
                    "bookId": x["bookId"],
                    "sourceId": x["sourceId"],
                    "sourceRef": x["sourceRef"],
                    "rawType": x["rawType"],
                    "targetType": x["targetType"],
                    "needsLawReview": x["needsLawReview"],
                    "flags": x["flags"],
                    "stem": x["stem"],
                    "rawAnswer": x["answer"],
                }
                for x in chunk
            ],
        }
        write_json(batch_path, payload)
        batch_files.append(str(batch_path))

    return {
        "pendingCount": len(pending),
        "cachedCount": len(cache),
        "batchCount": len(batch_files),
        "batchDir": str(in_dir),
        "outputDropDir": str(out_batch_dir),
        "promptPath": str(prompt_path),
    }


def import_batches(
    out_dir: Path = PIPELINE_DIR,
    source_dir: Path | None = None,
) -> dict:
    selected = read_json(out_dir / "02_selected.json")
    selected_by_id = {x["id"]: x for x in selected}
    cache = load_cache(out_dir)

    batch_out_dir = source_dir or (out_dir / "batches" / "out")
    if not batch_out_dir.exists():
        return {"imported": 0, "errors": [f"Directory not found: {batch_out_dir}"], "cachedCount": len(cache)}

    imported = 0
    errors: list[str] = []

    files = sorted(list(batch_out_dir.glob("*.json")) + list(batch_out_dir.glob("*.jsonl")))
    for fpath in files:
        if fpath.suffix == ".jsonl":
            entries = read_jsonl(fpath)
        else:
            parsed = read_json(fpath)
            entries = parsed["items"] if isinstance(parsed, dict) and "items" in parsed else parsed
            if not isinstance(entries, list):
                errors.append(f"{fpath.name}: expected JSON array or object with 'items'")
                continue

        for entry in entries:
            try:
                normalized = normalize_and_validate_converted(entry, selected_by_id)
                cache[normalized["id"]] = normalized
                imported += 1
            except ValueError as exc:
                errors.append(f"{fpath.name}: {exc}")

    save_cache(cache, out_dir)
    return {
        "filesProcessed": len(files),
        "imported": imported,
        "cachedCount": len(cache),
        "totalSelected": len(selected),
        "errors": errors,
    }


def _extract_json_array(raw_text: str) -> list[dict]:
    cleaned = raw_text.strip()
    fence = re.search(r"```(?:json)?\s*(\[.*\])\s*```", cleaned, re.DOTALL)
    if fence:
        cleaned = fence.group(1)
    start = cleaned.find("[")
    end = cleaned.rfind("]")
    if start == -1 or end == -1:
        raise ValueError("Model response did not contain a JSON array")
    return json.loads(cleaned[start:end + 1])


def _call_openai_compatible(items: list[dict], model: str, api_key: str, base_url: str) -> list[dict]:
    url = base_url.rstrip("/") + "/chat/completions"
    body = json.dumps({
        "model": model,
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": CONVERSION_SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(items, ensure_ascii=False)},
        ],
    }).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    content = payload["choices"][0]["message"]["content"]
    return _extract_json_array(content)


def _call_gemini_rest(items: list[dict], model: str, api_key: str) -> list[dict]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    body = json.dumps({
        "systemInstruction": {"parts": [{"text": CONVERSION_SYSTEM_PROMPT}]},
        "contents": [{"role": "user", "parts": [{"text": json.dumps(items, ensure_ascii=False)}]}],
        "generationConfig": {
            "temperature": 0.2,
            "responseMimeType": "application/json",
        },
    }).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    content = payload["candidates"][0]["content"]["parts"][0]["text"]
    return _extract_json_array(content)


def run_api_conversion(
    out_dir: Path = PIPELINE_DIR,
    provider: str = "openai",
    model: str | None = None,
    batch_size: int = 15,
    book_id: str | None = None,
    limit: int | None = None,
    max_retries: int = 3,
) -> dict:
    selected = read_json(out_dir / "02_selected.json")
    selected_by_id = {x["id"]: x for x in selected}
    cache = load_cache(out_dir)

    pending = [
        item for item in selected
        if item["id"] not in cache and (book_id is None or item["bookId"] == book_id)
    ]
    if limit is not None:
        pending = pending[:limit]

    if not pending:
        return {"converted": 0, "cachedCount": len(cache), "remaining": 0, "errors": []}

    if provider == "gemini":
        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError("Missing GEMINI_API_KEY environment variable")
        chosen_model = model or os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
    else:
        api_key = os.environ.get("OPENAI_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError("Missing OPENAI_API_KEY environment variable")
        chosen_model = model or os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
        base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")

    converted = 0
    errors: list[str] = []

    for idx in range(0, len(pending), batch_size):
        chunk = pending[idx:idx + batch_size]
        request_items = [
            {
                "id": x["id"],
                "bookId": x["bookId"],
                "sourceId": x["sourceId"],
                "rawType": x["rawType"],
                "targetType": x["targetType"],
                "needsLawReview": x["needsLawReview"],
                "stem": x["stem"],
                "rawAnswer": x["answer"],
            }
            for x in chunk
        ]

        raw_results = None
        last_err = None
        for attempt in range(1, max_retries + 1):
            try:
                if provider == "gemini":
                    raw_results = _call_gemini_rest(request_items, chosen_model, api_key)
                else:
                    raw_results = _call_openai_compatible(request_items, chosen_model, api_key, base_url)
                break
            except (urllib.error.URLError, ValueError, KeyError, json.JSONDecodeError) as exc:
                last_err = exc
                time.sleep(min(2 ** attempt, 8))

        if raw_results is None:
            errors.append(f"Batch {idx // batch_size + 1} failed: {last_err}")
            continue

        for entry in raw_results:
            try:
                normalized = normalize_and_validate_converted(entry, selected_by_id)
                cache[normalized["id"]] = normalized
                converted += 1
            except ValueError as exc:
                errors.append(str(exc))

        save_cache(cache, out_dir)

    remaining = sum(1 for x in selected if x["id"] not in cache)
    return {
        "converted": converted,
        "cachedCount": len(cache),
        "remaining": remaining,
        "errors": errors,
    }


def _is_safe_passthrough_item(item: dict) -> bool:
    if item.get("passthroughEligible") is not True:
        return False
    target_type = item.get("targetType")
    if target_type not in ("judge", "recall"):
        return False
    if item.get("needsLawReview"):
        return False
    raw_stem = str(item.get("stem", ""))
    stem = normalize_stem(raw_stem)
    if len(raw_stem.strip()) < 5 or len(stem) < 5:
        return False
    if RAW_SEPARATOR_RE.search(raw_stem) or DANGLING_CHOICE_RE.search(raw_stem):
        return False
    answer = item.get("answer")
    if target_type == "judge":
        return isinstance(answer, bool)
    if OPTION_REF_RE.search(raw_stem) or OPTION_REF_RE.search(stem):
        return False
    return isinstance(answer, str) and bool(normalize_text(answer))


def fill_passthrough(out_dir: Path = PIPELINE_DIR) -> dict:
    selected = read_json(out_dir / "02_selected.json")
    selected_by_id = {x["id"]: x for x in selected}
    cache = load_cache(out_dir)

    filled = 0
    filled_by_type: Counter = Counter()

    for item in selected:
        qid = item["id"]
        if qid in cache:
            continue
        if not _is_safe_passthrough_item(item):
            continue

        target_type = item["targetType"]
        if target_type == "judge":
            ans = bool(item["answer"])
            raw_entry = {
                "id": qid,
                "sourceId": item["sourceId"],
                "type": "judge",
                "stem": item["stem"],
                "options": ["对", "错"],
                "answer": ans,
                "explanation": f"本题为常识判断题，参考答案为「{'对' if ans else '错'}」（出处：{item['sourceRef']}）。",
                "lawVerified": True,
                "revision": None,
            }
        else:
            ans_str = str(item["answer"])
            raw_entry = {
                "id": qid,
                "sourceId": item["sourceId"],
                "type": "recall",
                "stem": item["stem"],
                "options": None,
                "answer": ans_str,
                "explanation": f"参考答案：{ans_str}（出处：{item['sourceRef']}，适用于翻卡自测与考前速览）。",
                "lawVerified": True,
                "revision": None,
            }

        normalized = normalize_and_validate_converted(raw_entry, selected_by_id)
        cache[qid] = normalized
        filled += 1
        filled_by_type[target_type] += 1

    if filled > 0:
        save_cache(cache, out_dir)

    remaining = sum(1 for item in selected if item["id"] not in cache)
    return {
        "filled": filled,
        "filledByType": dict(filled_by_type),
        "cachedCount": len(cache),
        "remainingForLlm": remaining,
    }


def conversion_status(out_dir: Path = PIPELINE_DIR) -> dict:
    selected_path = out_dir / "02_selected.json"
    if not selected_path.exists():
        return {"selected": 0, "cached": 0, "remaining": 0, "byBook": {}}
    selected = read_json(selected_path)
    cache = load_cache(out_dir)

    by_book: dict[str, dict] = {}
    for item in selected:
        bid = item["bookId"]
        stat = by_book.setdefault(bid, {"selected": 0, "cached": 0, "lawPending": 0, "revisions": 0})
        stat["selected"] += 1
        conv = cache.get(item["id"])
        if conv is not None:
            stat["cached"] += 1
            if conv.get("revision") is not None:
                stat["revisions"] += 1
            if item["needsLawReview"] and not conv.get("lawVerified"):
                stat["lawPending"] += 1
        elif item["needsLawReview"]:
            stat["lawPending"] += 1

    types = Counter(v["type"] for v in cache.values())
    return {
        "selected": len(selected),
        "cached": len(cache),
        "remaining": len(selected) - len(cache),
        "cachedTypes": dict(types),
        "byBook": by_book,
    }
