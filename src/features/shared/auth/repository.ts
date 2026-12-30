import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, type SQL, sql } from 'drizzle-orm';
import type { Database } from '@/db';
import { isPgUniqueViolation } from '@/db/errors';
import {
  accounts,
  CREDENTIAL_PROVIDER_ID,
  type SessionRow,
  sessions,
  type VerificationPurpose,
  type VerificationRow,
  verifications,
} from '@/db/schema/auth';
import {
  type NewUserRow,
  PUBLIC_USER_COLUMNS,
  type PublicUserRow,
  type UserRole,
  type UserRow,
  users,
  type UserStatus,
} from '@/db/schema/users';
import { generateUuidV7 } from '@/lib/crypto';
import { ConflictError } from '@/lib/errors';

const SUPERADMIN_LOCK_ID = 72819403;
const ACTIVE_SESSIONS_LIMIT = 100;
const CLEANUP_BATCH_SIZE = 5000;

export interface LiveAdminRecord {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  status: UserStatus;
  sessionVersion: number;
}

export interface UserPatchInput {
  name?: string;
  image?: string | null;
  bio?: string | null;
  email?: string;
  role?: UserRole;
  status?: UserStatus;
  emailVerifiedAt?: Date | null;
  bumpSessionVersion?: boolean;
}

export interface VerificationInsertInput {
  id: string;
  userId: string;
  identifier: VerificationPurpose;
  value: string;
  target?: string | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface VerificationLookup {
  value: string;
  identifier: VerificationPurpose;
}

export interface AuthRepository {
  withTransaction<T>(fn: (txRepo: AuthRepository) => Promise<T>): Promise<T>;
  findUserByEmail(email: string): Promise<UserRow | null>;
  findUserWithCredentialByEmail(email: string): Promise<{ user: UserRow; passwordHash: string } | null>;
  findCredentialPasswordByUserId(userId: string): Promise<string | null>;
  findUserById(id: string): Promise<UserRow | null>;
  /** 事务内锁定目标用户行（FOR UPDATE），消除并发鉴权、死锁与 last-superadmin 竞态 */
  lockUserById(id: string): Promise<UserRow | null>;
  findPublicUserById(id: string): Promise<PublicUserRow | null>;
  findLiveAdminSession(userId: string, sessionId: string, now: Date): Promise<LiveAdminRecord | null>;
  /** 事务内获取全局 superadmin 变更咨询锁，防止并发降级/禁用/删除引发写偏斜 */
  lockSuperadminGuard(): Promise<void>;
  countActiveSuperadmins(): Promise<number>;
  /** 原子创建 user 与对应 credential account（避免产生无凭证孤儿用户） */
  createUserWithCredential(input: NewUserRow, passwordHash: string): Promise<UserRow>;
  updateCredentialPassword(userId: string, passwordHash: string, expectedPasswordHash?: string): Promise<boolean>;
  updateUser(id: string, patch: UserPatchInput, options?: { requireActive?: boolean }): Promise<UserRow | null>;
  deleteUser(id: string): Promise<boolean>;
  createSession(input: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent: string | null;
    ipAddress: string | null;
    createdAt: Date;
  }): Promise<SessionRow>;
  findSessionByHash(tokenHash: string): Promise<SessionRow | null>;
  listActiveSessions(userId: string, now: Date): Promise<SessionRow[]>;
  revokeSessionById(id: string, userId: string, revokedAt: Date): Promise<boolean>;
  /** 原子吊销当前用户的未吊销会话；返回 true 表示成功抢占 */
  revokeSessionByHash(tokenHash: string, revokedAt: Date, userId: string): Promise<boolean>;
  revokeAllUserSessions(userId: string, revokedAt: Date, excludeSessionId?: string): Promise<void>;
  /** 批量原子写入验证记录，避免双写部分成功产生孤立记录 */
  createVerifications(inputs: readonly VerificationInsertInput[]): Promise<VerificationRow[]>;
  findUserIdByAnyVerification(entries: readonly VerificationLookup[]): Promise<string | null>;
  /** 单条原子 SQL 消费任一匹配的未使用且未过期验证令牌/OTP，防止并发双重消费 */
  consumeAnyVerification(entries: readonly VerificationLookup[], now: Date): Promise<VerificationRow | null>;
  /** 作废指定用户与用途下其余尚未使用的一次性验证凭证 */
  invalidateUserVerifications(userId: string, identifiers: readonly VerificationPurpose[], usedAt: Date): Promise<void>;
  /** 按目标邮箱（如 change_email 的待确认新邮箱）作废尚未使用的验证凭证 */
  invalidateActiveVerificationsByTarget(identifier: VerificationPurpose, target: string, usedAt: Date): Promise<void>;
  deleteVerificationsByIds(ids: readonly string[]): Promise<void>;
  deleteExpiredRecords(now: Date): Promise<{ sessions: number; tokens: number }>;
}

type AuthDb = Pick<Database, 'select' | 'insert' | 'update' | 'delete' | 'transaction' | 'execute' | '$count'>;

