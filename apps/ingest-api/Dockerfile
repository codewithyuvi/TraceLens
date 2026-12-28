# syntax=docker/dockerfile:1
# The ingest API. Build from the repository root:
#   docker build -f apps/ingest-api/Dockerfile .

# ---------- Build: install every package and bundle the code ----------
FROM node:24-alpine AS build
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
COPY apps/ingest-api apps/ingest-api
# One JavaScript file, with everything but Prisma inside
RUN npx esbuild apps/ingest-api/src/index.ts \
      --bundle --platform=node --target=node24 --outfile=out/index.js \
      --external:@prisma/client --log-level=warning

# ---------- Prisma: its client and engine, which the bundle loads ----------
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
# The client is all the ingest API needs; the command-line tool and its engines stay behind
RUN node node_modules/prisma/build/index.js generate --schema packages/db/prisma/schema.prisma \
    && mkdir -p /runtime/node_modules/@prisma \
    && cp -r node_modules/.prisma /runtime/node_modules/ \
    && cp -r node_modules/@prisma/client /runtime/node_modules/@prisma/

# ---------- What runs ----------
FROM node:24-alpine
RUN apk add --no-cache openssl
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prisma /runtime/node_modules ./node_modules
COPY --from=build /repo/out ./
USER node
EXPOSE 4000
CMD ["node", "index.js"]
