import { inAotBuild } from 'elysia';
import { round, withTimeout } from 'es-toolkit';
import { env } from '@/config/env';
import { getAppLogger } from '@/lib/logger';

const log = getAppLogger('redis');

export const REDIS_CLIENT_OPTIONS = {
  connectionTimeout: 5000,
  autoReconnect: true,
  maxRetries: 10,
} as const;

let redisInstance: Bun.RedisClient | undefined;
let connectPromise: Promise<Bun.RedisClient> | undefined;

export function getRedis(): Bun.RedisClient {
  if (inAotBuild()) {
    throw new Error('Redis client must not be initialized during AOT build');
  }
  if (!redisInstance) {
    const client = new Bun.RedisClient(env.REDIS_URL, {
      ...REDIS_CLIENT_OPTIONS,
      enableOfflineQueue: false,
    });
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- Bun.RedisClient exposes onclose only
    client.onclose = (error) => {
      if (redisInstance === client) {
        log.warn('Redis client closed', { err: error });
      }
    };
    redisInstance = client;
  }
  return redisInstance;
}

export async function ensureRedisConnected(): Promise<Bun.RedisClient> {
  const client = getRedis();
  if (client.connected) {
    return client;
  }
  connectPromise ??= client
    .connect()
    .then(() => client)
    .finally(() => {
      connectPromise = undefined;
    });
  return connectPromise;
}

export async function pingRedis(timeoutMs = 2000): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const startedAt = performance.now();
  const elapsedMs = () => round(performance.now() - startedAt, 2);
  try {
    const reply: string = await withTimeout(async () => {
      const client = await ensureRedisConnected();
      return client.ping();
    }, timeoutMs);
    if (reply !== 'PONG') {
      return {
        ok: false,
        latencyMs: elapsedMs(),
        error: `Unexpected Redis ping reply: ${reply}`,
      };
    }
    return {
      ok: true,
      latencyMs: elapsedMs(),
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: elapsedMs(),
      error: error instanceof Error ? error.message : 'Redis connection error',
    };
  }
}

export function closeRedis(): void {
  connectPromise = undefined;
  if (redisInstance) {
    const client = redisInstance;
    redisInstance = undefined;
    client.close();
  }
}
