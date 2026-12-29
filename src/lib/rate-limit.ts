import { RATE_LIMIT_AUTH_PREFIXES, RATE_LIMIT_EXEMPT_PATHS } from '@/constants';
import { ensureRedisConnected } from '@/lib/redis';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetUnixSeconds: number;
  retryAfterSeconds: number;
}

export interface RateLimitStore {
  consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

// 单次 EVAL 原子自增并首次设置过期时间，返回 [当前计数, 剩余毫秒 TTL]
const FIXED_WINDOW_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

export function computeRateLimitResult(
  current: number,
  ttlMs: number,
  limit: number,
  nowMs = Date.now(),
): RateLimitResult {
  const safeTtlMs = Math.max(1000, ttlMs);
  const retryAfterSeconds = Math.max(1, Math.ceil(safeTtlMs / 1000));
  const resetUnixSeconds = Math.ceil((nowMs + safeTtlMs) / 1000);
  const remaining = Math.max(0, limit - current);

  return {
    allowed: current <= limit,
    limit,
    remaining,
    resetUnixSeconds,
    retryAfterSeconds,
  };
}

export class RedisRateLimitStore implements RateLimitStore {
  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const redis = await ensureRedisConnected();
    const reply = (await redis.send('EVAL', [FIXED_WINDOW_LUA, 1, key, String(windowMs)])) as [
      number | string | bigint,
      number | string | bigint,
    ];
    const current = Number(reply[0]);
    const ttlMs = Number(reply[1]);
    return computeRateLimitResult(current, ttlMs, limit);
  }
}

export function isRateLimitExempt(pathname: string): boolean {
  if (RATE_LIMIT_EXEMPT_PATHS.has(pathname)) {
    return true;
  }
  return pathname.startsWith('/docs/');
}

export function isAuthRateLimitPath(pathname: string): boolean {
  return RATE_LIMIT_AUTH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function buildRateLimitHeaders(result: RateLimitResult): Record<string, string> {
  return {
    'x-ratelimit-limit': String(result.limit),
    'x-ratelimit-remaining': String(result.remaining),
    'x-ratelimit-reset': String(result.resetUnixSeconds),
  };
}