type UserUpdateSet = Omit<Partial<typeof users.$inferInsert>, 'sessionVersion'> & { sessionVersion?: number | SQL };

async function withUniqueEmailConflict<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isPgUniqueViolation(error, 'user_email_key')) {
      throw new ConflictError('An account with this email already exists');
    }
    throw error;
  }
}

function buildUserUpdateSet(patch: UserPatchInput): UserUpdateSet {
  const { bumpSessionVersion, ...fields } = patch;
  return {
    ...fields,
    ...(bumpSessionVersion ? { sessionVersion: sql`${users.sessionVersion} + 1` } : {}),
    updatedAt: new Date(),
  };
}

function buildVerificationMatch(entries: readonly VerificationLookup[]): SQL {
  const clauses = entries.map((entry) =>
    and(eq(verifications.value, entry.value), eq(verifications.identifier, entry.identifier)),
  );
  return (clauses.length === 1 ? clauses[0] : or(...clauses))!;
}

export function createDrizzleAuthRepository(getDb: () => AuthDb): AuthRepository {
  return {
    async withTransaction(fn) {
      return getDb().transaction((tx) => fn(createDrizzleAuthRepository(() => tx)));
    },
    async findUserByEmail(email) {
      const rows = await getDb().select().from(users).where(eq(users.email, email)).limit(1);
      return rows[0] ?? null;
    },
    async findUserWithCredentialByEmail(email) {
      const rows = await getDb()
        .select({ user: users, passwordHash: accounts.password })
        .from(users)
        .innerJoin(accounts, and(eq(accounts.userId, users.id), eq(accounts.providerId, CREDENTIAL_PROVIDER_ID)))
        .where(eq(users.email, email))
        .limit(1);
      const row = rows[0];
      if (!row?.passwordHash) {
        return null;
      }
      return { user: row.user, passwordHash: row.passwordHash };
    },
    async findCredentialPasswordByUserId(userId) {
      const rows = await getDb()
        .select({ password: accounts.password })
        .from(accounts)
        .where(and(eq(accounts.userId, userId), eq(accounts.providerId, CREDENTIAL_PROVIDER_ID)))
        .limit(1);
      return rows[0]?.password ?? null;
    },
    async findUserById(id) {
      const rows = await getDb().select().from(users).where(eq(users.id, id)).limit(1);
      return rows[0] ?? null;
    },
    async lockUserById(id) {
      const rows = await getDb().select().from(users).where(eq(users.id, id)).for('update').limit(1);
      return rows[0] ?? null;
    },
    async findPublicUserById(id) {
      const rows = await getDb().select(PUBLIC_USER_COLUMNS).from(users).where(eq(users.id, id)).limit(1);
      return rows[0] ?? null;
    },
    async findLiveAdminSession(userId, sessionId, now) {
      const rows = await getDb()
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
          status: users.status,
          sessionVersion: users.sessionVersion,
        })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(
          and(
            eq(sessions.id, sessionId),
            eq(sessions.userId, userId),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, now),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },
    async lockSuperadminGuard() {
      await getDb().execute(sql`SELECT pg_advisory_xact_lock(${SUPERADMIN_LOCK_ID})`);
    },
    async countActiveSuperadmins() {
      return getDb().$count(users, and(eq(users.role, 'superadmin'), eq(users.status, 'active')));
    },
    async createUserWithCredential(input, passwordHash) {
      return withUniqueEmailConflict(async () =>
        getDb().transaction(async (tx) => {
          const [created] = await tx.insert(users).values(input).returning();
          if (!created) {
            throw new Error('Failed to insert user record');
          }
          const now = input.createdAt ?? new Date();
          await tx.insert(accounts).values({
            id: generateUuidV7(),
            userId: created.id,
            accountId: created.id,
            providerId: CREDENTIAL_PROVIDER_ID,
            password: passwordHash,
            createdAt: now,
            updatedAt: now,
          });
          return created;
        }),
      );
    },
    async updateCredentialPassword(userId, passwordHash, expectedPasswordHash) {
      const conditions = [eq(accounts.userId, userId), eq(accounts.providerId, CREDENTIAL_PROVIDER_ID)];
      if (expectedPasswordHash !== undefined) {
        conditions.push(eq(accounts.password, expectedPasswordHash));
      }
      const updated = await getDb()
        .update(accounts)
        .set({ password: passwordHash, updatedAt: new Date() })
        .where(and(...conditions))
        .returning({ id: accounts.id });
      return updated.length > 0;
    },
    async updateUser(id, patch, options) {
      return withUniqueEmailConflict(async () => {
        const conditions = [eq(users.id, id)];
        if (options?.requireActive) {
          conditions.push(eq(users.status, 'active'));
        }
        const [updated] = await getDb()
          .update(users)
          .set(buildUserUpdateSet(patch))
          .where(and(...conditions))
          .returning();
        return updated ?? null;
      });
    },
    async deleteUser(id) {
      const deleted = await getDb().delete(users).where(eq(users.id, id)).returning({ id: users.id });
      return deleted.length > 0;
    },
    async createSession(input) {
      const [created] = await getDb()
        .insert(sessions)
        .values({ ...input, updatedAt: input.createdAt })
        .returning();
      if (!created) {
        throw new Error('Failed to insert session');
      }
      return created;
    },
    async findSessionByHash(tokenHash) {
      const rows = await getDb().select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).limit(1);
      return rows[0] ?? null;
    },
    async listActiveSessions(userId, now) {
      return getDb()
        .select()
        .from(sessions)
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
        .orderBy(desc(sessions.createdAt), desc(sessions.id))
        .limit(ACTIVE_SESSIONS_LIMIT);
    },
    async revokeSessionById(id, userId, revokedAt) {
      const revoked = await getDb()
        .update(sessions)
        .set({ revokedAt, updatedAt: revokedAt })
        .where(and(eq(sessions.id, id), eq(sessions.userId, userId), isNull(sessions.revokedAt)))
        .returning({ id: sessions.id });
      return revoked.length > 0;
    },
    async revokeSessionByHash(tokenHash, revokedAt, userId) {
      const revoked = await getDb()
        .update(sessions)
        .set({ revokedAt, updatedAt: revokedAt })
        .where(and(eq(sessions.tokenHash, tokenHash), eq(sessions.userId, userId), isNull(sessions.revokedAt)))
        .returning({ id: sessions.id });
      return revoked.length > 0;
    },
    async revokeAllUserSessions(userId, revokedAt, excludeSessionId) {
      const conditions = [eq(sessions.userId, userId), isNull(sessions.revokedAt)];
      if (excludeSessionId !== undefined) {
        conditions.push(ne(sessions.id, excludeSessionId));
      }
      await getDb()
        .update(sessions)
        .set({ revokedAt, updatedAt: revokedAt })
        .where(and(...conditions));
    },
    async createVerifications(inputs) {
      if (inputs.length === 0) {
        return [];
      }
      return getDb()
        .insert(verifications)
        .values(
          inputs.map((input) => ({
            id: input.id,
            userId: input.userId,
            identifier: input.identifier,
            value: input.value,
            target: input.target ?? null,
            expiresAt: input.expiresAt,
            createdAt: input.createdAt,
            updatedAt: input.createdAt,
          })),
        )
        .returning();
    },
    async findUserIdByAnyVerification(entries) {
      if (entries.length === 0) {
        return null;
      }
      const rows = await getDb()
        .select({ userId: verifications.userId })
        .from(verifications)
        .where(buildVerificationMatch(entries))
        .limit(1);
      return rows[0]?.userId ?? null;
    },
    async consumeAnyVerification(entries, now) {
      if (entries.length === 0) {
        return null;
      }
      const [consumed] = await getDb()
        .update(verifications)
        .set({ usedAt: now, updatedAt: now })
        .where(and(buildVerificationMatch(entries), isNull(verifications.usedAt), gt(verifications.expiresAt, now)))
        .returning();
      return consumed ?? null;
    },
    async invalidateUserVerifications(userId, identifiers, usedAt) {
      if (identifiers.length === 0) {
        return;
      }
      await getDb()
        .update(verifications)
        .set({ usedAt, updatedAt: usedAt })
        .where(
          and(
            eq(verifications.userId, userId),
            inArray(verifications.identifier, [...identifiers]),
            isNull(verifications.usedAt),
          ),
        );
    },
    async invalidateActiveVerificationsByTarget(identifier, target, usedAt) {
      await getDb()
        .update(verifications)
        .set({ usedAt, updatedAt: usedAt })
        .where(
          and(eq(verifications.identifier, identifier), eq(verifications.target, target), isNull(verifications.usedAt)),
        );
    },
    async deleteVerificationsByIds(ids) {
      if (ids.length === 0) {
        return;
      }
      await getDb()
        .delete(verifications)
        .where(inArray(verifications.id, [...ids]));
    },
    async deleteExpiredRecords(now) {
      const db = getDb();
      // 保留未过期的已吊销会话以维持 refresh token 重放复用检测，按批次递归清理避免单语句长锁与 WAL 抖动
      const deleteInBatches = async (
        table: typeof sessions | typeof verifications,
        whereClause: SQL | undefined,
        total = 0,
      ): Promise<number> => {
        const ids = db.select({ id: table.id }).from(table).where(whereClause).limit(CLEANUP_BATCH_SIZE);
        const deleted = await db.delete(table).where(inArray(table.id, ids)).returning({ id: table.id });
        const count = deleted.length;
        return count < CLEANUP_BATCH_SIZE ? total + count : deleteInBatches(table, whereClause, total + count);
      };
      const [deletedSessions, deletedTokens] = await Promise.all([
        deleteInBatches(sessions, lt(sessions.expiresAt, now)),
        deleteInBatches(verifications, or(lt(verifications.expiresAt, now), isNotNull(verifications.usedAt))),
      ]);
      return {
        sessions: deletedSessions,
        tokens: deletedTokens,
      };
    },
  };
}
