FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node
WORKDIR /app

FROM node AS manifest
RUN npm install --global --ignore-scripts --no-audit --no-fund pnpm@10.32.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN printf 'strict-peer-dependencies=true\nauto-install-peers=false\n' > .npmrc

FROM manifest AS deps
RUN --mount=type=cache,id=kontur-pnpm10,target=/store,sharing=locked \
    pnpm install --frozen-lockfile --prod --ignore-scripts --store-dir=/store

FROM manifest AS build
RUN --mount=type=cache,id=kontur-pnpm10,target=/store,sharing=locked \
    pnpm install --frozen-lockfile --store-dir=/store
COPY tsconfig.json tsconfig.build.json ./
COPY apps ./apps
COPY packages ./packages
COPY scripts/admin.ts scripts/objects.ts ./scripts/
RUN pnpm exec tsc -p tsconfig.build.json --sourceMap false && \
    pnpm exec vite build --config apps/web/vite.config.ts

FROM node AS runtime
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/dist/packages ./dist/packages
COPY --from=build /app/packages/db/migrations ./packages/db/migrations
ARG REVISION
RUN node -e "if (!/^[a-f0-9]{40}$/.test(process.env.REVISION)) process.exit(1)"
LABEL org.opencontainers.image.source="https://github.com/morenoler/kontur-tasks" \
      org.opencontainers.image.revision="$REVISION" \
      org.opencontainers.image.version="$REVISION"
USER node

FROM runtime AS tools
COPY --from=build /app/dist/scripts ./dist/scripts
LABEL org.opencontainers.image.title="kontur-tasks-tools"
CMD ["node", "dist/packages/db/src/migrate.js"]

FROM runtime AS worker
COPY --from=build /app/dist/apps/worker ./dist/apps/worker
LABEL org.opencontainers.image.title="kontur-tasks-worker"
CMD ["node", "dist/apps/worker/src/main.js"]

FROM runtime AS api
COPY --from=build /app/dist/apps/api ./dist/apps/api
COPY --from=build /app/dist/web ./dist/web
LABEL org.opencontainers.image.title="kontur-tasks-api"
EXPOSE 3100
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.API_PORT||3100)+'/health/ready',{signal:AbortSignal.timeout(3500)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/apps/api/src/main.js"]
