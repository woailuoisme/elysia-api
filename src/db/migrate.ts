import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { getDb } from '@/db';
import { logger } from '@/lib/logger';

export async function runMigrations(migrationsFolder = './database/migrations'): Promise<void> {
  const db = getDb();
  const result = await migrate(db, { migrationsFolder });
  if (result && 'exitCode' in result) {
    throw new Error(`Database migration failed with exitCode=${result.exitCode}`);
  }
  logger.info({ migrationsFolder }, 'Database migrations applied');
}
