import { Elysia, setFileTypeDetector } from 'elysia';
import { fileTypeFromBlob } from 'file-type';
import { env } from '@/config/env';
import { closeDatabase, pingDatabase } from '@/db';
import { admin } from '@/features/admin';
import { auth } from '@/features/auth';
import { media } from '@/features/media';
import { users } from '@/features/users';
import { type IdempotencyStore } from '@/lib/idempotency';
import { drainBackgroundEmails } from '@/lib/mailer';
import { type RateLimitStore } from '@/lib/rate-limit';
import { closeRedis, pingRedis } from '@/lib/redis';
import { createTelemetryPlugin } from '@/lib/telemetry';
import { createBodyLimitPlugin } from '@/plugins/body-limit';
import { createCorsPlugin } from '@/plugins/cors';
import { createCronPlugin } from '@/plugins/cron';
import { errorHandlerPlugin } from '@/plugins/error-handler';
import { type HealthPluginDeps, createHealthPlugin } from '@/plugins/health';
import { createIdempotencyPlugin } from '@/plugins/idempotency';
import { createOpenApiPlugin } from '@/plugins/openapi';
import { createRateLimitPlugin } from '@/plugins/rate-limit';
import { requestIdPlugin } from '@/plugins/request-id';
import { createServerTimingPlugin } from '@/plugins/server-timing';
import { getServices } from '@/services';

// Elysia v2 不内置 MIME 嗅探器，必须在路由处理文件上传前显式注册
setFileTypeDetector(fileTypeFromBlob);

export interface AppDeps {
  health?: Partial<HealthPluginDeps>;
  rateLimitStore?: RateLimitStore;
  rateLimitEnabled?: boolean;
  rateLimitMax?: number;
  rateLimitAuthMax?: number;
  idempotencyStore?: IdempotencyStore;
  cronEnabled?: boolean;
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
    .use(createCronPlugin({ enabled: deps.cronEnabled, authRepo: getServices().authRepo }))
    .use(createHealthPlugin(healthDeps))
    .use(auth)
    .use(users)
    .use(admin)
    .use(media)
    .onStop(async (instance) => {
      const cronJobs = (instance as { store?: { cron?: Record<string, { stop?: () => void }> } }).store?.cron;
      if (cronJobs) {
        for (const job of Object.values(cronJobs)) {
          job?.stop?.();
        }
      }
      await drainBackgroundEmails(5000);
      closeRedis();
      await closeDatabase();
    });
}

export const app = createApp();
export type App = typeof app;
