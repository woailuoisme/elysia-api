set shell := ["bash", "-uc"]
set dotenv-load := true

app_port := env("PORT", "3151")

# 默认目标：显示所有可用指令
default:
    @just --list

# 释放端口占用（默认 PORT=3151，亦可指定：`just kill-port 8080`）
kill-port port=env("PORT", "3151"):
    lsof -ti:{{ port }} | xargs kill -9 2>/dev/null || true

# === 核心服务 ===

dev:
    dekit runner start && dekit stop 'prod/*' && dekit start 'dev/*' && dekit attach

build:
    bun run build

start:
    dekit runner start && dekit stop 'dev/*' && dekit start 'prod/*' && dekit attach

stop:
    dekit down

# === 代码质量与测试 ===

fmt:
    bun fmt
    bun x rumdl fmt .

fmt-check:
    bun fmt --check

lint:
    bun lint
    bun x rumdl check .

typecheck:
    bun check

test:
    NODE_ENV=test bun run test

test-watch:
    NODE_ENV=test bun run test:watch

test-coverage:
    NODE_ENV=test bun run test:coverage

verify: fmt-check lint typecheck test

knip:
    bun run knip

# === 数据库操作 (Drizzle) ===

db-push:
    bun x drizzle-kit push

db-generate:
    bun x drizzle-kit generate

db-migrate:
    bun run db:migrate

db-check:
    bun x drizzle-kit check

db-studio:
    bun x drizzle-kit studio

db-seed *args="":
    bun run cli db seed {{ args }}

db-reset *args="":
    bun run cli db seed:reset {{ args }}

# === 工具与运维 ===

cli *args:
    bun run cli {{ args }}

install:
    bun install --frozen-lockfile

update:
    bun update

docker-build:
    docker build -t elysia-api:local .

# 压测（wrk）
wrk path="/livez" *args="":
    wrk -t4 -c200 -d30s --latency {{ args }} "http://127.0.0.1:{{ app_port }}{{ path }}"

# 压测（oha）
oha path="/livez" *args="":
    oha -z 30s -c 200 --latency-correction {{ args }} "http://127.0.0.1:{{ app_port }}{{ path }}"
