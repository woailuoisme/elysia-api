import { uniq, withTimeout } from 'es-toolkit';
import { logger } from '@/lib/logger';
import { ensureRedisConnected } from '@/lib/redis';

const REDIS_CONNECT_TIMEOUT_MS = 5000;
const REDIS_CIRCUIT_COOLDOWN_MS = 10_000;

export interface CacheConfig {
  namespace: string;
  defaultTtlSeconds?: number;
  /** 传入任意非空值（如 env.REDIS_URL）启用共享 Bun.RedisClient 缓存；留空走进程内内存 store */
  redisUrl?: string;
}

export interface CacheRememberOptions {
  ttlSeconds?: number;
}

export interface CacheClient {
  remember: <T>(key: string, loader: () => Promise<T>, options?: CacheRememberOptions) => Promise<T>;
  invalidate: (...keys: Array<string | undefined | null>) => Promise<void>;
  clear: () => Promise<void>;
}

export interface VersionedCacheClient {
  remember: <T>(key: string, loader: () => Promise<T>, options?: CacheRememberOptions) => Promise<T>;
  bumpVersion: () => Promise<void>;
}

interface InFlightEntry {
  epoch: number;
  promise: Promise<unknown>;
}

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

let circuitOpenUntil = 0;

async function getCacheRedis(): Promise<Bun.RedisClient> {
  if (Date.now() < circuitOpenUntil) {
    throw new Error('Redis cache circuit open during reconnect cooldown');
  }
  try {
    const client = await withTimeout(() => ensureRedisConnected(), REDIS_CONNECT_TIMEOUT_MS);
    circuitOpenUntil = 0;
    return client;
  } catch (error) {
    circuitOpenUntil = Date.now() + REDIS_CIRCUIT_COOLDOWN_MS;
    throw error;
  }
}

/**
 * 构建基于共享 Bun.RedisClient 的命名空间 Cache-Aside 缓存器：
 * - 单飞（in-flight）并发折叠防击穿
 * - epoch 失效保护防止慢读回填覆盖最新写失效
 * - 未配置 redisUrl 时使用进程内内存 store
 * - Redis 故障时 Fail-Open 回退 loader（带 10s 熔断冷却）
 */
