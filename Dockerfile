# syntax=docker/dockerfile:1

FROM oven/bun:1.5-slim AS builder
WORKDIR /app

COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --production --frozen-lockfile --ignore-scripts

COPY tsconfig.json build.ts ./
COPY src ./src
COPY database/seeders ./database/seeders
ENV NODE_ENV=production
RUN bun run build

FROM gcr.io/distroless/cc-debian13:nonroot AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3151

COPY --link --from=builder --chown=65532:65532 --chmod=0755 /app/dist/server ./server
COPY --link --chown=65532:65532 database/migrations ./database/migrations

EXPOSE 3151
ENTRYPOINT ["/app/server"]
