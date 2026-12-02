# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /app

# better-sqlite3 is retained solely for the one-time legacy import CLI.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/server-lite/package.json ./apps/server-lite/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/shared/package.json ./packages/shared/package.json
RUN npm ci --no-audit --no-fund
COPY apps/server ./apps/server
COPY apps/web ./apps/web
COPY packages/shared ./packages/shared
COPY scripts/run-edition.mjs ./scripts/run-edition.mjs
RUN npm run build:full

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    SUPERPM_EDITION=full \
    SUPERPM_MODE=server \
    SUPERPM_HOST=0.0.0.0 \
    PORT=3001 \
    SUPERPM_HOME=/var/lib/superpm \
    SUPERPM_ALLOW_SYSTEM_OPEN=0 \
    SUPERPM_ALLOW_REGISTRATION=off

COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/apps/server/dist ./apps/server/dist
COPY --from=build --chown=node:node /app/apps/server/drizzle ./apps/server/drizzle
COPY --from=build --chown=node:node /app/apps/server/drizzle-mysql ./apps/server/drizzle-mysql
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=build --chown=node:node /app/node_modules/better-sqlite3/package.json ./node_modules/better-sqlite3/package.json
COPY --from=build --chown=node:node /app/node_modules/better-sqlite3/LICENSE ./node_modules/better-sqlite3/LICENSE
COPY --from=build --chown=node:node /app/node_modules/better-sqlite3/lib ./node_modules/better-sqlite3/lib
COPY --from=build --chown=node:node /app/node_modules/better-sqlite3/build/Release/better_sqlite3.node ./node_modules/better-sqlite3/build/Release/better_sqlite3.node
COPY --from=build --chown=node:node /app/node_modules/bindings ./node_modules/bindings
COPY --from=build --chown=node:node /app/node_modules/file-uri-to-path ./node_modules/file-uri-to-path
RUN mkdir -p /var/lib/superpm/data /var/lib/superpm/workspace /var/lib/superpm/backups \
    && chown -R node:node /var/lib/superpm
USER node
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "--input-type=module", "-e", "try { const response = await fetch('http://127.0.0.1:' + (process.env.PORT || '3001') + '/api/health'); if (!response.ok) process.exit(1); } catch { process.exit(1); }"]
CMD ["node", "apps/server/dist/index.js"]
