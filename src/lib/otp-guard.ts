import type { VerificationPurpose } from '@/db/schema/auth';
import { ensureRedisConnected } from '@/lib/redis';

export const OTP_GUARD_DEFAULTS = {
  sendCooldownSeconds: 60,
  maxFailedAttempts: 5,
  attemptWindowSeconds: 600,
} as const;

export interface OtpGuard {
  /** 返回 true 表示允许发信并已写入冷却标记；false 表示处于冷却窗口 */
  allowSend(scope: VerificationPurpose, email: string): Promise<boolean>;
  /** 累加校验失败次数；达到上限返回 true（调用方应立即作废活跃验证记录）并重置计数 */
  recordFailure(scope: VerificationPurpose, email: string): Promise<boolean>;
  /** 验证成功后清空失败计数 */
  clearFailures(scope: VerificationPurpose, email: string): Promise<void>;
}

const FAIL_ATTEMPT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
if current >= tonumber(ARGV[2]) then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0
`;

function cooldownKey(scope: VerificationPurpose, email: string): string {
  return `otp:cd:${scope}:${email}`;
}

function failureKey(scope: VerificationPurpose, email: string): string {
  return `otp:fail:${scope}:${email}`;
}

export class RedisOtpGuard implements OtpGuard {
  async allowSend(scope: VerificationPurpose, email: string): Promise<boolean> {
    const redis = await ensureRedisConnected();
    const reply: unknown = await redis.send('SET', [
      cooldownKey(scope, email),
      '1',
      'NX',
      'EX',
      String(OTP_GUARD_DEFAULTS.sendCooldownSeconds),
    ]);
    return reply === 'OK';
  }

  async recordFailure(scope: VerificationPurpose, email: string): Promise<boolean> {
    const redis = await ensureRedisConnected();
    const locked: unknown = await redis.send('EVAL', [
      FAIL_ATTEMPT_LUA,
      1,
      failureKey(scope, email),
      String(OTP_GUARD_DEFAULTS.attemptWindowSeconds),
      String(OTP_GUARD_DEFAULTS.maxFailedAttempts),
    ]);
    return Number(locked) === 1;
  }

  async clearFailures(scope: VerificationPurpose, email: string): Promise<void> {
    const redis = await ensureRedisConnected();
    await redis.del(failureKey(scope, email));
  }
}

export function createMemoryOtpGuard(now: () => number = Date.now): OtpGuard {
  const cooldowns = new Map<string, number>();
  const failures = new Map<string, { count: number; expiresAt: number }>();

  return {
    allowSend(scope, email) {
      const key = cooldownKey(scope, email);
      const ts = now();
      const until = cooldowns.get(key);
      if (until !== undefined && until > ts) {
        return Promise.resolve(false);
      }
      cooldowns.set(key, ts + OTP_GUARD_DEFAULTS.sendCooldownSeconds * 1000);
      return Promise.resolve(true);
    },
    recordFailure(scope, email) {
      const key = failureKey(scope, email);
      const ts = now();
      const current = failures.get(key);
      const nextCount = current && current.expiresAt > ts ? current.count + 1 : 1;
      if (nextCount >= OTP_GUARD_DEFAULTS.maxFailedAttempts) {
        failures.delete(key);
        return Promise.resolve(true);
      }
      failures.set(key, {
        count: nextCount,
        expiresAt:
          current && current.expiresAt > ts ? current.expiresAt : ts + OTP_GUARD_DEFAULTS.attemptWindowSeconds * 1000,
      });
      return Promise.resolve(false);
    },
    clearFailures(scope, email) {
      failures.delete(failureKey(scope, email));
      return Promise.resolve();
    },
  };
}
