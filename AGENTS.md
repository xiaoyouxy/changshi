# 常识校本（changshi-xiaoben）代理指南

本项目是 pnpm monorepo（Node >= 24，pnpm 11，TypeScript `NodeNext` 严格模式）加 Python 3 标准库内容管线，当前主干已落地第一期全链路（React/Vite PWA、Hono/Drizzle/PostgreSQL API、端到端测试与 Docker/Caddy 部署）。

## 按目录渐进读取

修改对应子域前，先读取该目录的 `AGENTS.md`：

- 前端 PWA、离线缓存、路由与样式：[web/AGENTS.md](web/AGENTS.md)
- 后端 API、鉴权、数据库迁移、FSRS 重放与运维脚本：[server/AGENTS.md](server/AGENTS.md)
- 题库清洗管线、PDF 导入与 `data/` 产物：[tools/pipeline/AGENTS.md](tools/pipeline/AGENTS.md)

## 文档与验证技能指针

- 产品分期边界、商业规则与技术选型理由：[docs/需求分析与技术选型.md](docs/需求分析与技术选型.md)
- 第一期 PR 范围、390 x 844 布局基线与待验证外部事项：[docs/第一期开发任务拆解.md](docs/第一期开发任务拆解.md)
- 隔离环境实测 UI、API 与管线 CLI：[.agents/skills/verify-changshi-xiaoben/SKILL.md](.agents/skills/verify-changshi-xiaoben/SKILL.md)（该技能 `.agents/skills/verify-changshi-xiaoben/features/` 索引建于骨架期，端到端回归优先运行 `pnpm test:e2e`）

## 跨包不变量与隐藏陷阱

- 根目录的 `index.html`、`app.js`、`data.js`、`style.css` 是归档的早期静态原型。前端改动一律落在 `web/`，不要修改这 4 个文件。
- `@changshi/shared` 的类型入口指向 `src/*.ts`，运行时入口指向 `dist/*.js`。修改 `shared/src/` 后必须先运行 `pnpm --filter @changshi/shared build`，再单独运行 `server` 或 `web` 的测试与构建（根目录 `pnpm test` 和 `pnpm build` 已包含此步骤）。
- `@changshi/shared` 仅在 `shared/src/schemas.ts` 引入 `zod`，其余子路径（`fsrs`、`queue`、`stats`、`codes`、`scoring`）必须保持零 `zod` 依赖，确保前端可以安全导入。
- 类型编译启用 `verbatimModuleSyntax` 和 `noUncheckedIndexedAccess`（见 `tsconfig.base.json`），所有跨文件纯类型导入使用 `import type`。
- `pnpm test:e2e` 通过 `e2e/harness.ts` 使用本机 `psql` 创建临时数据库并伺服构建产物 `web/dist` 与 `server/dist`。修改代码后需先执行 `pnpm build`，再跑 `pnpm test:e2e`（`harness.ts` 仅在产物缺失时自动触发构建）。
- `pnpm check:budget` 校验 `web/dist/` 的首屏 JS 体积与零 Zod 泄露，必须在 `pnpm build` 之后运行。
- 本项目使用 PostgreSQL 单库，不引入 Redis；应用内不做支付对接，付费解锁固定为 29 元永久激活码。

## 常用校验门禁

全部脚本定义以根目录 `package.json` 为准，提交前按改动范围运行对应门禁：

- 全仓类型检查与单测：`pnpm typecheck && pnpm test`
- 全仓构建与前端包体守卫：`pnpm build && pnpm check:budget`
- Python 内容管线单测：`pnpm pipeline:test`
- 全链路移动端 E2E（需本机运行 PostgreSQL 且已 `pnpm build`）：`pnpm test:e2e`
