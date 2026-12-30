import { isTest } from '@/config/env';
import { getDb } from '@/db';
import { type AdminUsersLister, createDrizzleAdminUsersLister } from '@/features/admin/users/repository';
import { type AuthRepository, createDrizzleAuthRepository } from '@/features/shared/auth/repository';
import { type MailMessage, type Mailer, createMailer } from '@/lib/mailer';
import { type OtpGuard, RedisOtpGuard, createMemoryOtpGuard } from '@/lib/otp-guard';
import { type EnqueueEmailOptions, enqueueEmail } from '@/lib/queue';
import { type StorageService, createStorageService } from '@/lib/storage';

export type EmailDispatcher = (message: MailMessage, options?: EnqueueEmailOptions) => Promise<void>;

export interface AppServices {
  authRepo: AuthRepository;
  adminUsersLister: AdminUsersLister;
  mailer: Mailer;
  dispatchEmail: EmailDispatcher;
  otpGuard: OtpGuard;
  storage: StorageService;
}

let cachedDefaults: AppServices | undefined;
let overrides: Partial<AppServices> = {};
let resolvedServices: AppServices | undefined;

function getDefaults(): AppServices {
  cachedDefaults ??= {
    authRepo: createDrizzleAuthRepository(getDb),
    adminUsersLister: createDrizzleAdminUsersLister(getDb),
    mailer: createMailer(),
    dispatchEmail: async (message, options) => {
      if (isTest) {
        await getServices().mailer.send(message);
        return;
      }
      await enqueueEmail(message, options);
    },
    otpGuard: isTest ? createMemoryOtpGuard() : new RedisOtpGuard(),
    storage: createStorageService(),
  };
  return cachedDefaults;
}

export function getServices(): AppServices {
  if (!resolvedServices) {
    const defaults = getDefaults();
    resolvedServices = {
      authRepo: overrides.authRepo ?? defaults.authRepo,
      adminUsersLister: overrides.adminUsersLister ?? defaults.adminUsersLister,
      mailer: overrides.mailer ?? defaults.mailer,
      dispatchEmail: overrides.dispatchEmail ?? defaults.dispatchEmail,
      otpGuard: overrides.otpGuard ?? defaults.otpGuard,
      storage: overrides.storage ?? defaults.storage,
    };
  }
  return resolvedServices;
}

/** 测试或自定义宿主环境覆盖默认服务实现（需在测试结束后调用 resetServices） */
export function configureServices(next: Partial<AppServices>): void {
  overrides = { ...overrides, ...next };
  resolvedServices = undefined;
}

export function resetServices(): void {
  overrides = {};
  resolvedServices = undefined;
}
