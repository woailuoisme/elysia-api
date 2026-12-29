import { Elysia, setFileTypeDetector } from 'elysia';
import { fileTypeFromBlob } from 'file-type';
import { env } from '@/config/env';
import { closeDatabase, getDb, pingDatabase } from '@/db';
import { createAdminRoutes } from '@/features/admin';
import { type AdminUsersLister, AdminUsersService, createDrizzleAdminUsersLister } from '@/features/admin/service';
import { createAuthRoutes } from '@/features/auth';
import { type AuthRepository, createDrizzleAuthRepository } from '@/features/auth/repository';
import { AuthService } from '@/features/auth/service';
import { createMediaRoutes } from '@/features/media';
import { type MediaRepository, createDrizzleMediaRepository } from '@/features/media/repository';
import { MediaService } from '@/features/media/service';
import { createUsersRoutes } from '@/features/users';
import { UsersService } from '@/features/users/service';
import { type IdempotencyStore } from '@/lib/idempotency';
import { type Mailer, createMailer, drainBackgroundEmails } from '@/lib/mailer';
import { type RateLimitStore } from '@/lib/rate-limit';
import { closeRedis, pingRedis } from '@/lib/redis';
import { type StorageService, createStorageService } from '@/lib/storage';
import { createTelemetryPlugin } from '@/lib/telemetry';
import { createAuthPlugin } from '@/plugins/auth';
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

// Elysia v2 不内置 MIME 嗅探器，必须在路由处理文件上传前显式注册
setFileTypeDetector(fileTypeFromBlob);

export interface AppDeps {
  health?: Partial<HealthPluginDeps>;
  rateLimitStore?: RateLimitStore;
  rateLimitEnabled?: boolean;
  rateLimitMax?: number;
  rateLimitAuthMax?: number;
  idempotencyStore?: IdempotencyStore;
  authRepo?: AuthRepository;
  adminUsersLister?: AdminUsersLister;
  mediaRepo?: MediaRepository;
  mailer?: Mailer;
  storage?: StorageService;
  cronEnabled?: boolean;
}

export function createApp(deps: AppDeps = {}) {
  const healthDeps: HealthPluginDeps = {
    checkDatabase: deps.health?.checkDatabase ?? (() => pingDatabase()),
    checkRedis: deps.health?.checkRedis ?? (() => pingRedis()),
  };

  const authRepo = deps.authRepo ?? createDrizzleAuthRepository(getDb);
  const adminUsersLister = deps.adminUsersLister ?? createDrizzleAdminUsersLister(getDb);
  const mediaRepo = deps.mediaRepo ?? createDrizzleMediaRepository(getDb);
  const mailer = deps.mailer ?? createMailer();
  const storage = deps.storage ?? createStorageService();

  const authPlugin = createAuthPlugin({
    findUserById: (id) => authRepo.findUserById(id),
  });
  const authService = new AuthService({ repo: authRepo, mailer });
  const usersService = new UsersService(authRepo);
  const adminUsersService = new AdminUsersService({ repo: authRepo, lister: adminUsersLister });
  const mediaService = new MediaService({ repo: mediaRepo, storage });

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
    .use(createCronPlugin({ enabled: deps.cronEnabled, authRepo }))
    .use(createHealthPlugin(healthDeps))
    .use(createAuthRoutes({ authPlugin, authService }))
    .use(createUsersRoutes({ authPlugin, usersService }))
    .use(createAdminRoutes({ authPlugin, adminUsersService }))
    .use(createMediaRoutes({ authPlugin, mediaService }))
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
