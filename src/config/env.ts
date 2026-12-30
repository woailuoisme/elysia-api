import { inAotBuild } from 'elysia';
import { type Static, Type } from 'typebox';
import { Value } from 'typebox/value';

const NodeEnvSchema = Type.Union([Type.Literal('development'), Type.Literal('test'), Type.Literal('production')]);

const LogLevelSchema = Type.Union([
  Type.Literal('fatal'),
  Type.Literal('error'),
  Type.Literal('warn'),
  Type.Literal('warning'),
  Type.Literal('info'),
  Type.Literal('debug'),
  Type.Literal('trace'),
  Type.Literal('silent'),
]);

const MailDriverSchema = Type.Union([Type.Literal('smtp'), Type.Literal('resend')]);

const EnvSchema = Type.Object({
  NODE_ENV: NodeEnvSchema,
  PORT: Type.Integer({ minimum: 1, maximum: 65535 }),
  HOST: Type.String({ minLength: 1 }),
  APP_NAME: Type.String({ minLength: 1 }),
  APP_URL: Type.String({ minLength: 1 }),
  CORS_ORIGINS: Type.String(),
  TRUST_PROXY: Type.Boolean(),
  DB_URL: Type.String({ minLength: 1 }),
  DB_POOL_MAX: Type.Integer({ minimum: 1, maximum: 200 }),
  AUTO_MIGRATE: Type.Boolean(),
  REDIS_URL: Type.String({ minLength: 1 }),
  JWT_ACCESS_SECRET: Type.String({ minLength: 16 }),
  JWT_ACCESS_TTL: Type.String({ minLength: 2 }),
  REFRESH_TOKEN_TTL_DAYS: Type.Integer({ minimum: 1, maximum: 365 }),
  JWT_ISSUER: Type.String({ minLength: 1 }),
  JWT_AUDIENCE: Type.String({ minLength: 1 }),
  OPENAPI_ENABLED: Type.Boolean(),
  OPENAPI_DOCS_ENABLED: Type.Boolean(),
  RATE_LIMIT_ENABLED: Type.Boolean(),
  RATE_LIMIT_WINDOW_MS: Type.Integer({ minimum: 1000 }),
  RATE_LIMIT_MAX: Type.Integer({ minimum: 1 }),
  RATE_LIMIT_AUTH_MAX: Type.Integer({ minimum: 1 }),
  IDEMPOTENCY_TTL_SECONDS: Type.Integer({ minimum: 1 }),
  BODY_MAX_BYTES: Type.Integer({ minimum: 1024 }),
  S3_ENDPOINT: Type.String(),
  S3_REGION: Type.String({ minLength: 1 }),
  S3_BUCKET: Type.String(),
  S3_ACCESS_KEY_ID: Type.String(),
  S3_SECRET_ACCESS_KEY: Type.String(),
  S3_VIRTUAL_HOSTED_STYLE: Type.Boolean(),
  S3_PUBLIC_BASE_URL: Type.String(),
  MAIL_DRIVER: MailDriverSchema,
  SMTP_HOST: Type.String({ minLength: 1 }),
  SMTP_PORT: Type.Integer({ minimum: 1, maximum: 65535 }),
  SMTP_SECURE: Type.Boolean(),
  SMTP_USER: Type.String(),
  SMTP_PASS: Type.String(),
  RESEND_API_KEY: Type.String(),
  MAIL_FROM: Type.String({ minLength: 3 }),
  LOG_LEVEL: LogLevelSchema,
  OTEL_ENABLED: Type.Boolean(),
  OTEL_SERVICE_NAME: Type.String({ minLength: 1 }),
  OTEL_EXPORTER_OTLP_ENDPOINT: Type.String(),
});

export type AppEnv = Static<typeof EnvSchema>;

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  throw new Error(`Invalid boolean environment variable value: "${raw}"`);
}

