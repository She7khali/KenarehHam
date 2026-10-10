# Caddy image that also carries the built web app.  Build context: repository root.
FROM node:22-alpine AS web
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @kenareham/web...
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @kenareham/web build

FROM caddy:2.8-alpine
COPY --from=web /repo/apps/web/dist /srv
