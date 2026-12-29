import { closeDatabase, getDb } from '@/db';
import { resetDatabaseAndSeed, runDatabaseSeeder } from '../database/seeders';

export async function runSeed(count = 0): Promise<{ adminEmail: string; seededUsers: number }> {
  try {
    return await runDatabaseSeeder(getDb(), count);
  } finally {
    await closeDatabase();
  }
}

export async function runSeedReset(count = 0): Promise<{ adminEmail: string; seededUsers: number }> {
  try {
    return await resetDatabaseAndSeed(getDb(), count);
  } finally {
    await closeDatabase();
  }
}
