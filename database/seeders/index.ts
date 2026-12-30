import { and, eq } from 'drizzle-orm';
import { reset } from 'drizzle-seed';
import { chunk } from 'es-toolkit';
import type { Database } from '@/db';
import { accounts, CREDENTIAL_PROVIDER_ID } from '@/db/schema/auth';
import { users } from '@/db/schema/users';
import { generateUuidV7 } from '@/lib/crypto';
import { hashPassword } from '@/lib/password';

const seederTables = { users, accounts };
const SEED_INSERT_BATCH_SIZE = 1000;

function buildCredentialAccount(userId: string, passwordHash: string, now: Date) {
  return {
    id: generateUuidV7(),
    userId,
    accountId: userId,
    providerId: CREDENTIAL_PROVIDER_ID,
    password: passwordHash,
    createdAt: now,
    updatedAt: now,
  };
}

export async function ensureSuperAdmin(db: Database): Promise<string> {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase() || 'admin@example.com';
  const password = process.env.SEED_ADMIN_PASSWORD?.trim() || 'Admin123456!';

  // 单次 LEFT JOIN 判定管理员及凭证账户是否存在，避免重复 Argon2id 与并发竞态
  const rows = await db
    .select({ userId: users.id, accountId: accounts.id })
    .from(users)
    .leftJoin(accounts, and(eq(accounts.userId, users.id), eq(accounts.providerId, CREDENTIAL_PROVIDER_ID)))
    .where(eq(users.email, email))
    .limit(1);

  if (rows[0]?.accountId) {
    return email;
  }

  const now = new Date();
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    const existing = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    let userId = existing[0]?.id;
    if (!userId) {
      const [inserted] = await tx
        .insert(users)
        .values({
          id: generateUuidV7(),
          email,
          name: 'System Admin',
          role: 'superadmin',
          emailVerifiedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: users.id });
      userId =
        inserted?.id ?? (await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1))[0]?.id;
    }
    if (!userId) {
      return;
    }
    await tx
      .insert(accounts)
      .values(buildCredentialAccount(userId, passwordHash, now))
      .onConflictDoNothing();
  });
  return email;
}

export async function runDatabaseSeeder(db: Database, count = 0): Promise<{ adminEmail: string; seededUsers: number }> {
  const adminEmail = await ensureSuperAdmin(db);
  if (count <= 0) {
    return { adminEmail, seededUsers: 0 };
  }

  const defaultHash = await hashPassword('Password123!');
  const runId = generateUuidV7().slice(0, 12);
  const now = new Date();
  // 全量使用 UUIDv7 并分批写入，避免 UUIDv4 违约、LIKE 扫描与 PostgreSQL 65535 参数上限
  const userRows = Array.from({ length: count }, (_, idx) => ({
    id: generateUuidV7(),
    email: `seed_${runId}_${idx + 1}@example.com`,
    name: `Seed User ${idx + 1}`,
    role: 'user' as const,
    createdAt: now,
    updatedAt: now,
  }));
  const accountRows = userRows.map((row) => buildCredentialAccount(row.id, defaultHash, now));

  const insertChunks = async (
    table: typeof users | typeof accounts,
    batches: (typeof users.$inferInsert | typeof accounts.$inferInsert)[][],
  ): Promise<void> => {
    const [head, ...tail] = batches;
    if (!head) {
      return;
    }
    await db
      .insert(table)
      .values(head as never)
      .onConflictDoNothing();
    await insertChunks(table, tail);
  };

  await insertChunks(users, chunk(userRows, SEED_INSERT_BATCH_SIZE));
  await insertChunks(accounts, chunk(accountRows, SEED_INSERT_BATCH_SIZE));

  return { adminEmail, seededUsers: count };
}

export async function resetDatabaseAndSeed(
  db: Database,
  count = 0,
): Promise<{ adminEmail: string; seededUsers: number }> {
  await reset(db, seederTables);
  return runDatabaseSeeder(db, count);
}
