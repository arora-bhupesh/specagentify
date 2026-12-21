# syntax=docker/dockerfile:1.7
# Pinned by digest.
ARG NODE_IMAGE=node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694

FROM ${NODE_IMAGE} AS base
# Prisma's query engine needs OpenSSL on Alpine.
RUN apk add --no-cache openssl && corepack enable && corepack prepare pnpm@8.15.9 --activate
WORKDIR /app

FROM base AS pruner
COPY . .
RUN pnpm dlx turbo@2.3.3 prune @specagentify/api --docker

FROM base AS builder
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
COPY tsconfig.base.json tsconfig.base.json
RUN pnpm turbo run build --filter=@specagentify/api

# Production dependencies only (no CLIs, test libs or type packages).
FROM base AS prod-deps
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod

FROM ${NODE_IMAGE} AS runner
# Patch OS packages; remove package managers the app never uses at runtime
# (they are the main source of image CVEs and an attacker convenience).
RUN apk add --no-cache openssl && apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
# Files stay root-owned and read-only for the app user; the container can run
# with a read-only root filesystem (no runtime writes).
COPY --from=prod-deps /app/package.json ./package.json
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=prod-deps /app/packages/database/node_modules ./packages/database/node_modules
COPY --from=prod-deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/tool-engine/package.json ./packages/tool-engine/package.json
COPY --from=builder /app/packages/tool-engine/dist ./packages/tool-engine/dist
COPY --from=builder /app/packages/database/package.json ./packages/database/package.json
COPY --from=builder /app/packages/database/dist ./packages/database/dist
# Schema, migrations and the generated client (incl. the musl query engine).
COPY --from=builder /app/packages/database/prisma ./packages/database/prisma
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/dist ./apps/api/dist
WORKDIR /app/apps/api
USER node

# One-shot database migrations (`prisma migrate deploy`). Built from the
# builder stage because the Prisma CLI is a dev dependency.
#   docker build --target migrate -f apps/api/Dockerfile .
FROM builder AS migrate
ENV NODE_ENV=production
WORKDIR /app/packages/database
USER node
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

# Background worker: job consumers, outbox relay, scheduler. Same build.
#   docker build --target worker -f apps/api/Dockerfile .
# Give it a stop grace period above the 8 s job drain (e.g. 15 s).
FROM runner AS worker
ENV OTEL_SERVICE_NAME=specagentify-worker \
    WORKER_PORT=3002
EXPOSE 3002
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${WORKER_PORT}/api/health/live" >/dev/null || exit 1
CMD ["node", "--enable-source-maps", "dist/main.worker.js"]

# HTTP API. Last stage, so it is the default build target.
FROM runner AS api
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health/live" >/dev/null || exit 1
CMD ["node", "--enable-source-maps", "dist/main.js"]
