import { Patterns, cron } from '@elysia/cron';
import { Elysia, inAotBuild } from 'elysia';
import { isTest } from '@/config/env';
import type { AuthRepository } from '@/features/auth/repository';
import { getAppLogger } from '@/lib/logger';

const log = getAppLogger('cron');

export interface CronPluginDeps {
  enabled?: boolean;
  authRepo: AuthRepository;
}

export function createCronPlugin(deps: CronPluginDeps) {
  const enabled = deps.enabled ?? (!isTest && !inAotBuild());
  if (!enabled) {
    return new Elysia({ name: 'cron-disabled' });
  }

  return cron({
    name: 'cleanup-expired-auth-records',
    pattern: Patterns.everyHours(1),
    async run() {
      try {
        const deleted = await deps.authRepo.deleteExpiredRecords(new Date());
        if (deleted.sessions > 0 || deleted.tokens > 0) {
          log.info('Cleaned up expired auth records', deleted);
        }
      } catch (error) {
        log.error('Failed to clean up expired auth records', { err: error });
      }
    },
  });
}