export function createCache(config: CacheConfig): CacheClient {
  const defaultTtlSeconds = config.defaultTtlSeconds ?? 60;
  const useRedis = Boolean(config.redisUrl?.trim());
  const memoryStore = new Map<string, MemoryEntry>();
  const genKey = `${config.namespace}:gen`;
  let memoryGen = 0;

  const inFlight = new Map<string, InFlightEntry>();
  const epochs = new Map<string, number>();
  const activeOps = new Map<string, number>();

  const retainEpoch = (key: string): void => {
    activeOps.set(key, (activeOps.get(key) ?? 0) + 1);
  };

  const releaseEpoch = (key: string): void => {
    const next = (activeOps.get(key) ?? 0) - 1;
    if (next <= 0) {
      activeOps.delete(key);
      epochs.delete(key);
      return;
    }
    activeOps.set(key, next);
  };

  const resolveRedisKey = async (key: string): Promise<{ client: Bun.RedisClient; fullKey: string }> => {
    const client = await getCacheRedis();
    const rawGen = await client.get(genKey);
    const parsed = rawGen ? Number.parseInt(rawGen, 10) : 0;
    const safeGen = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    return { client, fullKey: `${config.namespace}:g${safeGen}:${key}` };
  };

  const tryRead = async <T>(key: string): Promise<T | undefined> => {
    if (!useRedis) {
      const memKey = `g${memoryGen}:${key}`;
      const entry = memoryStore.get(memKey);
      if (!entry) {
        return undefined;
      }
      if (entry.expiresAt <= Date.now()) {
        memoryStore.delete(memKey);
        return undefined;
      }
      return JSON.parse(entry.value) as T;
    }

    try {
      const { client, fullKey } = await resolveRedisKey(key);
      const raw = await client.get(fullKey);
      return raw === null ? undefined : (JSON.parse(raw) as T);
    } catch (error) {
      logger.warn({ err: error, namespace: config.namespace, key }, 'Cache read failed; falling back to loader');
      return undefined;
    }
  };

  const tryWrite = async (key: string, value: unknown, ttlSeconds: number, startEpoch: number): Promise<void> => {
    if ((epochs.get(key) ?? 0) !== startEpoch) {
      return;
    }
    const serialized = JSON.stringify(value);
    const safeTtlSeconds = Math.max(1, Math.ceil(ttlSeconds));

    if (!useRedis) {
      memoryStore.set(`g${memoryGen}:${key}`, {
        value: serialized,
        expiresAt: Date.now() + safeTtlSeconds * 1000,
      });
      return;
    }

    try {
      const { client, fullKey } = await resolveRedisKey(key);
      await client.set(fullKey, serialized, 'EX', safeTtlSeconds);
    } catch (error) {
      logger.warn({ err: error, namespace: config.namespace, key }, 'Cache write failed');
    }
  };

  return {
    async remember<T>(key: string, loader: () => Promise<T>, options?: CacheRememberOptions): Promise<T> {
      retainEpoch(key);
      try {
        const attemptRead = async (attempt: 0 | 1): Promise<T> => {
          const attemptEpoch = epochs.get(key) ?? 0;
          const cached = await tryRead<T>(key);
          if (cached !== undefined && (epochs.get(key) ?? 0) === attemptEpoch) {
            return cached;
          }

          const existingFlight = inFlight.get(key);
          if (existingFlight && existingFlight.epoch === attemptEpoch) {
            const flightResult = (await existingFlight.promise) as T;
            if ((epochs.get(key) ?? 0) === attemptEpoch || attempt >= 1) {
              return flightResult;
            }
            return attemptRead(1);
          }

          const ttlSeconds = options?.ttlSeconds ?? defaultTtlSeconds;
          const executionEpoch = epochs.get(key) ?? 0;
          const entry: InFlightEntry = {
            epoch: executionEpoch,
            promise: Promise.resolve()
              .then(() => loader())
              .then(async (value) => {
                if (value !== undefined && value !== null && (epochs.get(key) ?? 0) === executionEpoch) {
                  await tryWrite(key, value, ttlSeconds, executionEpoch);
                }
                return value;
              }),
          };

          inFlight.set(key, entry);
          entry.promise = entry.promise.finally(() => {
            if (inFlight.get(key) === entry) {
              inFlight.delete(key);
            }
          });

          return (await entry.promise) as T;
        };

        return await attemptRead(0);
      } finally {
        releaseEpoch(key);
      }
    },

    async invalidate(...keys) {
      const uniqueKeys = uniq(keys.filter((item): item is string => Boolean(item)));
      if (uniqueKeys.length === 0) {
        return;
      }
      for (const key of uniqueKeys) {
        inFlight.delete(key);
        if (activeOps.has(key)) {
          epochs.set(key, (epochs.get(key) ?? 0) + 1);
        }
      }
      if (!useRedis) {
        for (const key of uniqueKeys) {
          memoryStore.delete(`g${memoryGen}:${key}`);
        }
        return;
      }
      try {
        const client = await getCacheRedis();
        const rawGen = await client.get(genKey);
        const parsed = rawGen ? Number.parseInt(rawGen, 10) : 0;
        const safeGen = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
        await client.del(...uniqueKeys.map((key) => `${config.namespace}:g${safeGen}:${key}`));
      } catch (error) {
        logger.warn({ err: error, namespace: config.namespace, keys: uniqueKeys }, 'Cache invalidation failed');
      }
    },

    async clear() {
      inFlight.clear();
      for (const key of activeOps.keys()) {
        epochs.set(key, (epochs.get(key) ?? 0) + 1);
      }
      if (!useRedis) {
        memoryGen += 1;
        memoryStore.clear();
        return;
      }
      try {
        const client = await getCacheRedis();
        await client.incr(genKey);
      } catch (error) {
        logger.warn({ err: error, namespace: config.namespace }, 'Cache clear failed');
      }
    },
  };
}

/** O(1) Namespace 版本化列表缓存（避免在生产环境执行全键空间 SCAN） */
export function createVersionedCache(config: CacheConfig): VersionedCacheClient {
  const base = createCache(config);
  const useRedis = Boolean(config.redisUrl?.trim());
  const versionKey = `${config.namespace}:ver`;
  let localVersion = 0;

  const readVersion = async (): Promise<number> => {
    if (!useRedis) {
      return localVersion;
    }
    try {
      const client = await getCacheRedis();
      const raw = await client.get(versionKey);
      const parsed = raw ? Number.parseInt(raw, 10) : 0;
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    } catch (error) {
      logger.warn({ err: error, namespace: config.namespace }, 'Failed to read cache namespace version');
      return 0;
    }
  };

  return {
    async remember<T>(key: string, loader: () => Promise<T>, options?: CacheRememberOptions): Promise<T> {
      const version = await readVersion();
      return base.remember(`v${version}:${key}`, loader, options);
    },

    async bumpVersion() {
      if (!useRedis) {
        localVersion += 1;
        return;
      }
      try {
        const client = await getCacheRedis();
        await client.incr(versionKey);
      } catch (error) {
        logger.warn({ err: error, namespace: config.namespace }, 'Failed to bump cache namespace version');
      }
    },
  };
}
