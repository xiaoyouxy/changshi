import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from common import CURATED_DIR, PIPELINE_DIR, RAW_JSON_PATH
from stage1_clean import run_clean
from stage2_select import run_select
from stage3_mcq import conversion_status, export_batches, fill_passthrough, import_batches, run_api_conversion
from stage4_validate import run_validate_and_build


def parse_quotas(raw_quotas: list[str] | None) -> dict[str, int] | None:
    if not raw_quotas:
        return None
    quotas: dict[str, int] = {}
    for pair in raw_quotas:
        if "=" not in pair:
            raise ValueError(f"Invalid quota format (expected book=N): {pair}")
        bid, val = pair.split("=", 1)
        quotas[bid.strip()] = int(val.strip())
    return quotas


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="常识校本：筛选分册与单选化清洗流水线")
    sub = parser.add_subparsers(dest="command", required=True)

    p_clean = sub.add_parser("clean", help="阶段 1：规范化文本、去重并打质量标签")
    p_clean.add_argument("--input", type=Path, default=RAW_JSON_PATH)
    p_clean.add_argument("--out-dir", type=Path, default=PIPELINE_DIR)

    p_select = sub.add_parser("select", help="阶段 2：按学科分类、高频打分与 7 册切分")
    p_select.add_argument("--out-dir", type=Path, default=PIPELINE_DIR)
    p_select.add_argument("--quota", action="append", help="覆盖分册题量，如 trial=120 law=150")
    p_select.add_argument("--keep-multi", action="store_true", help="保留多选题为 multi 而非转单选")
    p_select.add_argument("--include-all", action="store_true", help="纳入清洗池全部题目至 7 册（零淘汰）")

    p_fill = sub.add_parser("fill-passthrough", help="阶段 3d：确定性填充干净的判断与翻卡题至断点缓存")
    p_fill.add_argument("--out-dir", type=Path, default=PIPELINE_DIR)

    p_export = sub.add_parser("export-batches", help="阶段 3a：导出待单选化题目批次包")
    p_export.add_argument("--out-dir", type=Path, default=PIPELINE_DIR)
    p_export.add_argument("--batch-size", type=int, default=25)
    p_export.add_argument("--book", type=str, default=None)

    p_import = sub.add_parser("import-batches", help="阶段 3b：校验并导入已转换批次至断点缓存")
    p_import.add_argument("--out-dir", type=Path, default=PIPELINE_DIR)
    p_import.add_argument("--source-dir", type=Path, default=None)

    p_api = sub.add_parser("convert-api", help="阶段 3c：调用 OpenAI 兼容或 Gemini REST API 批量单选化")
    p_api.add_argument("--out-dir", type=Path, default=PIPELINE_DIR)
    p_api.add_argument("--provider", choices=["openai", "gemini"], default="openai")
    p_api.add_argument("--model", type=str, default=None)
    p_api.add_argument("--batch-size", type=int, default=15)
    p_api.add_argument("--book", type=str, default=None)
    p_api.add_argument("--limit", type=int, default=None)

    p_status = sub.add_parser("status", help="查看各册单选化与法条核对进度")
    p_status.add_argument("--out-dir", type=Path, default=PIPELINE_DIR)

    p_validate = sub.add_parser("validate", help="阶段 4：强 Schema 校验并编译 data/curated/")
    p_validate.add_argument("--pipeline-dir", type=Path, default=PIPELINE_DIR)
    p_validate.add_argument("--curated-dir", type=Path, default=CURATED_DIR)
    p_validate.add_argument("--allow-partial", action="store_true", help="允许仅编译已完成转换的部分题目")
    p_validate.add_argument("--allow-unverified-law", action="store_true", help="法条未核对仅告警不阻断")

    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "clean":
        res = run_clean(raw_path=args.input, out_dir=args.out_dir)
    elif args.command == "select":
        res = run_select(
            out_dir=args.out_dir,
            quotas=parse_quotas(args.quota),
            keep_multi=args.keep_multi,
            include_all=args.include_all,
        )
    elif args.command == "fill-passthrough":
        res = fill_passthrough(out_dir=args.out_dir)
    elif args.command == "export-batches":
        res = export_batches(out_dir=args.out_dir, batch_size=args.batch_size, book_id=args.book)
    elif args.command == "import-batches":
        res = import_batches(out_dir=args.out_dir, source_dir=args.source_dir)
    elif args.command == "convert-api":
        res = run_api_conversion(
            out_dir=args.out_dir,
            provider=args.provider,
            model=args.model,
            batch_size=args.batch_size,
            book_id=args.book,
            limit=args.limit,
        )
    elif args.command == "status":
        res = conversion_status(out_dir=args.out_dir)
    elif args.command == "validate":
        res = run_validate_and_build(
            pipeline_dir=args.pipeline_dir,
            curated_dir=args.curated_dir,
            allow_partial=args.allow_partial,
            allow_unverified_law=args.allow_unverified_law,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0 if res["passed"] else 1
    else:
        raise AssertionError(f"Unhandled command: {args.command}")

    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
