import { Elysia } from 'elysia';
import { env } from '@/config/env';
import { closeDatabase, pingDatabase } from '@/db';
import { admin } from '@/features/admin';
import { client } from '@/features/client';
import { createSystem, type HealthDeps } from '@/features/system';
import { type IdempotencyStore } from '@/lib/idempotency';
import { closeQueues } from '@/lib/queue';
import { type RateLimitStore } from '@/lib/rate-limit';
import { closeRedis, pingRedis } from '@/lib/redis';
import { createTelemetryPlugin } from '@/lib/telemetry';
import { createBodyLimitPlugin } from '@/plugins/body-limit';
import { corsPlugin } from '@/plugins/cors';
import { errorHandlerPlugin } from '@/plugins/error-handler';
import { createIdempotencyPlugin } from '@/plugins/idempotency';
import { openApiPlugin } from '@/plugins/openapi';
import { createRateLimitPlugin } from '@/plugins/rate-limit';
import { requestIdPlugin } from '@/plugins/request-id';
import { serverTimingPlugin } from '@/plugins/server-timing';

export interface AppDeps {
  health?: Partial<HealthDeps>;
  rateLimitStore?: RateLimitStore;
  rateLimitEnabled?: boolean;
  rateLimitMax?: number;
  rateLimitAuthMax?: number;
  idempotencyStore?: IdempotencyStore;
}

export function createApp(deps: AppDeps = {}) {
  const healthDeps: HealthDeps = {
    checkDatabase: deps.health?.checkDatabase ?? pingDatabase,
    checkRedis: deps.health?.checkRedis ?? pingRedis,
  };

  return new Elysia({
    name: 'elysia-api',
    normalize: false,
    serve: {
      maxRequestBodySize: env.BODY_MAX_BYTES,
      idleTimeout: 60,
    },
  })
    .use(requestIdPlugin)
    .use(serverTimingPlugin)
    .use(createTelemetryPlugin())
    .use(corsPlugin)
    .use(createBodyLimitPlugin())
    .use(
      createRateLimitPlugin({
        enabled: deps.rateLimitEnabled,
        max: deps.rateLimitMax,
        authMax: deps.rateLimitAuthMax,
        store: deps.rateLimitStore,
      }),
    )
    .use(
      createIdempotencyPlugin({
        store: deps.idempotencyStore,
      }),
    )
    .use(errorHandlerPlugin)
    .use(openApiPlugin)
    .use(createSystem(healthDeps))
    .use(client)
    .use(admin)
    .onStop(async () => {
      await closeQueues();
      closeRedis();
      await closeDatabase();
    });
}

export const app = createApp();
export type App = typeof app;
