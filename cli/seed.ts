import { closeDatabase, getDb } from '@/db';
import { resetDatabaseAndSeed } from '../database/seeders';

export async function runSeedReset(count = 0): Promise<{ adminEmail: string; seededUsers: number }> {
  try {
    return await resetDatabaseAndSeed(getDb(), count);
  } finally {
    await closeDatabase();
  }
}
