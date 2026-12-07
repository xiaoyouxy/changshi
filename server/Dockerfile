FROM node:24-slim AS base

WORKDIR /app
RUN npm install -g pnpm@11.17.0

FROM base AS build

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY shared/package.json ./shared/package.json
COPY server/package.json ./server/package.json

RUN pnpm install --frozen-lockfile --filter @changshi/shared... --filter @changshi/server...

COPY shared ./shared
COPY server ./server

RUN pnpm --filter @changshi/shared build && pnpm --filter @changshi/server build && pnpm --filter @changshi/server build:ops

FROM base AS runtime

ENV NODE_ENV=production
ENV PORT=3001

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY shared/package.json ./shared/package.json
COPY server/package.json ./server/package.json

RUN pnpm install --frozen-lockfile --prod --filter @changshi/shared... --filter @changshi/server...

COPY --from=build /app/shared/dist ./shared/dist
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/dist-ops ./server/dist-ops
COPY --from=build /app/server/drizzle ./server/drizzle
COPY data/curated ./data/curated
COPY data/fixtures ./data/fixtures

EXPOSE 3001

CMD ["node", "server/dist/index.js"]
