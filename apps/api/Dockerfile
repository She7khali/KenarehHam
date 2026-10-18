# Build context is the repository root:  docker build -f apps/api/Dockerfile .
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @kenareham/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @kenareham/api build \
 && pnpm --filter @kenareham/api --prod deploy /out

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/apps/api/dist ./dist
COPY --from=build --chown=node:node /repo/apps/api/drizzle ./drizzle
COPY --from=build --chown=node:node /repo/apps/api/package.json ./package.json
# Encrypted attachment blobs: the named volume inherits this owner on first mount. /var/log/kenareham is where the log files go
# (the compose file mounts the host folder deploy/logs there).
RUN mkdir -p /data/uploads /var/log/kenareham && chown node:node /data/uploads /var/log/kenareham
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "dist/main.js"]
