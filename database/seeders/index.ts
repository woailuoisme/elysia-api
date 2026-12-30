import { eq } from 'drizzle-orm';
import { reset, seed } from 'drizzle-seed';
import type { Database } from '@/db';
import { users } from '@/db/schema/users';
import { generateUuidV7 } from '@/lib/crypto';
import { hashPassword } from '@/lib/password';

export const seederTables = { users };

export async function ensureSuperAdmin(db: Database): Promise<string> {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase() || 'admin@example.com';
  const password = process.env.SEED_ADMIN_PASSWORD?.trim() || 'Admin123456!';
  // 先做轻量存在性判断避免重复执行 Argon2id；保留 onConflictDoNothing 处理并发竞争
  if ((await db.$count(users, eq(users.email, email))) > 0) {
    return email;
  }
  const now = new Date();
  await db
    .insert(users)
    .values({
      id: generateUuidV7(),
      email,
      passwordHash: await hashPassword(password),
      name: 'System Admin',
      bio: null,
      role: 'superadmin',
      status: 'active',
      emailVerifiedAt: now,
      sessionVersion: 1,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  return email;
}

export async function runDatabaseSeeder(db: Database, count = 0): Promise<{ adminEmail: string; seededUsers: number }> {
  const adminEmail = await ensureSuperAdmin(db);
  if (count <= 0) {
    return { adminEmail, seededUsers: 0 };
  }

  const defaultHash = await hashPassword('Password123!');
  await seed(db, { users }).refine((funcs) => ({
    users: {
      count,
      columns: {
        id: funcs.uuid(),
        email: funcs.email(),
        passwordHash: funcs.default({ defaultValue: defaultHash }),
        name: funcs.fullName(),
        bio: funcs.default({ defaultValue: null }),
        role: funcs.valuesFromArray({ values: ['user'] }),
        status: funcs.valuesFromArray({ values: ['active'] }),
        emailVerifiedAt: funcs.default({ defaultValue: null }),
        sessionVersion: funcs.default({ defaultValue: 1 }),
      },
    },
  }));

  return { adminEmail, seededUsers: count };
}

export async function resetDatabaseAndSeed(
  db: Database,
  count = 0,
): Promise<{ adminEmail: string; seededUsers: number }> {
  await reset(db, seederTables);
  return runDatabaseSeeder(db, count);
}
