import { getDb } from '@/db';
import { type AdminUsersLister, createDrizzleAdminUsersLister } from '@/features/admin/repository';
import { type AuthRepository, createDrizzleAuthRepository } from '@/features/auth/repository';
import { type MediaRepository, createDrizzleMediaRepository } from '@/features/media/repository';
import { type Mailer, createMailer } from '@/lib/mailer';
import { type StorageService, createStorageService } from '@/lib/storage';

export interface AppServices {
  authRepo: AuthRepository;
  adminUsersLister: AdminUsersLister;
  mediaRepo: MediaRepository;
  mailer: Mailer;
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
