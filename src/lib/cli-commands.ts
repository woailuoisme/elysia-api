import type { Command } from 'commander';
import type { AdminAccountRawInput } from '@/lib/admin-account';
import type { AdminRole } from '@/lib/authz';

export function parseSeedCount(raw: string | undefined): number {
  if (!raw || raw.trim() === '') {
    return 0;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 100_000) {
    throw new Error('--count must be an integer between 0 and 100000');
  }
  return value;
}

export function withMigrateOptions(command: Command): Command {
  return command.option('--folder <path>', 'Migrations folder path', './database/migrations');
}

export function withSeedOptions(command: Command): Command {
  return command.option('--count <number>', 'Number of fake regular users to generate', '0');
}

export async function executeMigrate(folder: string): Promise<void> {
  const [{ closeDatabase }, { runMigrations }] = await Promise.all([import('@/db'), import('@/db/migrate')]);
  try {
    await runMigrations(folder);
  } finally {
    await closeDatabase();
  }
}

export async function executeSeed(rawCount: string | undefined): Promise<{ adminEmail: string; seededUsers: number }> {
  const count = parseSeedCount(rawCount);
  const [{ closeDatabase, getDb }, { runDatabaseSeeder }] = await Promise.all([
    import('@/db'),
    import('../../database/seeders'),
  ]);
  try {
    return await runDatabaseSeeder(getDb(), count);
  } finally {
    await closeDatabase();
  }
}

export async function executeSeedReset(count = 0): Promise<{ adminEmail: string; seededUsers: number }> {
  const [{ closeDatabase, getDb }, { resetDatabaseAndSeed }] = await Promise.all([
    import('@/db'),
    import('../../database/seeders'),
  ]);
  try {
    return await resetDatabaseAndSeed(getDb(), count);
  } finally {
    await closeDatabase();
  }
}

export async function executeAdminCreate(
  raw: AdminAccountRawInput,
): Promise<{ created: boolean; email: string; role: AdminRole }> {
  const [{ closeDatabase }, { createAdminAccount }] = await Promise.all([
    import('@/db'),
    import('@/lib/admin-account'),
  ]);
  try {
    const result = await createAdminAccount(raw);
    return {
      created: result.created,
      email: result.input.email,
      role: result.input.role,
    };
  } finally {
    await closeDatabase();
  }
}
