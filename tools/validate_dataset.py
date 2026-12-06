"""Validate curated or fixture Phase 1 datasets before seeding into PostgreSQL.

Usage:
  python3 -I tools/validate_dataset.py <books.json> <questions.json> [revisions.json]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

VALID_BOOK_ACCESS = frozenset({"free", "paid"})
VALID_QUESTION_TYPES = frozenset({"single", "judge", "recall", "multi"})
VALID_REVISION_KINDS = frozenset({"correct", "law", "wording", "dispute", "verified"})
VALID_REVISION_FIELDS = frozenset({None, "stem", "answer", "explanation"})

RAW_SEPARATOR_RE = re.compile(r"->|——|答[:：]")
DANGLING_CHOICE_RE = re.compile(r"(?:^|\s)[A-D][\.、．]")


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_non_empty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_valid_iso_datetime(value: Any) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    normalized = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return False
    return parsed.tzinfo is not None


def _is_valid_url(value: Any) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    parsed = urlparse(value)
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def _is_valid_revision_value(value: Any) -> bool:
    if isinstance(value, (str, bool)):
        return True
    if isinstance(value, (int, float)):
        return True
    if isinstance(value, list):
        return all(_is_int(item) for item in value)
    return False


def _validate_revision_object(
    rev: Any,
    label: str,
    question_ids: set[str],
    errors: list[str],
    expected_question_id: str | None = None,
) -> tuple[str | None, dict[str, Any] | None]:
    if not isinstance(rev, dict):
        errors.append(f"{label}: revision must be an object")
        return None, None

    rid = rev.get("id")
    if not _is_non_empty_str(rid):
        errors.append(f"{label}: missing or empty revision id")
        rid = None

    qid = rev.get("questionId")
    if not _is_non_empty_str(qid):
        errors.append(f"{label}: missing or empty questionId")
    else:
        if expected_question_id is not None and qid != expected_question_id:
            errors.append(
                f"{label}: embedded revision questionId '{qid}' does not match parent '{expected_question_id}'"
            )
        if qid not in question_ids:
            errors.append(f"{label}: revision references unknown questionId '{qid}'")

    kind = rev.get("kind")
    if kind not in VALID_REVISION_KINDS:
        errors.append(f"{label}: invalid kind '{kind}'")

    field = rev.get("field")
    if field not in VALID_REVISION_FIELDS:
        errors.append(f"{label}: invalid field '{field}'")

    if "before" not in rev or not _is_valid_revision_value(rev["before"]):
        errors.append(f"{label}: invalid 'before' value")
    if "after" not in rev or not _is_valid_revision_value(rev["after"]):
        errors.append(f"{label}: invalid 'after' value")

    for text_key in ("beforeText", "afterText"):
        if text_key in rev and rev[text_key] is not None and not isinstance(rev[text_key], str):
            errors.append(f"{label}: '{text_key}' must be a string when provided")

    if not _is_non_empty_str(rev.get("reason")):
        errors.append(f"{label}: missing or empty reason")
    if not _is_non_empty_str(rev.get("basis")):
        errors.append(f"{label}: missing or empty basis")

    basis_url = rev.get("basisUrl")
    if basis_url is not None and not _is_valid_url(basis_url):
        errors.append(f"{label}: invalid basisUrl '{basis_url}'")

    if not _is_valid_iso_datetime(rev.get("createdAt")):
        errors.append(f"{label}: invalid ISO-8601 createdAt '{rev.get('createdAt')}'")

    return rid, rev


def validate_dataset(
    books: Any,
    questions: Any,
    revisions: Any = None,
    *,
    expected_books: int = 5,
    min_questions: int = 1,
) -> tuple[list[str], dict[str, Any]]:
    errors: list[str] = []

    if not isinstance(books, list) or not books:
        errors.append("books.json must be a non-empty JSON array")
        return errors, {}

    if not isinstance(questions, list) or not questions:
        errors.append("questions.json must be a non-empty JSON array")
        return errors, {}

    if expected_books > 0 and len(books) != expected_books:
        errors.append(f"expected {expected_books} books, found {len(books)}")

    if len(questions) < min_questions:
        errors.append(f"expected at least {min_questions} questions, found {len(questions)}")

    book_ids: set[str] = set()
    free_books = 0
    paid_books = 0

    for idx, book in enumerate(books):
        label = f"books[{idx}]"
        if not isinstance(book, dict):
            errors.append(f"{label}: book entry must be an object")
            continue

        bid = book.get("id")
        if not _is_non_empty_str(bid):
            errors.append(f"{label}: missing or empty book id")
        elif bid in book_ids:
            errors.append(f"{label}: duplicate book id '{bid}'")
        else:
            book_ids.add(bid)

        if not _is_non_empty_str(book.get("name")):
            errors.append(f"{label} ({bid}): missing or empty name")
        if not isinstance(book.get("description"), str):
            errors.append(f"{label} ({bid}): description must be a string")

        access = book.get("access")
        if access not in VALID_BOOK_ACCESS:
            errors.append(f"{label} ({bid}): invalid access '{access}'")
        elif access == "free":
            free_books += 1
        else:
            paid_books += 1

        sort_val = book.get("sort")
        if not _is_int(sort_val) or sort_val < 0:
            errors.append(f"{label} ({bid}): sort must be a non-negative integer")

        version = book.get("version")
        if not _is_int(version) or version < 1:
            errors.append(f"{label} ({bid}): version must be an integer >= 1")

        if not _is_valid_iso_datetime(book.get("updatedAt")):
            errors.append(f"{label} ({bid}): invalid ISO-8601 updatedAt '{book.get('updatedAt')}'")

    if free_books < 1:
        errors.append("dataset must contain at least 1 free book")
    if expected_books >= 2 and paid_books < 1:
        errors.append("dataset must contain at least 1 paid book")

    question_ids: set[str] = set()
    question_count_by_book: Counter[str] = Counter()
    type_counts: Counter[str] = Counter()
    embedded_revisions_by_id: dict[str, dict[str, Any]] = {}

    for idx, q in enumerate(questions):
        label = f"questions[{idx}]"
        if not isinstance(q, dict):
            errors.append(f"{label}: question entry must be an object")
            continue

        qid = q.get("id")
        if not _is_non_empty_str(qid):
            errors.append(f"{label}: missing or empty question id")
            qid_str = label
        elif qid in question_ids:
            errors.append(f"{label}: duplicate question id '{qid}'")
            qid_str = qid
        else:
            question_ids.add(qid)
            qid_str = qid

        bid = q.get("bookId")
        if not _is_non_empty_str(bid) or bid not in book_ids:
            errors.append(f"{qid_str}: references unknown bookId '{bid}'")
        else:
            question_count_by_book[bid] += 1

        stem = q.get("stem")
        if not _is_non_empty_str(stem) or len(stem.strip()) < 4:
            errors.append(f"{qid_str}: stem is empty or too short")
        elif RAW_SEPARATOR_RE.search(stem):
            errors.append(f"{qid_str}: stem contains raw PDF separator")

        explanation = q.get("explanation")
        if not _is_non_empty_str(explanation):
            errors.append(f"{qid_str}: explanation must be a non-empty string")

        source_ref = q.get("sourceRef")
        if source_ref is not None and not _is_non_empty_str(source_ref):
            errors.append(f"{qid_str}: sourceRef must be null or a non-empty string")

        version = q.get("version")
        if not _is_int(version) or version < 1:
            errors.append(f"{qid_str}: version must be an integer >= 1")

        qtype = q.get("type")
        if qtype not in VALID_QUESTION_TYPES:
            errors.append(f"{qid_str}: invalid question type '{qtype}'")
            continue

        type_counts[qtype] += 1
        options = q.get("options")
        answer = q.get("answer")

        if qtype == "single":
            if not isinstance(options, list) or len(options) < 4:
                errors.append(f"{qid_str}: single question must have at least 4 options")
            else:
                stripped = [opt.strip() if isinstance(opt, str) else "" for opt in options]
                if any(not isinstance(opt, str) or not opt.strip() for opt in options):
                    errors.append(f"{qid_str}: single question has empty or non-string option")
                if len(set(stripped)) != len(stripped):
                    errors.append(f"{qid_str}: single question has duplicate options")
                if not _is_int(answer) or not (0 <= answer < len(options)):
                    errors.append(
                        f"{qid_str}: single question answer {answer!r} is out of range 0..{len(options) - 1}"
                    )
        elif qtype == "judge":
            if options != ["对", "错"]:
                errors.append(f"{qid_str}: judge question options must be ['对', '错']")
            if not isinstance(answer, bool):
                errors.append(f"{qid_str}: judge question answer must be boolean")
        elif qtype == "multi":
            if not isinstance(options, list) or len(options) < 2:
                errors.append(f"{qid_str}: multi question must have at least 2 options")
            else:
                stripped = [opt.strip() if isinstance(opt, str) else "" for opt in options]
                if any(not isinstance(opt, str) or not opt.strip() for opt in options):
                    errors.append(f"{qid_str}: multi question has empty or non-string option")
                if len(set(stripped)) != len(stripped):
                    errors.append(f"{qid_str}: multi question has duplicate options")
                if (
                    not isinstance(answer, list)
                    or not answer
                    or not all(_is_int(i) and 0 <= i < len(options) for i in answer)
                    or len(set(answer)) != len(answer)
                ):
                    errors.append(f"{qid_str}: multi question answer must be unique in-range indices")
        elif qtype == "recall":
            if options is not None:
                errors.append(f"{qid_str}: recall question must not define options")
            if not _is_non_empty_str(answer):
                errors.append(f"{qid_str}: recall question answer must be a non-empty string")
            if isinstance(stem, str) and DANGLING_CHOICE_RE.search(stem):
                errors.append(f"{qid_str}: recall stem contains malformed inline choice markers")

    for bid in sorted(book_ids):
        if question_count_by_book[bid] == 0:
            errors.append(f"book '{bid}' has 0 questions")

    for idx, q in enumerate(questions):
        if not isinstance(q, dict):
            continue
        qid = q.get("id")
        embedded = q.get("revisions")
        if embedded is None:
            continue
        if not isinstance(embedded, list):
            errors.append(f"{qid or f'questions[{idx}]'}: revisions must be a list")
            continue
        for r_idx, rev in enumerate(embedded):
            rid, parsed = _validate_revision_object(
                rev,
                f"{qid}.revisions[{r_idx}]",
                question_ids,
                errors,
                expected_question_id=qid if isinstance(qid, str) else None,
            )
            if rid is not None and parsed is not None:
                if rid in embedded_revisions_by_id:
                    errors.append(f"duplicate embedded revision id '{rid}'")
                else:
                    embedded_revisions_by_id[rid] = parsed

    standalone_rev_ids: set[str] = set()
    if revisions is not None:
        if not isinstance(revisions, list):
            errors.append("revisions.json must be a JSON array")
        else:
            for r_idx, rev in enumerate(revisions):
                rid, parsed = _validate_revision_object(
                    rev, f"revisions[{r_idx}]", question_ids, errors
                )
                if rid is None or parsed is None:
                    continue
                if rid in standalone_rev_ids:
                    errors.append(f"duplicate revision id '{rid}' in revisions file")
                else:
                    standalone_rev_ids.add(rid)
                if rid in embedded_revisions_by_id and embedded_revisions_by_id[rid] != parsed:
                    errors.append(
                        f"revision '{rid}' differs between questions file and revisions file"
                    )

    total_revisions = len(standalone_rev_ids | set(embedded_revisions_by_id.keys()))
    summary = {
        "books": len(books),
        "freeBooks": free_books,
        "paidBooks": paid_books,
        "questions": len(questions),
        "questionsByBook": dict(question_count_by_book),
        "questionsByType": dict(type_counts),
        "revisions": total_revisions,
    }
    return errors, summary


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate Phase 1 dataset files.")
    parser.add_argument("books_json", type=Path)
    parser.add_argument("questions_json", type=Path)
    parser.add_argument("revisions_json", nargs="?", type=Path, default=None)
    parser.add_argument("--min-questions", type=int, default=1)
    parser.add_argument("--expected-books", type=int, default=5)
    args = parser.parse_args(argv)

    try:
        books = _load_json(args.books_json)
        questions = _load_json(args.questions_json)
        revisions = _load_json(args.revisions_json) if args.revisions_json is not None else None
    except (OSError, json.JSONDecodeError) as exc:
        print(f"Dataset validation failed: {exc}", file=sys.stderr)
        return 1

    errors, summary = validate_dataset(
        books,
        questions,
        revisions,
        expected_books=args.expected_books,
        min_questions=args.min_questions,
    )

    if errors:
        print(f"Dataset validation failed with {len(errors)} error(s):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(
        f"Dataset valid: {summary['books']} books "
        f"({summary['freeBooks']} free, {summary['paidBooks']} paid), "
        f"{summary['questions']} questions, {summary['revisions']} revisions"
    )
    print(f"  By book: {summary['questionsByBook']}")
    print(f"  By type: {summary['questionsByType']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
