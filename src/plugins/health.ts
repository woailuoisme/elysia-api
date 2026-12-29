import { Elysia, t } from 'elysia';
import { env } from '@/config/env';
import { API_VERSION, ERROR_CODES } from '@/constants';
import { version as APP_VERSION } from '../../package.json';

export interface DependencyCheckResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface HealthPluginDeps {
  checkDatabase: () => Promise<DependencyCheckResult>;
  checkRedis: () => Promise<DependencyCheckResult>;
}

const DependencyStatusSchema = t.Object({
  status: t.UnionEnum(['ok', 'error']),
  latencyMs: t.Number(),
});

const ReadyResponseSchema = t.Object({
  status: t.Literal('ok'),
  checks: t.Object({
    database: DependencyStatusSchema,
    redis: DependencyStatusSchema,
  }),
});

export function createHealthPlugin(deps: HealthPluginDeps) {
  return new Elysia({ name: 'health', tags: ['Health'] })
    .get(
      '/',
      {
        detail: {
          summary: 'Service metadata',
        },
        response: t.Object({
          name: t.String(),
          version: t.String(),
          apiVersion: t.String(),
          status: t.Literal('ok'),
        }),
      },
      // 使用函数 handler，确保全局 hooks 写入的 x-request-id 等响应头不会被静态预计算响应覆盖
      () => ({
        name: env.APP_NAME,
        version: APP_VERSION,
        apiVersion: API_VERSION,
        status: 'ok' as const,
      }),
    )
    .get(
      '/livez',
      {
        detail: {
          summary: 'Liveness probe',
        },
        response: t.Object({
          status: t.Literal('ok'),
        }),
      },
      () => ({ status: 'ok' as const }),
    )
    .get(
      '/readyz',
      {
        detail: {
          summary: 'Readiness probe',
        },
        response: {
          200: ReadyResponseSchema,
          503: t.Object({
            code: t.Literal(ERROR_CODES.SERVICE_UNAVAILABLE),
            message: t.String(),
          }),
        },
      },
      async ({ status }) => {
        const [database, redis] = await Promise.all([deps.checkDatabase(), deps.checkRedis()]);
        if (!database.ok || !redis.ok) {
          return status(503, {
            code: ERROR_CODES.SERVICE_UNAVAILABLE,
            message: 'One or more dependencies are unavailable',
          });
        }

        return {
          status: 'ok' as const,
          checks: {
            database: { status: 'ok' as const, latencyMs: database.latencyMs },
            redis: { status: 'ok' as const, latencyMs: redis.latencyMs },
          },
        };
      },
    );
}
