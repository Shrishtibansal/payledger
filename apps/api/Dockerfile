# PayLedger API and worker image. TEST MODE ONLY: no real money moves.
# Build from the repository root (npm workspaces share one lockfile):
#   docker build -f apps/api/Dockerfile -t payledger-api .
# One image, two processes:
#   node dist/main.js     the HTTP API
#   node dist/worker.js   background jobs (webhooks, payouts, recovery, reconciliation)

ARG NODE_VERSION=24

# 1. All dependencies of the API workspace, for compiling.
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/api --include-workspace-root --ignore-scripts --no-audit --no-fund

# 2. Compile TypeScript.
FROM deps AS build
COPY apps/api apps/api
RUN npm run build -w apps/api

# 3. Production dependencies only (no TypeScript, Jest, ts-node...).
FROM node:${NODE_VERSION}-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/api --omit=dev --ignore-scripts --no-audit --no-fund

# 4. Runtime: compiled code + production dependencies, running as the unprivileged "node" user.
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --chown=node:node apps/api/package.json ./apps/api/package.json
WORKDIR /app/apps/api
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health/live').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]
