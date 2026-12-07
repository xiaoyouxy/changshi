# `@changshi/server` 代理指南

Hono + `@hono/zod-openapi` + Drizzle ORM + PostgreSQL 18 后端服务。所有业务路由挂载在 `/api/*`，OpenAPI 3.1.0 文档暴露在 `/api/openapi.json`。

## 路由装配与 RPC 类型契约

- 路由工厂采用 `createApp(deps)` 依赖注入模式（见 `server/src/app.ts`），单测通过注入 mock 或测试数据库隔离运行。
- 保持 `server/src/app.ts` 链式 `.route(...)` 与 `export type AppType = typeof app` 完整推导，供前端 `hc<AppType>` 与 `server/package.json` 的导出入口复用。
- 参数校验失败由 `OpenAPIHono` 的 `defaultHook` 统一返回 HTTP 400 与 `{ error: 'VALIDATION_ERROR', message, details }`，错误响应遵循 `@changshi/shared/schemas` 中的 `ApiErrorSchema`。

## 数据模型、FSRS 重放与权限边界

- `server/src/db/schema.ts` 是 11 张表结构的单一真相源。变更表结构后使用 `pnpm --filter @changshi/server db:generate` 生成迁移文件到 `server/drizzle/`，不要手工篡改已提交的 SQL 迁移。
- `server/src/migrate.ts` 刻意不导入 `server/src/env.ts`，仅读取 `DATABASE_URL`（生产环境必填）。保持该解耦，确保 `docker-compose.yml` 中的 `migrate` 容器无需配置 `SESSION_SECRET` 或 `EMAIL_PROVIDER` 即可先于 `server` 执行迁移。
- 复习同步采用只追加事件源模型：`review_log` 以客户端 UUID 主键实现幂等，`card_state` 为派生状态。写入与游客合并必须经由 `server/src/lib/fsrs-replay.ts` 的 `acquireQuestionLocks`（按排序后的 `questionId` 申请 `pg_advisory_xact_lock`）再重放 FSRS，避免并发乱序导致状态分叉或死锁。
- `paid` 题册对未解锁用户的试做截断在服务端路由强制执行（上限 `PAID_TRIAL_LIMIT = 10` 题，来自 `@changshi/shared/queue`），不信任客户端传参。
- 激活码使用 `ACTIVATION_CODE_PEPPER` 哈希存库，密码使用 `@node-rs/argon2`；会话令牌存入 HttpOnly Cookie（默认 `cs_session`）并在数据库仅保存哈希。

## 环境变量与运维脚本

- `server/src/env.ts` 在 `NODE_ENV=production` 下强制拒绝默认或占位符密钥（`SESSION_SECRET` 至少 32 字符，`ACTIVATION_CODE_PEPPER` 至少 16 字符），且 `EMAIL_PROVIDER=resend` 时强制要求 `RESEND_API_KEY`。开发与测试默认 `EMAIL_PROVIDER=console`，验证码以 JSON 日志输出。
- `server/scripts/seed.ts` 默认从 `data/curated/` 幂等入库，支持 `--dir` 指向 `data/fixtures/`；`publish-revisions.ts` 支持 `--file` 增量发布修订并递增对应题册版本；`generate-codes.ts` 批量生成激活码。
- `server/tsconfig.build.json` 仅编译 `server/src/` 到 `server/dist/`；生产镜像通过 `pnpm --filter @changshi/server build:ops`（`server/tsconfig.ops.json`）额外编译 `server/scripts/` 到 `server/dist-ops/`，供容器内直接运行 `seed`、`publish-revisions` 与 `generate-codes`。改动后运行 `pnpm --filter @changshi/server typecheck && pnpm --filter @changshi/server test`。