function parseIntEnv(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Invalid integer environment variable ${name}: "${raw}"`);
  }
  return parsed;
}

export interface LoadEnvOptions {
  inAot?: boolean;
}

function checkUrl(field: string, raw: string): void {
  if (!URL.canParse(raw)) {
    throw new Error(`Invalid environment configuration:\n/${field}: must be a valid URL`);
  }
  if (field === 'APP_URL') {
    const { protocol } = new URL(raw);
    if (protocol !== 'http:' && protocol !== 'https:') {
      throw new Error(`Invalid environment configuration:\n/${field}: must use http or https protocol`);
    }
  }
}

export function loadEnv(
  source: Record<string, string | undefined> = process.env,
  options: LoadEnvOptions = {},
): AppEnv {
  const nodeEnvRaw = source.NODE_ENV?.trim() || 'development';
  const prod = nodeEnvRaw === 'production';
  // Docker 构建阶段（NODE_ENV=production）执行 AOT 路由捕获时不注入真实密钥；
  // 仅在缺失时填入无害占位值，运行期 inAot() 为 false 仍强制校验真实密钥。
  const useAotPlaceholders = prod && Boolean(options.inAot);

  const candidate: Record<string, unknown> = {
    NODE_ENV: nodeEnvRaw,
    PORT: parseIntEnv(source.PORT, 3151, 'PORT'),
    HOST: source.HOST?.trim() || '0.0.0.0',
    APP_NAME: source.APP_NAME?.trim() || 'elysia-api',
    APP_URL: source.APP_URL?.trim() || 'http://localhost:3151',
    CORS_ORIGINS: source.CORS_ORIGINS?.trim() ?? (prod ? '' : '*'),
    TRUST_PROXY: parseBoolean(source.TRUST_PROXY, false),
    DB_URL:
      source.DB_URL?.trim() ||
      (useAotPlaceholders
        ? 'postgres://aot:aot@127.0.0.1:5432/aot'
        : prod
          ? ''
          : 'postgres://postgres:postgres@127.0.0.1:5432/elysia_api'),
    DB_POOL_MAX: parseIntEnv(source.DB_POOL_MAX, 10, 'DB_POOL_MAX'),
    AUTO_MIGRATE: parseBoolean(source.AUTO_MIGRATE, false),
    REDIS_URL:
      source.REDIS_URL?.trim() ||
      (useAotPlaceholders ? 'redis://127.0.0.1:6379' : prod ? '' : 'redis://127.0.0.1:6379'),
    JWT_ACCESS_SECRET:
      source.JWT_ACCESS_SECRET?.trim() ||
      (useAotPlaceholders
        ? 'aot-build-placeholder-secret-32chars!'
        : prod
          ? ''
          : 'dev-only-jwt-secret-change-me-32chars'),
    JWT_ACCESS_TTL: source.JWT_ACCESS_TTL?.trim() || '15m',
    REFRESH_TOKEN_TTL_DAYS: parseIntEnv(source.REFRESH_TOKEN_TTL_DAYS, 30, 'REFRESH_TOKEN_TTL_DAYS'),
    JWT_ISSUER: source.JWT_ISSUER?.trim() || 'elysia-api',
    JWT_AUDIENCE: source.JWT_AUDIENCE?.trim() || 'elysia-api',
    OPENAPI_ENABLED: parseBoolean(source.OPENAPI_ENABLED, true),
    OPENAPI_DOCS_ENABLED: parseBoolean(source.OPENAPI_DOCS_ENABLED, !prod),
    RATE_LIMIT_ENABLED: parseBoolean(source.RATE_LIMIT_ENABLED, true),
    RATE_LIMIT_WINDOW_MS: parseIntEnv(source.RATE_LIMIT_WINDOW_MS, 60_000, 'RATE_LIMIT_WINDOW_MS'),
    RATE_LIMIT_MAX: parseIntEnv(source.RATE_LIMIT_MAX, 120, 'RATE_LIMIT_MAX'),
    RATE_LIMIT_AUTH_MAX: parseIntEnv(source.RATE_LIMIT_AUTH_MAX, 10, 'RATE_LIMIT_AUTH_MAX'),
    IDEMPOTENCY_TTL_SECONDS: parseIntEnv(source.IDEMPOTENCY_TTL_SECONDS, 1800, 'IDEMPOTENCY_TTL_SECONDS'),
    BODY_MAX_BYTES: parseIntEnv(source.BODY_MAX_BYTES, 1024 * 1024, 'BODY_MAX_BYTES'),
    S3_ENDPOINT: source.S3_ENDPOINT?.trim() ?? (prod ? '' : 'http://localhost:3900'),
    S3_REGION: source.S3_REGION?.trim() || 'garage',
    S3_BUCKET: source.S3_BUCKET?.trim() ?? '',
    S3_ACCESS_KEY_ID: source.S3_ACCESS_KEY_ID?.trim() ?? '',
    S3_SECRET_ACCESS_KEY: source.S3_SECRET_ACCESS_KEY?.trim() ?? '',
    S3_VIRTUAL_HOSTED_STYLE: parseBoolean(source.S3_VIRTUAL_HOSTED_STYLE, false),
    S3_PUBLIC_BASE_URL: source.S3_PUBLIC_BASE_URL?.trim() ?? '',
    MAIL_DRIVER: source.MAIL_DRIVER?.trim() || (prod ? 'resend' : 'smtp'),
    SMTP_HOST: source.SMTP_HOST?.trim() || '127.0.0.1',
    SMTP_PORT: parseIntEnv(source.SMTP_PORT, 1025, 'SMTP_PORT'),
    SMTP_SECURE: parseBoolean(source.SMTP_SECURE, false),
    SMTP_USER: source.SMTP_USER?.trim() ?? '',
    SMTP_PASS: source.SMTP_PASS?.trim() ?? '',
    RESEND_API_KEY: source.RESEND_API_KEY?.trim() ?? '',
    MAIL_FROM: source.MAIL_FROM?.trim() || 'no-reply@example.com',
    LOG_LEVEL: source.LOG_LEVEL?.trim() || (prod ? 'info' : 'debug'),
    OTEL_ENABLED: parseBoolean(source.OTEL_ENABLED, false),
    OTEL_SERVICE_NAME: source.OTEL_SERVICE_NAME?.trim() || 'elysia-api',
    OTEL_EXPORTER_OTLP_ENDPOINT: source.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() ?? '',
  };

  if (!Value.Check(EnvSchema, candidate)) {
    const issues = [...Value.Errors(EnvSchema, candidate)].map(
      (issue) => `${issue.instancePath || '/'}: ${issue.message}`,
    );
    throw new Error(`Invalid environment configuration:\n${issues.join('\n')}`);
  }

  if (prod && candidate.JWT_ACCESS_SECRET.length < 32) {
    throw new Error('JWT_ACCESS_SECRET must be at least 32 characters in production');
  }

  const urlFields = ['APP_URL', 'DB_URL', 'REDIS_URL'] as const;
  const optionalUrlFields = ['S3_ENDPOINT', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'S3_PUBLIC_BASE_URL'] as const;
  for (const field of urlFields) {
    checkUrl(field, candidate[field]);
  }
  for (const field of optionalUrlFields) {
    if (candidate[field].length > 0) {
      checkUrl(field, candidate[field]);
    }
  }

  return candidate;
}

export const env: AppEnv = loadEnv(process.env, { inAot: inAotBuild() });
export const isProduction = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
