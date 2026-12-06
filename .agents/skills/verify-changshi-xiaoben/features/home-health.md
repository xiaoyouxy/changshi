# Home shell and live API health

Opening 常识校本 at `/` loads the mobile-first shell, fetches live backend health through the `/api/health` proxy, and exposes primary tab navigation plus direct links into the quiz and unlock sub-pages.

## Sub-features

- `home-shell-render` renders the `常识校本` heading, main card, and `主导航` tab bar with exactly `首页`, `练习`, and `我的` (no unlock tab).
- `home-health-live` queries `/api/health` on mount and updates the `aria-live="polite"` status pill to `/api/health · ok`.
- `home-cta-links` renders working navigation links `进入答题页` (`/quiz`) and `查看 29 元解锁页` (`/unlock`).

## How to get to it (user POV)

- Open `http://127.0.0.1:5173/` directly in a browser.
- Tap `首页` inside the bottom navigation bar (`主导航`) from `/practice` or `/me`.
- Tap `返回首页` on `/summary` or open any unknown path (which redirects to `/`).

## Driving it with Playwright MCP and control-changshi

Preconditions:

- `control-changshi launch <run_id>` succeeded and `control-changshi doctor <run_id>` passed.
- Evidence directory `/tmp/changshi-verify-evidence/<run_id>/home-health` exists (`mkdir -p`).

- **Set mobile viewport.** Call `browser_resize` with `{"width": 390, "height": 844}`. The viewport matches the mobile design size.
- **Open home.** Call `browser_navigate` with `{"url": "http://127.0.0.1:5173/"}`. Page title is `常识校本`.
- **Wait for live health.** Call `browser_wait_for` with `{"text": "/api/health · ok"}`. The top-bar status pill displays `/api/health · ok`.
- **Verify accessibility tree and archive snapshot.** Call `browser_snapshot` with `{}` (or copy the snapshot `.yml` path printed by `browser_wait_for`). Snapshot shows heading `常识校本`, text `/api/health · ok`, links `进入答题页` and `查看 29 元解锁页`, and navigation `主导航` containing exactly three links: `首页`, `练习`, `我的`. Archive the snapshot file with `.agents/skills/verify-changshi-xiaoben/scripts/control-changshi save <run_id> home-health <snapshot-path> home.aria.yml`.
- **Verify live API network request and zero console errors.** Call `browser_network_requests` with `{"static": false, "filter": "/api/health"}` and `browser_console_messages` with `{"level": "error"}`. Network log shows `GET /api/health` returning `200`, and console has zero errors.
- **Capture and archive visual proof.** Call `browser_take_screenshot` with `{"scale": "css", "fullPage": true}` (omit `filename`), then run `.agents/skills/verify-changshi-xiaoben/scripts/control-changshi save <run_id> home-health <screenshot-path> home.png`. Screenshot shows the rendered home screen with `常识校本` and `/api/health · ok` visible.

## Gotchas

- Before `fetchHealth()` resolves, the status pill briefly shows `/api/health · 检测中`. Always wait for `/api/health · ok` before snapshotting.
- If `@changshi/server` is down or Vite proxy fails, the pill shows `/api/health · 离线`. Run `control-changshi doctor <run_id>` immediately rather than retrying blindly.
- The bottom tab bar must not contain an unlock tab (`29 元买断` lives inside `/unlock`, reached from `/` and `/me`).
- Do not pass `/tmp/...` as `filename` to Playwright MCP tools; Playwright MCP rejects paths outside its own temp directory. Omit `filename` and copy the returned file with `control-changshi save`.
