import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { inAotBuild } from 'elysia';
import { withTimeout } from 'es-toolkit';
import { Pool } from 'pg';
import { env } from '@/config/env';

export type Database = NodePgDatabase<Record<string, never>>;

let poolInstance: Pool | undefined;
let dbInstance: Database | undefined;

export function getPool(): Pool {
  if (inAotBuild()) {
    throw new Error('Database pool must not be initialized during AOT build');
  }
  if (!poolInstance) {
    poolInstance = new Pool({
      connectionString: env.DB_URL,
      max: env.DB_POOL_MAX,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30_000,
    });
  }
  return poolInstance;
}

export function getDb(): Database {
  if (!dbInstance) {
    dbInstance = drizzle({ client: getPool() });
  }
  return dbInstance;
}

export async function pingDatabase(timeoutMs = 2500): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const startedAt = performance.now();
  try {
    await withTimeout(() => getPool().query('SELECT 1'), timeoutMs);
    return {
      ok: true,
      latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
      error: error instanceof Error ? error.message : 'Database connection error',
    };
  }
}

export async function closeDatabase(): Promise<void> {
  if (poolInstance) {
    const pool = poolInstance;
    poolInstance = undefined;
    dbInstance = undefined;
    await pool.end();
  }
}
