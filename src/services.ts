import { isTest } from '@/config/env';
import { getDb } from '@/db';
import { type AdminUsersLister, createDrizzleAdminUsersLister } from '@/features/admin/repository';
import { type AuthRepository, createDrizzleAuthRepository } from '@/features/auth/repository';
import { type MediaRepository, createDrizzleMediaRepository } from '@/features/media/repository';
import { type MailMessage, type Mailer, createMailer } from '@/lib/mailer';
import { type EnqueueEmailOptions, enqueueEmail } from '@/lib/queue';
import { type StorageService, createStorageService } from '@/lib/storage';

export type EmailDispatcher = (message: MailMessage, options?: EnqueueEmailOptions) => Promise<void>;

export interface AppServices {
  authRepo: AuthRepository;
  adminUsersLister: AdminUsersLister;
  mediaRepo: MediaRepository;
  mailer: Mailer;
  dispatchEmail: EmailDispatcher;
  storage: StorageService;
}

let cachedDefaults: AppServices | undefined;
let overrides: Partial<AppServices> = {};

function getDefaults(): AppServices {
  cachedDefaults ??= {
    authRepo: createDrizzleAuthRepository(getDb),
    adminUsersLister: createDrizzleAdminUsersLister(getDb),
    mediaRepo: createDrizzleMediaRepository(getDb),
    mailer: createMailer(),
    dispatchEmail: async (message, options) => {
      if (isTest) {
        await getServices().mailer.send(message);
        return;
      }
      await enqueueEmail(message, options);
    },
    storage: createStorageService(),
  };
  return cachedDefaults;
}

export function getServices(): AppServices {
  const defaults = getDefaults();
  return {
    authRepo: overrides.authRepo ?? defaults.authRepo,
    adminUsersLister: overrides.adminUsersLister ?? defaults.adminUsersLister,
    mediaRepo: overrides.mediaRepo ?? defaults.mediaRepo,
    mailer: overrides.mailer ?? defaults.mailer,
    dispatchEmail: overrides.dispatchEmail ?? defaults.dispatchEmail,
    storage: overrides.storage ?? defaults.storage,
  };
}

/** 测试或自定义宿主环境覆盖默认服务实现（需在测试结束后调用 resetServices） */
export function configureServices(next: Partial<AppServices>): void {
  overrides = { ...overrides, ...next };
}

export function resetServices(): void {
  overrides = {};
}
