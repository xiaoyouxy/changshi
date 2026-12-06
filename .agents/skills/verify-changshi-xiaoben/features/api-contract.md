# API contract and database schema

The `@changshi/server` HTTP API exposes live health and OpenAPI 3.1 metadata through the Vite proxy, returns structured `501 NOT_IMPLEMENTED` envelopes for unbuilt Phase 1 modules, and binds against an isolated 11-table PostgreSQL schema.

## Sub-features

- `api-health` returns HTTP `200` with `{status: "ok", service: "changshi-server", timestamp}` on `GET /api/health`.
- `api-openapi` returns HTTP `200` with an OpenAPI `3.1.0` JSON document naming `Changshi Xiaoben API` and `/api/health`.
- `api-stubs` returns HTTP `501` with `{error: "NOT_IMPLEMENTED", module}` for `/api/books`, `/api/auth/login`, `/api/reviews`, and `/api/unlock` (until replaced by PR-03/04/05).
- `db-schema-tables` provisions all 11 Drizzle schema tables in the disposable verification database `changshi_verify_<run_id>`.

## How to get to it (user POV)

- Browser clients call `/api/*` relative to `http://127.0.0.1:5173`.
- API consumers and operators call `GET /api/health` and `GET /api/openapi.json` via `http://127.0.0.1:5173/api/*` (proxied) or `http://127.0.0.1:3001/api/*` (direct).

## Driving it with control-changshi

Preconditions:

- `control-changshi launch <run_id>` succeeded and `control-changshi doctor <run_id>` passed.
- Evidence directory `/tmp/changshi-verify-evidence/<run_id>/api-contract` exists (`mkdir -p`).

- **Check health via proxy.** Run `.agents/skills/verify-changshi-xiaoben/scripts/control-changshi api <run_id> GET /api/health | tee /tmp/changshi-verify-evidence/<run_id>/api-contract/health.http`. Response starts with `HTTP/1.1 200 OK` and JSON body contains `"status":"ok"` and `"service":"changshi-server"`.
- **Check OpenAPI document.** Run `.agents/skills/verify-changshi-xiaoben/scripts/control-changshi api <run_id> GET /api/openapi.json | tee /tmp/changshi-verify-evidence/<run_id>/api-contract/openapi.http`. Response is `200 OK` with `"openapi":"3.1.0"` and `"/api/health"`.
- **Check current stub routes.** Run:
  ```bash
  {
    .agents/skills/verify-changshi-xiaoben/scripts/control-changshi api <run_id> GET /api/books
    echo ""
    .agents/skills/verify-changshi-xiaoben/scripts/control-changshi api <run_id> POST /api/auth/login
    echo ""
    .agents/skills/verify-changshi-xiaoben/scripts/control-changshi api <run_id> POST /api/reviews
    echo ""
    .agents/skills/verify-changshi-xiaoben/scripts/control-changshi api <run_id> POST /api/unlock
  } | tee /tmp/changshi-verify-evidence/<run_id>/api-contract/stubs.http
  ```
  Each route returns `501 Not Implemented` with matching `"module"` (`books`, `auth`, `reviews`, `unlock`).
- **Verify PostgreSQL schema side effect.** Run `psql "postgres://$(id -un)@localhost:5432/changshi_verify_<run_id>" -c "\dt" | tee /tmp/changshi-verify-evidence/<run_id>/api-contract/tables.txt`. Output lists all 11 tables (`activation_code`, `app_user`, `book`, `card_state`, `device_session`, `email_code`, `entitlement`, `points_ledger`, `question`, `question_revision`, `review_log`).

## Gotchas

- `server/scripts/seed.ts` and `server/scripts/generate-codes.ts` are currently skeleton stubs that exit `0` without inserting rows. Do not assert non-zero row counts until PR-02/PR-04 implement seeding and code generation.
- Always test through `control-changshi api` (port `5173`) at least once so Vite proxy regressions surface alongside direct server tests.
