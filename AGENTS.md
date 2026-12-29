# elysia-api Conventions

- **Runtime & Framework**: Bun (`^1.5`, `@types/bun@1.5.0`, native `bun:test` & `Bun.RedisClient`) + Elysia v2 (`2.0.0-rc.13`) + TypeScript 7 (`strict`, `moduleResolution: "bundler"`, `@/*` -> `./src/*`).
- **Validation**:
  - Primary: native Elysia `t` (`typebox` 1.x) + `drizzle-orm/typebox`.
  - Complex cross-field checks: `zod` v4 (`z.strictObject(...)`, `.refine({ error })`), mapped via `mapJsonSchema: { zod: z.toJSONSchema }` in `@elysia/openapi`.
  - Strict unknown-key handling: `normalize: false` on root `Elysia`. Always use `additionalProperties: false` / `z.strictObject`, and explicitly select public fields in `model.ts`.
- **Feature Structure**: Use `src/features/<plural>/{index.ts,model.ts,service.ts}` (+ optional `repository.ts` only for complex/multi-implementation domains like `auth` & `media`). Do not split `handler.ts`; keep handlers inline in `index.ts` and export static Elysia instances (`export const <plural> = new Elysia(...)`). Write `service.ts` as pure exported functions imported via `import * as XxxService from './service'`, reading default dependencies from `src/services.ts` (`configureServices`/`resetServices` for tests). In `model.ts`, group route contracts as `[Pathname][Method]` objects with `UnwrapModels`, import via `import * as XxxModel from './model'`, and reference `XxxModel.*` directly (avoid scattered `.model()` string refs).
- **Versioning**: Read app version from `package.json` (`import { version as APP_VERSION } from '...'`) rather than hardcoding version strings.
- **Utilities**: Standardize on `es-toolkit` for shared helpers (`clamp`, `uniq`, `pick`, `escape`, `withTimeout`, `groupBy`, `chunk`, `retry`, etc.) instead of hand-rolling utility functions.
- **API Contract**: Follow [API.md](API.md) — flat `{ code, message }` errors (`422` includes `errors` without leaking raw input values), `{ items, meta }` only on paginated lists, `204` empty bodies, UUIDv7 IDs, 3-state `PATCH`, strict header-only `Authorization: Bearer` tokens (no `?access_token=`).
- **Auth**: Do not install `@elysia/bearer` (broken deep type subpath in v2 beta + query token extraction) and do not pass `schema` to `@elysia/jwt` under `disallowCodeGenerationFromStrings: true` (triggers `exact-mirror` `EvalError`); validate claims with `isValidPayload()`.
- **Local Services**: Use the host Docker `backend` network containers (`postgres:5432`, `valkey:6379`, `garage:3900` region `garage` path-style, `mailpit:1025`/`8025`, `otel-collector:4318`). Keep `.env` and `.env.production` untracked.
- **Quality Gates**: Run `bun run check` (`fmt:check`, `lint`, `typecheck`, `test`) and `bun run build` after changes.
