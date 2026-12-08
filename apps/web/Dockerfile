# PayLedger dashboard: built with Vite, served by nginx (non-root). TEST MODE ONLY.
#   docker build -f apps/web/Dockerfile -t payledger-web .
# nginx proxies the API paths to API_UPSTREAM (default http://api:3000), so the browser talks to
# one origin and no CORS setup is needed.

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/web --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY apps/web apps/web
# Empty = same origin (through the nginx proxy). Set it when the API lives on another domain.
ARG VITE_API_URL=
ENV VITE_API_URL=${VITE_API_URL}
RUN npm run build -w apps/web

FROM nginxinc/nginx-unprivileged:1.29-alpine AS runtime
ENV API_UPSTREAM=http://api:3000
# The official image runs envsubst on /etc/nginx/templates/*.template at start-up.
COPY apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
