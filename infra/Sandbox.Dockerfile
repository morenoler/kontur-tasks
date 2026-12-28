FROM node:24-bookworm-slim
WORKDIR /app
RUN npm install --global pnpm@10.32.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN printf 'strict-peer-dependencies=true\nauto-install-peers=false\n' > .npmrc && pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY apps ./apps
COPY packages ./packages
COPY scripts/sandbox-start.ts ./scripts/sandbox-start.ts
RUN pnpm build && mkdir -p .local/sandbox/mail && chown -R node:node .local
USER node
CMD ["node", "dist/apps/api/src/main.js"]
