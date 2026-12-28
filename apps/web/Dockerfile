# syntax=docker/dockerfile:1
# The web app. Build from the repository root:
#   docker build -f apps/web/Dockerfile .

# ---------- Build: install every package, generate the Prisma client, build Next.js ----------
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
# Prisma's engines still need downloading, so that one package's script runs
# Downloads are kept in a build cache shared by every image, so each package is fetched once
RUN --mount=type=cache,target=/root/.npm,sharing=locked --mount=type=cache,target=/root/.cache/prisma,sharing=locked \
    npm ci --ignore-scripts && npm rebuild @prisma/engines
COPY packages/db packages/db
COPY apps/web apps/web
ENV NEXT_TELEMETRY_DISABLED=1
RUN node node_modules/prisma/build/index.js generate --schema packages/db/prisma/schema.prisma \
    && npm run build -w apps/web
# The command-line tools (accounts:invite, encryption:rotate) as plain JavaScript beside the server
RUN npx esbuild apps/web/scripts/invite.ts apps/web/scripts/rotate-encryption-key.ts \
      --bundle --platform=node --target=node24 --outdir=apps/web/.next/standalone/apps/web/scripts \
      --external:@prisma/client --log-level=warning

# ---------- What runs: Next.js's standalone server, holding only the files it uses ----------
FROM node:24-alpine
RUN apk add --no-cache openssl
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
