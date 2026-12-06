# Content pipeline CLI

Operators run the Python content pipeline (`tools/pipeline/run_pipeline.py`) to inspect curation status, clean raw question pools, select per-book quotas, and validate curated datasets without mutating tracked repository data during verification.

## Sub-features

- `pipeline-help` prints the supported subcommands (`clean`, `select`, `export-batches`, `import-batches`, `convert-api`, `status`, `validate`).
- `pipeline-status` reports per-book conversion and verification progress against a target output directory.
- `pipeline-roundtrip` validates deterministic cleaning, option shuffling, and roundtrip validation via the pipeline test suite.

## How to get to it (user POV)

- Run `pnpm pipeline:status`, `pnpm pipeline:clean`, `pnpm pipeline:select`, `pnpm pipeline:validate`, or `pnpm pipeline:test` from the repository root.
- Run `python3 -I tools/pipeline/run_pipeline.py <subcommand> --out-dir <dir>` directly for isolated runs.

## Driving it with control-changshi

Preconditions:

- Evidence directory `/tmp/changshi-verify-evidence/<run_id>/content-pipeline` and scratch dir `/tmp/changshi-verify-runs/<run_id>/pipeline-out` exist (`mkdir -p`).

- **Inspect CLI help.** Run `python3 -I tools/pipeline/run_pipeline.py --help | tee /tmp/changshi-verify-evidence/<run_id>/content-pipeline/help.txt`. Exit code is `0` and lists `clean`, `select`, `export-batches`, `import-batches`, `convert-api`, `status`, `validate`.
- **Check status against an isolated directory.** Run `python3 -I tools/pipeline/run_pipeline.py status --out-dir /tmp/changshi-verify-runs/<run_id>/pipeline-out | tee /tmp/changshi-verify-evidence/<run_id>/content-pipeline/status.txt`. Command exits cleanly and writes zero files inside tracked `data/`.
- **Run end-to-end pipeline roundtrip tests.** Run `pnpm pipeline:test 2>&1 | tee /tmp/changshi-verify-evidence/<run_id>/content-pipeline/unittest.txt`. Exit code is `0` and all tests pass (`test_end_to_end_pipeline_roundtrip` included).
- **Verify no tracked data mutation.** Run `git status --short data/`. Output is empty (or unchanged from before the run).

## Gotchas

- `pnpm pipeline:clean` and `pnpm pipeline:select` read from `data/raw/` (gitignored) and write into `data/pipeline/` by default. Always pass `--out-dir` under `/tmp/changshi-verify-runs/<run_id>/` during verification so local curation artifacts are not overwritten.
- `convert-api` makes live outbound LLM API calls. Never invoke `convert-api` during routine verification.
