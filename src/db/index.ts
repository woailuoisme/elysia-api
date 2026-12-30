import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import type { BunSQLDatabase } from 'drizzle-orm/bun-sql/postgres';
import { inAotBuild } from 'elysia';
import { round, withTimeout } from 'es-toolkit';
import { env } from '@/config/env';

export type Database = BunSQLDatabase;

let sqlInstance: SQL | undefined;
let dbInstance: Database | undefined;

function getClient(): SQL {
  if (inAotBuild()) {
    throw new Error('Database client must not be initialized during AOT build');
  }
  if (!sqlInstance) {
    sqlInstance = new SQL({
      url: env.DB_URL,
      max: env.DB_POOL_MAX,
      idleTimeout: 30,
      connectionTimeout: 5,
    });
  }
  return sqlInstance;
}

export function getDb(): Database {
  if (!dbInstance) {
    dbInstance = drizzle({ client: getClient() });
  }
  return dbInstance;
}

export async function pingDatabase(timeoutMs = 2500): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const startedAt = performance.now();
  const elapsedMs = () => round(performance.now() - startedAt, 2);
  try {
    await withTimeout(() => getClient()`SELECT 1`, timeoutMs);
    return {
      ok: true,
      latencyMs: elapsedMs(),
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: elapsedMs(),
      error: error instanceof Error ? error.message : 'Database connection error',
    };
  }
}

export async function closeDatabase(): Promise<void> {
  if (sqlInstance) {
    const client = sqlInstance;
    sqlInstance = undefined;
    dbInstance = undefined;
    await client.close({ timeout: 5 });
  }
}
