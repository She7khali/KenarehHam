# Caddy image that also carries the built web app.  Build context: repository root.
FROM node:22-alpine AS web
# Package downloads (1.5.1): patient on slow or throttled connections, optionally from a mirror (NPM_REGISTRY in .env),
# and kept in a build cache so a failed attempt does not have to download everything again.
ARG NPM_REGISTRY=https://registry.npmjs.org
ENV npm_config_registry=$NPM_REGISTRY \
    npm_config_fetch_timeout=600000 \
    npm_config_fetch_retries=5 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=120000 \
    npm_config_network_concurrency=4 \
    npm_config_store_dir=/pnpm-store \
    npm_config_package_import_method=copy
# pnpm itself, with npm (it retries and uses the mirror; corepack tried once and gave up). Its own layer: it stays
# cached across updates, because nothing above it changes when the app does.
RUN npm install -g pnpm@9.15.4 && pnpm --version
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=kenareham-pnpm,target=/pnpm-store,sharing=locked pnpm install --frozen-lockfile --filter @kenareham/web...
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @kenareham/web build

FROM caddy:2.11-alpine
COPY --from=web /repo/apps/web/dist /srv
