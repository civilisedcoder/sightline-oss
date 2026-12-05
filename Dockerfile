# syntax=docker/dockerfile:1.7
# Sightline container image: a self-contained Next.js server, running as a non-root user.
#   docker build -t sightline .
#   docker run --rm -p 3000:3000 -e SIGHTLINE_API_SECRET="$(openssl rand -hex 32)" sightline
# Then open http://localhost:3000/demo (sample data, no AWS needed) or /login.

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: no dependency install hooks run during the build.
RUN npm ci --no-audit --no-fund --ignore-scripts

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
# Shown on the About page and /api/v1/version (CI passes the commit and build time).
ARG SIGHTLINE_BUILD_SHA=""
ARG SIGHTLINE_BUILD_DATE=""
ENV NEXT_TELEMETRY_DISABLED=1 SIGHTLINE_STANDALONE=1 SIGHTLINE_BUILD_SHA=${SIGHTLINE_BUILD_SHA} SIGHTLINE_BUILD_DATE=${SIGHTLINE_BUILD_DATE}
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ARG SIGHTLINE_BUILD_SHA=""
ARG SIGHTLINE_BUILD_DATE=""
LABEL org.opencontainers.image.title="Sightline" \
      org.opencontainers.image.description="AI FinOps agent: read-only AWS cost savings, cost explorer, budgets, anomalies and security posture" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 \
    SIGHTLINE_BUILD_SHA=${SIGHTLINE_BUILD_SHA} SIGHTLINE_BUILD_DATE=${SIGHTLINE_BUILD_DATE}
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# Read at runtime: the Postgres migrations (the in-app docs are prerendered at build time).
COPY --from=build --chown=node:node /app/db ./db
# Triggers one job through the signed cron endpoint (Helm pricing CronJob): node scripts/cron-run.mjs pricing
COPY --from=build --chown=node:node /app/scripts/cron-run.mjs ./scripts/cron-run.mjs
RUN mkdir -p /app/.data && chown node:node /app/.data
USER node
# File-mode storage (when DATABASE_URL is unset) lives here; mount a volume to keep it.
VOLUME ["/app/.data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.js"]
