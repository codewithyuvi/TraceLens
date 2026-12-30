# syntax=docker/dockerfile:1
# The worker, which also runs the migrations. Build from the repository root:
#   docker build -f apps/worker/Dockerfile .

# ---------- Build: install every package, generate the Prisma client, bundle the code ----------
FROM node:24-alpine AS build
RUN apk add --no-cache openssl
WORKDIR /repo
# The package lists first, so installing is redone only when a dependency changes
COPY package.json package-lock.json ./
COPY packages/db/package.json packages/db/
COPY packages/sdk/package.json packages/sdk/
COPY apps/ingest-api/package.json apps/ingest-api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
# Install scripts off: esbuild's own check can crash when Docker unpacks many packages at once,
# and its binary arrives as a separate package anyway
# Downloads are kept in a build cache shared by every image, so each package is fetched once
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --ignore-scripts
COPY packages/db packages/db
COPY apps/worker apps/worker
# One JavaScript file each for the worker, the migrations and the dead-letter command, with everything
# but Prisma inside
RUN npx esbuild apps/worker/src/index.ts apps/worker/src/migrate-all.ts apps/worker/src/dead-letters.ts \
      --bundle --platform=node --target=node24 --outdir=out \
      --external:@prisma/client --external:prisma --log-level=warning

# ---------- Prisma: its client, engines and command-line tool, which the bundles load ----------
FROM node:24-alpine AS prisma
RUN apk add --no-cache openssl
WORKDIR /deps
COPY package.json package-lock.json ./
COPY packages/db/package.json packages/db/
COPY packages/sdk/package.json packages/sdk/
COPY apps/ingest-api/package.json apps/ingest-api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.npm,sharing=locked --mount=type=cache,target=/root/.cache/prisma,sharing=locked \
    npm ci --omit=dev --workspace=packages/db
COPY packages/db/prisma packages/db/prisma
# TypeScript comes along as an optional peer of Prisma's config loader; nothing here needs it
RUN node node_modules/prisma/build/index.js generate --schema packages/db/prisma/schema.prisma \
    && rm -rf node_modules/@llm-obs node_modules/typescript

# ---------- What runs ----------
FROM node:24-alpine
RUN apk add --no-cache openssl
ENV NODE_ENV=production \
    TRACELENS_PRISMA_DIR=/app/prisma \
    PRISMA_HIDE_UPDATE_MESSAGE=1
WORKDIR /app
COPY --from=prisma /deps/node_modules ./node_modules
COPY --from=build /repo/out ./
COPY packages/db/prisma ./prisma
USER node
EXPOSE 4001
# The worker; `node migrate-all.js` runs the migrations instead
CMD ["node", "index.js"]
