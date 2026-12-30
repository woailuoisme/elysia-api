import { IDEMPOTENCY_DEFAULTS, UUID_REGEX } from '@/constants';
import { ensureRedisConnected } from '@/lib/redis';

const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export interface StoredIdempotentResponse {
  status: number;
  body: string;
  headers: Record<string, string>;
}

export interface IdempotencyStore {
  get(key: string): Promise<StoredIdempotentResponse | null>;
  acquireLock(lockKey: string, ttlMs: number, ownerToken: string): Promise<boolean>;
  releaseLock(lockKey: string, ownerToken: string): Promise<void>;
  set(key: string, value: StoredIdempotentResponse, ttlSeconds: number): Promise<void>;
}

export class RedisIdempotencyStore implements IdempotencyStore {
  async get(key: string): Promise<StoredIdempotentResponse | null> {
    const redis = await ensureRedisConnected();
    const raw = await redis.get(key);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as StoredIdempotentResponse;
  }

  async acquireLock(lockKey: string, ttlMs: number, ownerToken: string): Promise<boolean> {
    const redis = await ensureRedisConnected();
    const reply = await redis.set(lockKey, ownerToken, 'PX', ttlMs, 'NX');
    return reply === 'OK';
  }

  async releaseLock(lockKey: string, ownerToken: string): Promise<void> {
    const redis = await ensureRedisConnected();
    await redis.send('EVAL', [RELEASE_LOCK_LUA, 1, lockKey, ownerToken]);
  }

  async set(key: string, value: StoredIdempotentResponse, ttlSeconds: number): Promise<void> {
    const redis = await ensureRedisConnected();
    await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  }
}

export function isNullBodyStatus(status: number): boolean {
  return status === 204 || status === 205 || status === 304;
}

export function isValidIdempotencyKey(value: string): boolean {
  return value.length === IDEMPOTENCY_DEFAULTS.keyLength && UUID_REGEX.test(value);
}

export function isIdempotencyExcluded(method: string, pathname: string, contentType: string | null): boolean {
  if (!IDEMPOTENCY_DEFAULTS.methods.has(method.toUpperCase())) {
    return true;
  }
  if (contentType && contentType.toLowerCase().includes('multipart/form-data')) {
    return true;
  }
  return IDEMPOTENCY_DEFAULTS.excludedPrefixes.some((prefix) => pathname.startsWith(prefix));
}

export function filterReplayableHeaders(headers: Headers): Record<string, string> {
  const replayable: Record<string, string> = {};
  headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (IDEMPOTENCY_DEFAULTS.nonReplayableHeaders.has(lower)) {
      return;
    }
    if (IDEMPOTENCY_DEFAULTS.nonReplayableHeaderPrefixes.some((prefix) => lower.startsWith(prefix))) {
      return;
    }
    replayable[lower] = value;
  });
  return replayable;
}

export function buildIdempotencyKeys(
  scope: string,
  method: string,
  pathname: string,
  key: string,
  fingerprint: string,
): {
  cacheKey: string;
  lockKey: string;
} {
  const base = `idem:${scope}:${method.toUpperCase()}:${pathname}:${fingerprint}:${key}`;
  return {
    cacheKey: `${base}:res`,
    lockKey: `${base}:lock`,
  };
}
