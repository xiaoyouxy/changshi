# `@changshi/web` 代理指南

面向 `390 x 844` 移动端优先的 React 19 + Vite 8 + PWA 应用。修改前端代码时遵守以下红线，均由构建脚本或测试强制检验。

## 首屏预算与零 Zod 泄露

- `scripts/check-bundle-budget.mjs` 强制两项门禁：入口 `<script type="module">` 与 `<link rel="modulepreload">` 的 JS 总 gzip 体积不超过 150 KiB（153,600 B）；`web/dist/assets/*.js` 中不得出现 Zod 运行时特征。
- 从 `@changshi/shared/schemas` 或 `@changshi/server/app` 导入时，只允许使用 `import type`。前端运行时逻辑只从无 Zod 子路径导入（`@changshi/shared/fsrs`、`queue`、`stats`、`codes`、`scoring`）。
- 动效统一通过 `LazyMotion` 配合异步加载的 `web/src/lib/motion-features.ts`（`domAnimation`）与 `m.*` 使用，不在入口直接导入完整 `motion`。
- 路由分割定义在 `web/src/routes.tsx`：`HomePage` 同步加载，其余 6 个页面（`PracticePage`、`MePage`、`QuizPage`、`SummaryPage`、`SkimPage`、`UnlockPage`）保持 `React.lazy` 懒加载。

## API、离线存储与账号状态隔离

- 所有后端请求经由 `web/src/lib/api.ts` 的 `hc<AppType>` 发出，默认携带 `credentials: 'include'`。
- Workbox 在 `web/vite.config.ts` 对 `/api/*` 强制 `NetworkOnly`，API 数据不进 Service Worker 缓存。生产环境由根目录 `Caddyfile` 对 `/assets/*` 设置 `immutable`，对 `/sw.js`、`/manifest.webmanifest` 与 `/index.html` 设置 `no-cache`。
- 本地持久化使用 Dexie 数据库 `changshi-xiaoben`（schema v2，定义在 `web/src/db/dexie.ts`，共 7 张表：`books`、`questions`、`revisions`、`guestReviews`、`preferences`、`bookMeta`、`pendingReviews`）。新增索引或表须递增 Dexie 版本号。
- 登录态离线提交的复习进入 `pendingReviews`，由 `web/src/lib/sync.ts` 的 `flushPendingReviews` 单飞重放：遇 `401` 停止，遇 `400`、`403`、`404`、`409` 永久错误丢弃，遇网络或 5xx 错误保留重试。
- 登出必须通过 `web/src/hooks/useAuth.ts` 的 `evictAuthScopedQueries` 取消并移除用户态 TanStack Query 缓存，避免切换账号后残留前一位用户的题册或进度。

## 界面与验证约定

- 视觉令牌集中在 `web/src/styles/tokens.css`，支持 `data-font-size="large"` 与深浅色切换；字体、颜色与圆角优先复用 CSS 变量。
- 交互元素保留清晰的语义角色与中文可访问名称（例如 `link "练习"`、`navigation "主导航"`），供 Playwright E2E 与验证技能定位。
- 改动完成后运行 `pnpm --filter @changshi/web typecheck && pnpm --filter @changshi/web test && pnpm build && pnpm check:budget`。
