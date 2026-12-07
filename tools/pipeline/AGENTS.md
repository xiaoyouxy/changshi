# `tools/pipeline` 代理指南

常识题库清洗、分册、单选化与强 Schema 校验流水线，入口为 `tools/pipeline/run_pipeline.py`。

## 运行约束

- 管线脚本全部基于 Python 3 标准库，统一使用隔离模式 `python3 -I` 执行，不引入第三方 pip 依赖或虚拟环境。
- 源 PDF 导入脚本 `tools/import_pdf.py` 依赖系统命令 `pdftotext`（poppler），其余 `tools/pipeline/*.py` 无外部二进制依赖。
- 执行验证或试跑命令时，显式传入临时 `--out-dir`（及 `validate` 时的 `--curated-dir`），避免污染仓库已跟踪的 `data/pipeline/` 与 `data/curated/` 文件。

## 数据目录与发布契约

- `data/raw/` 存放原始 PDF，已在 `.gitignore` 中忽略。
- `data/fixtures/` 是第一期确定性测试夹具（供自动化测试与 E2E 使用）；`data/curated/` 是管线编译出的发布题库，也是 `pnpm db:seed` 的默认输入。
- 产物必须同时通过 Python 校验（`stage4_validate.py`）和 TypeScript 共享契约测试（`shared/test/curated-contract.test.ts`）。

四阶段按以下顺序执行：

1. `clean`（`tools/pipeline/stage1_clean.py`）：规范化文本、去重并打质量标签。
2. `select`（`tools/pipeline/stage2_select.py`）：学科分类、高频打分与分册切分。
3. `export-batches`、`import-batches` 或 `convert-api`（`tools/pipeline/stage3_mcq.py`，转换提示词见 `data/pipeline/batches/CONVERSION_PROMPT.md`）：单选化与断点缓存。
4. `validate`（`tools/pipeline/stage4_validate.py`）：强 Schema 校验并输出到 `data/curated/`。

## 验证命令

- 管线单测：`pnpm pipeline:test`
- PDF 导入单测：`python3 -I -m unittest discover -s tools -p 'test_import_pdf.py' -v`
- 共享契约与精选库校验：`pnpm --filter @changshi/shared test`
