import { Elysia, setFileTypeDetector } from 'elysia';
import { fileTypeFromBlob } from 'file-type';
import { env } from '@/config/env';
import { closeDatabase, pingDatabase } from '@/db';
import { admin } from '@/features/admin';
import { auth } from '@/features/auth';
import { media } from '@/features/media';
import { users } from '@/features/users';
import { type IdempotencyStore } from '@/lib/idempotency';
import { closeQueues } from '@/lib/queue';
import { type RateLimitStore } from '@/lib/rate-limit';
import { closeRedis, pingRedis } from '@/lib/redis';
import { createTelemetryPlugin } from '@/lib/telemetry';
import { createBodyLimitPlugin } from '@/plugins/body-limit';
import { createCorsPlugin } from '@/plugins/cors';
import { errorHandlerPlugin } from '@/plugins/error-handler';
import { type HealthPluginDeps, createHealthPlugin } from '@/plugins/health';
import { createIdempotencyPlugin } from '@/plugins/idempotency';
import { createOpenApiPlugin } from '@/plugins/openapi';
import { createRateLimitPlugin } from '@/plugins/rate-limit';
import { requestIdPlugin } from '@/plugins/request-id';
import { createServerTimingPlugin } from '@/plugins/server-timing';

// Elysia v2 不内置 MIME 嗅探器，必须在路由处理文件上传前显式注册
setFileTypeDetector(fileTypeFromBlob);

const respondNoFavicon = () =>
  new Response(null, {
    status: 204,
    headers: { 'cache-control': 'public, max-age=86400' },
  });

export interface AppDeps {
  health?: Partial<HealthPluginDeps>;
  rateLimitStore?: RateLimitStore;
  rateLimitEnabled?: boolean;
  rateLimitMax?: number;
  rateLimitAuthMax?: number;
  idempotencyStore?: IdempotencyStore;
}

export function createApp(deps: AppDeps = {}) {
  const healthDeps: HealthPluginDeps = {
    checkDatabase: deps.health?.checkDatabase ?? (() => pingDatabase()),
    checkRedis: deps.health?.checkRedis ?? (() => pingRedis()),
  };

  return new Elysia({
    name: 'elysia-api',
    normalize: false,
    serve: {
      maxRequestBodySize: env.MEDIA_MAX_FILE_SIZE,
      idleTimeout: 60,
    },
  })
    .use(requestIdPlugin)
    .use(createServerTimingPlugin())
    .use(createTelemetryPlugin())
    .use(createCorsPlugin())
    .use(errorHandlerPlugin)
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
    .use(createOpenApiPlugin())
    .get('/favicon.ico', { detail: { hide: true } }, respondNoFavicon)
    .head('/favicon.ico', { detail: { hide: true } }, respondNoFavicon)
    .use(createHealthPlugin(healthDeps))
    .use(auth)
    .use(users)
    .use(admin)
    .use(media)
    .onStop(async () => {
      await closeQueues();
      closeRedis();
      await closeDatabase();
    });
}

export const app = createApp();
export type App = typeof app;
