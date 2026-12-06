# 常识校本 (`changshi-xiaoben`) verification map

This directory is the maintained source for verifying user-facing behavior in `changshi-xiaoben`. Read this index before driving the app, then follow the matching feature file.

## Baseline preconditions

- Start an isolated run with `.agents/skills/verify-changshi-xiaoben/scripts/control-changshi launch <run_id>`.
- Confirm `control-changshi doctor <run_id>` passes with `http://127.0.0.1:5173`, `http://127.0.0.1:3001`, matching git SHA, and 11 PostgreSQL tables in `changshi_verify_<run_id>`.
- Resize the browser to `390×844` CSS pixels before driving mobile PWA journeys.
- Never drive an instance not started by this run.

## Driving conventions

- Start each feature journey from `http://127.0.0.1:5173/` unless its preconditions specify another entry URL.
- Target UI elements by ARIA role and accessible name (`link "练习"`, `button "← 返回"`, `navigation "主导航"`) rather than CSS class names or DOM order.
- Save all proof artifacts under `/tmp/changshi-verify-evidence/<run_id>/<feature-id>/`.
- Keep tracked `data/` untouched when exercising CLI pipeline commands; pass `--out-dir` inside `/tmp/changshi-verify-runs/<run_id>/`.
- Run `control-changshi cleanup <run_id>` after verification and confirm `/tmp/changshi-verify-evidence/<run_id>/` still holds the captured files.

## Proof and skip reporting

- Capture both the user action and the resulting state.
- UI proof includes an ARIA snapshot, a screenshot with the app identity (`常识校本` or sub-page title) visible, and a console-error check.
- API and CLI proof includes the literal command, status/exit code, and response body or stdout/stderr.
- Mutation proof verifies persisted storage (PostgreSQL or Dexie/IndexedDB) in addition to visible UI feedback.
- Report any blocked entry point with the attempted command and unmet precondition; never claim a skipped entry point passed via another path.

## Feature entry contract

Each feature file begins with an H1 title and one summary paragraph, followed by exactly four H2 sections in order:

1. `Sub-features` — short IDs with one line per user-visible behavior.
2. `How to get to it (user POV)` — every user entry point.
3. `Driving it with <harness>` — starts with `Preconditions:` and pairs each user action with an exact command/tool call and observable result.
4. `Gotchas` — real traps and current repo preconditions that can invalidate a run.

## Features

- [Home shell and live API health](./home-health.md) covers initial load at `/`, live `/api/health` badge rendering, and primary tab bar layout.
- [Tab and sub-page navigation](./navigation-shells.md) covers switching between `首页` / `练习` / `我的`, entering immersive sub-pages (`/quiz`, `/summary`, `/skim`, `/unlock`), `← 返回` behavior, and unknown-route fallback.
- [API contract and database schema](./api-contract.md) covers `/api/health`, `/api/openapi.json`, current 501 module stubs (`books`, `auth`, `reviews`, `unlock`), and PostgreSQL table presence.
- [Content pipeline CLI](./content-pipeline.md) covers isolated `tools/pipeline/run_pipeline.py` status checks and pipeline unit/roundtrip verification.

> Current repo stage (`6f44b4d`): quiz answering, FSRS summary scheduling, skim masking, email auth, and activation-code unlock are skeleton placeholders (API routes return `501 NOT_IMPLEMENTED`, `db:seed` is a stub). Expand this map via `/maintain-verification-skill` as `PR-01` through `PR-10` land.
