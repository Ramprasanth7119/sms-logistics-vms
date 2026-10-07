# syntax=docker/dockerfile:1.7
# One image, three process roles (same code, different command):
#   API:        node apps/api/dist/main.js               (default)
#   Worker:     node apps/api/dist/worker.js
#   Migrations: node packages/db/dist/cli/migrate.js     (run as a one-off job before each deploy)
# Build from the repository root:  docker build -f apps/api/Dockerfile -t vms-api .

ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Package manifests only, so dependency layers are cached until a package.json or the lockfile changes.
FROM base AS manifests
COPY . /src
RUN cd /src && find . -name package.json -not -path "*/node_modules/*" -exec cp --parents {} /app \; \
 && cp package-lock.json /app/

FROM base AS builder
COPY --from=manifests /app .
RUN npm ci --workspace @vms/api --include-workspace-root
COPY . .
RUN npx turbo run build --filter=@vms/api...

FROM base AS prod-deps
COPY --from=manifests /app .
RUN npm ci --omit=dev --workspace @vms/api && npm cache clean --force

FROM base AS runner
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/packages/db/package.json ./packages/db/package.json
COPY --from=builder /app/packages/db/dist ./packages/db/dist
COPY --from=builder /app/packages/db/migrations ./packages/db/migrations
COPY --from=builder /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=builder /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder /app/packages/domain/package.json ./packages/domain/package.json
COPY --from=builder /app/packages/domain/dist ./packages/domain/dist
COPY --from=builder /app/packages/permissions/package.json ./packages/permissions/package.json
COPY --from=builder /app/packages/permissions/dist ./packages/permissions/dist

USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s CMD wget -qO- http://127.0.0.1:${API_PORT:-4000}/api/v1/health/live || exit 1
CMD ["node", "apps/api/dist/main.js"]
