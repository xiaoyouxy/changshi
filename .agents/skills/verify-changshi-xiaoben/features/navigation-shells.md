# Tab and sub-page navigation

Users switch among the three bottom tabs (`首页`, `练习`, `我的`), enter immersive sub-pages (`/quiz`, `/summary`, `/skim`, `/unlock`) where the bottom tab bar disappears in favor of a top `← 返回` bar, and recover cleanly from unknown paths.

## Sub-features

- `nav-primary-tabs` switches across `首页` (`/`), `练习` (`/practice`), and `我的` (`/me`) while keeping `主导航` visible.
- `nav-immersive-subpages` opens `/quiz`, `/summary`, `/skim`, and `/unlock` without `主导航`, displaying the expected sub-page heading (`答题`, `首组结算`, `考前速览`, `29 元买断解锁`) and `← 返回` button.
- `nav-back-return` returns from a sub-page via `← 返回` to the previous route (or `/` fallback when opened directly with no history).
- `nav-unknown-fallback` redirects any unmatched path (such as `/does-not-exist`) back to `/`.

## How to get to it (user POV)

- Tap `首页`, `练习`, or `我的` in the bottom `主导航` bar.
- From `/`, tap `进入答题页` (`/quiz`) or `查看 29 元解锁页` (`/unlock`).
- From `/practice`, tap `单选与判断刷题` (`/quiz`) or `考前遮罩速览` (`/skim`).
- From `/me`, tap `前往 29 元买断解锁页` (`/unlock`).
- From `/quiz`, tap `前往首组 10 题结算页` (`/summary`); from `/skim`, tap `切回单选刷题` (`/quiz`).
- Tap `← 返回` in any sub-page header.

## Driving it with Playwright MCP and control-changshi

Preconditions:

- `control-changshi launch <run_id>` succeeded and `control-changshi doctor <run_id>` passed.
- Browser is at `390×844` on `http://127.0.0.1:5173/` and `/tmp/changshi-verify-evidence/<run_id>/navigation-shells` exists.

- **Switch to Practice tab.** Snapshot `/` and call `browser_click` on link `练习`. URL becomes `/practice`, heading reads `练习`, links `单选与判断刷题` and `考前遮罩速览` appear, and `主导航` remains visible.
- **Enter Skim sub-page.** Snapshot `/practice` and call `browser_click` on link `考前遮罩速览`. URL becomes `/skim`, heading reads `考前速览`, button `← 返回` appears, and `主导航` is absent.
- **Jump from Skim to Quiz and Summary.** Call `browser_click` on link `切回单选刷题` (URL `/quiz`, heading `答题`), then click link `前往首组 10 题结算页` (URL `/summary`, heading `首组结算`). Capture `browser_take_screenshot` (`{"scale": "css", "fullPage": true}`) and archive the screenshot and click snapshot via `control-changshi save <run_id> navigation-shells <path> summary.png` and `summary.aria.yml`.
- **Return via back button.** Call `browser_click` on button `← 返回`. URL returns to `/quiz` and heading reads `答题`.
- **Visit Me and Unlock.** Navigate back to `/` via `browser_navigate`, click link `我的` (URL `/me`, heading `我的`), then click link `前往 29 元买断解锁页` (URL `/unlock`, heading `29 元买断解锁`, `主导航` hidden). Capture `browser_take_screenshot` (`{"scale": "css", "fullPage": true}`) and archive via `control-changshi save <run_id> navigation-shells <path> unlock.png`.
- **Test unknown-route fallback.** Call `browser_navigate` with `{"url": "http://127.0.0.1:5173/unknown-path-check"}` and `browser_wait_for` `{"text": "常识校本"}`. URL redirects to `/` and `主导航` reappears.

## Gotchas

- Sub-pages (`/quiz`, `/summary`, `/skim`, `/unlock`) are lazy-loaded via `React.lazy`. Wait for the sub-page heading or card text rather than asserting immediately while `页面加载中…` renders.
- `SubPageShell` checks `window.history.length > 1` before calling `navigate(-1)`; in a reused browser tab with prior history, direct URL visits still navigate back to the previous tab entry instead of the `/` fallback. Test direct-entry fallback only in a fresh tab.
