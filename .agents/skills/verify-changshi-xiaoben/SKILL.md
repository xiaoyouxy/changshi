---
name: verify-changshi-xiaoben
description: Drive the live 常识校本 (changshi-xiaoben) web PWA, Hono API, and Python content pipeline in an isolated environment to prove user-facing behavior. Use when verifying UI routes, API responses, database schema state, or pipeline CLI changes before claiming work is done.
---

# Verify 常识校本 (`changshi-xiaoben`)

End-to-end verification skill for the `changshi-xiaoben` monorepo (`@changshi/web` React/Vite PWA + `@changshi/server` Hono/Drizzle/PostgreSQL API + `tools/pipeline` Python CLI).

Read [`features/README.md`](features/README.md) before driving a journey, then follow the matching feature file in [`features/`](features/).

## Surfaces and isolation

- **Primary surface:** Mobile-first web PWA (`@changshi/web`, `390×844` design viewport) served on `http://127.0.0.1:5173`, proxying `/api/*` to `@changshi/server` on `http://127.0.0.1:3001`.
- **Secondary surfaces:** HTTP JSON API (`/api/health`, `/api/openapi.json`, and module routes) and Python content CLI (`tools/pipeline/run_pipeline.py`).
- **Isolation constraint:** `web/vite.config.ts` hardcodes `proxy['/api'] = 'http://localhost:3001'`, so **two verification instances cannot run side by side**. `control-changshi launch` checks ports `3001` and `5173` and refuses to start if either is occupied. Never drive a user's existing dev server.
- **Database isolation:** Each run creates a disposable local PostgreSQL database (`changshi_verify_<run_id>`) on `localhost:5432` and drops it on cleanup, leaving the developer's `changshi_xiaoben` database untouched.

## Launch

Run the bundled control helper to provision an empty disposable database, push the Drizzle schema (11 tables), run `pnpm db:seed`, and start `@changshi/server` + `@changshi/web`:

```bash
.agents/skills/verify-changshi-xiaoben/scripts/control-changshi launch <run_id>
```

`<run_id>` is optional (auto-generated if omitted). Launch succeeds only after all four readiness checks pass:
1. `server.log` emits `changshi-server listening on http://localhost:3001`.
2. Direct `GET http://127.0.0.1:3001/api/health` returns HTTP 200 with `"status":"ok"`.
3. Proxied `GET http://127.0.0.1:5173/api/health` returns HTTP 200 with `"status":"ok"`.
4. `GET http://127.0.0.1:5173/` returns HTTP 200 with `<title>常识校本</title>`.

If launch fails at any step, it tears down its own processes and disposable DB before exiting non-zero.

> Note: When `db:migrate` replaces `db:push` in later Phase 1 PRs, update `control-changshi` via `/maintain-verification-skill`.

## Doctor

Run this read-only check before driving any feature, and whenever anything looks off:

```bash
.agents/skills/verify-changshi-xiaoben/scripts/control-changshi doctor <run_id>
```

Doctor verifies all of the following without mutating state:
- Both recorded process groups are alive and own TCP listeners on `3001` and `5173`.
- Current `git rev-parse --short HEAD` matches the revision launched.
- Direct `/api/health`, proxied `/api/health`, `/api/openapi.json` (`3.1.0`), and `/` HTML title all respond cleanly.
- The disposable PostgreSQL database contains all 11 schema tables (`book`, `question`, `question_revision`, `app_user`, `email_code`, `device_session`, `activation_code`, `entitlement`, `review_log`, `card_state`, `points_ledger`).

Stop and relaunch if doctor fails.

## Drive

### Browser UI (Playwright MCP)

Use Playwright MCP (`playwright` server) against `http://127.0.0.1:5173` after setting the mobile viewport:

1. `browser_resize` with `{"width": 390, "height": 844}` (matches the app's mobile design target).
2. `browser_navigate` to `http://127.0.0.1:5173/`.
3. `browser_snapshot` to inspect the accessibility tree and obtain element refs.
4. `browser_click` / `browser_fill_form` / `browser_type` using stable ARIA handles (`link "练习"`, `link "进入答题页"`, `button "← 返回"`, `navigation "主导航"`). Avoid CSS positions or coordinates.
5. `browser_console_messages` (`{"level": "error"}`) and `browser_network_requests` (`{"static": false}`) to assert zero unexpected console errors and verify real `/api/*` traffic.
6. Close the browser session with `browser_close` when finished.

If Playwright MCP is unavailable in the current harness, use Antigravity's `browser` subagent against `http://127.0.0.1:5173/` following the same ARIA handles and saving screenshots into `EVIDENCE_DIR`.

### HTTP API

Send requests through the verified Vite proxy so CORS/proxy behavior matches the browser:

```bash
.agents/skills/verify-changshi-xiaoben/scripts/control-changshi api <run_id> GET /api/health
```

### Content pipeline CLI

Run pipeline commands against an isolated `--out-dir` under `/tmp/changshi-verify-runs/<run_id>/pipeline-out` so tracked files under `data/` stay clean:

```bash
python3 -I tools/pipeline/run_pipeline.py status --out-dir /tmp/changshi-verify-runs/<run_id>/pipeline-out
```

## Evidence

Store all proof artifacts in the run's persistent evidence directory printed by `launch`:

```text
/tmp/changshi-verify-evidence/<run_id>/
```

Proof standards:
- **Real user path only:** Drive clickable links, buttons, forms, and public HTTP routes—never internal React state setters or test-only hooks.
- **Action + resulting state:** Capture both the trigger (or pre-action snapshot) and the resulting UI state, not just a single final screenshot.
- **UI proof:** Call `browser_snapshot` (`{}`) and `browser_take_screenshot` (`{"scale": "css", "fullPage": true}`) without passing a `/tmp` `filename` (Playwright MCP restricts direct writes outside its temp output root). Archive the returned Playwright temp paths into `EVIDENCE_DIR` with:
  ```bash
  .agents/skills/verify-changshi-xiaoben/scripts/control-changshi save <run_id> <feature> <playwright-output-path> <dest-filename>
  ```
  Always include console error check output (`browser_console_messages` with `{"level": "error"}`).
- **API/CLI proof:** Save exact command, HTTP status + body (or stdout/stderr + exit code), and database verification output (`psql` row/table check) under `EVIDENCE_DIR`.
- **Side effects:** Verify persisted state (PostgreSQL rows, IndexedDB/Dexie records, or generated output files) alongside visible UI text.
- **Honest preconditions:** If seed data or unimplemented routes block a journey, record the failure and the unmet precondition in the feature's `Gotchas` rather than weakening the test.

## Cleanup

Always run cleanup when finished—including after failed runs:

```bash
.agents/skills/verify-changshi-xiaoben/scripts/control-changshi cleanup <run_id>
```

Cleanup:
- Sends `SIGTERM` (then `SIGKILL` fallback) strictly to the exact process groups recorded in `state.env`—never kills by process name (`pkill`/`killall`).
- Drops only the disposable database `changshi_verify_<run_id>`.
- Deletes `/tmp/changshi-verify-runs/<run_id>` (scratch state and server/web logs).
- **Preserves `/tmp/changshi-verify-evidence/<run_id>` untouched** and prints its file count so you can confirm proof survived teardown.

## Helpers

- [scripts/control-changshi](scripts/control-changshi) — Executable lifecycle helper (`launch`, `doctor`, `api`, `save`, `cleanup`). Every command is shown verbatim above.
- [features/README.md](features/README.md) — Feature map index and verification contract.
