import { type SQL, and, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { Database } from '@/db';
import { isPgUniqueViolation } from '@/db/errors';
import {
  type RefreshSessionRow,
  type VerificationPurpose,
  type VerificationTokenRow,
  refreshSessions,
  verificationTokens,
} from '@/db/schema/auth';
import {
  type NewUserRow,
  PUBLIC_USER_COLUMNS,
  type PublicUserRow,
  type UserRole,
  type UserRow,
  type UserStatus,
  users,
} from '@/db/schema/users';
import { ConflictError } from '@/lib/errors';

export interface UserPatchInput {
  name?: string;
  bio?: string | null;
  email?: string;
  role?: UserRole;
  status?: UserStatus;
  emailVerifiedAt?: Date | null;
  passwordHash?: string;
  bumpSessionVersion?: boolean;
}

export interface VerificationTokenInsertInput {
  id: string;
  userId: string;
  purpose: VerificationPurpose;
  tokenHash: string;
  expiresAt: Date;
}

export interface AuthRepository {
  withTransaction<T>(fn: (txRepo: AuthRepository) => Promise<T>): Promise<T>;
  findUserByEmail(email: string): Promise<UserRow | null>;
  findUserById(id: string): Promise<UserRow | null>;
  findPublicUserById(id: string): Promise<PublicUserRow | null>;
  createUser(input: NewUserRow): Promise<UserRow>;
  updateUser(id: string, patch: UserPatchInput, options?: { requireActive?: boolean }): Promise<UserRow | null>;
  deleteUser(id: string): Promise<boolean>;
  createRefreshSession(input: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent: string | null;
    ip: string | null;
  }): Promise<RefreshSessionRow>;
  /** 单次 JOIN 读取刷新会话与对应用户，减少刷新接口数据库往返 */
  findRefreshSessionWithUserByHash(tokenHash: string): Promise<{ session: RefreshSessionRow; user: UserRow } | null>;
  /** 原子吊销尚未吊销的刷新会话（传入 userId 时同时校验归属）；返回 true 表示成功抢占 */
  revokeRefreshSessionByHash(tokenHash: string, revokedAt: Date, userId?: string): Promise<boolean>;
  revokeAllUserSessions(userId: string, revokedAt: Date): Promise<void>;
  /** 批量原子写入验证令牌/OTP，避免双写部分成功产生孤立记录 */
  createVerificationTokens(inputs: readonly VerificationTokenInsertInput[]): Promise<VerificationTokenRow[]>;
  /** 原子消费未使用且未过期的验证令牌/OTP，防止并发双重消费 */
  consumeVerificationToken(
    tokenHash: string,
    purpose: VerificationPurpose,
    now: Date,
  ): Promise<VerificationTokenRow | null>;
  /** 作废指定用户与用途下其余尚未使用的一次性验证凭证 */
  invalidateUserVerificationTokens(userId: string, purpose: VerificationPurpose, usedAt: Date): Promise<void>;
  deleteVerificationTokensByIds(ids: readonly string[]): Promise<void>;
  deleteExpiredRecords(now: Date): Promise<{ sessions: number; tokens: number }>;
}

type AuthDb = Pick<Database, 'select' | 'insert' | 'update' | 'delete' | 'transaction'>;

type UserUpdateSet = Omit<Partial<typeof users.$inferInsert>, 'sessionVersion'> & { sessionVersion?: number | SQL };

async function withUniqueEmailConflict<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isPgUniqueViolation(error)) {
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

export function createDrizzleAuthRepository(getDb: () => AuthDb): AuthRepository {
  return {
    async withTransaction(fn) {
      return getDb().transaction((tx) => fn(createDrizzleAuthRepository(() => tx)));
    },
    async findUserByEmail(email) {
      const rows = await getDb().select().from(users).where(eq(users.email, email)).limit(1);
      return rows[0] ?? null;
    },
    async findUserById(id) {
      const rows = await getDb().select().from(users).where(eq(users.id, id)).limit(1);
      return rows[0] ?? null;
    },
    async findPublicUserById(id) {
      const rows = await getDb().select(PUBLIC_USER_COLUMNS).from(users).where(eq(users.id, id)).limit(1);
      return rows[0] ?? null;
    },
    async createUser(input) {
      return withUniqueEmailConflict(async () => {
        const [created] = await getDb().insert(users).values(input).returning();
        if (!created) {
          throw new Error('Failed to insert user record');
        }
        return created;
      });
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
    async createRefreshSession(input) {
      const [created] = await getDb().insert(refreshSessions).values(input).returning();
      if (!created) {
        throw new Error('Failed to insert refresh session');
      }
      return created;
    },
    async findRefreshSessionWithUserByHash(tokenHash) {
      const rows = await getDb()
        .select({ session: refreshSessions, user: users })
        .from(refreshSessions)
        .innerJoin(users, eq(refreshSessions.userId, users.id))
        .where(eq(refreshSessions.tokenHash, tokenHash))
        .limit(1);
      return rows[0] ?? null;
    },
    async revokeRefreshSessionByHash(tokenHash, revokedAt, userId) {
      const conditions = [eq(refreshSessions.tokenHash, tokenHash), isNull(refreshSessions.revokedAt)];
      if (userId !== undefined) {
        conditions.push(eq(refreshSessions.userId, userId));
      }
      const revoked = await getDb()
        .update(refreshSessions)
        .set({ revokedAt })
        .where(and(...conditions))
        .returning({ id: refreshSessions.id });
      return revoked.length > 0;
    },
    async revokeAllUserSessions(userId, revokedAt) {
      await getDb()
        .update(refreshSessions)
        .set({ revokedAt })
        .where(and(eq(refreshSessions.userId, userId), isNull(refreshSessions.revokedAt)));
    },
    async createVerificationTokens(inputs) {
      if (inputs.length === 0) {
        return [];
      }
      return getDb()
        .insert(verificationTokens)
        .values([...inputs])
        .returning();
    },
    async consumeVerificationToken(tokenHash, purpose, now) {
      const [consumed] = await getDb()
        .update(verificationTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(verificationTokens.tokenHash, tokenHash),
            eq(verificationTokens.purpose, purpose),
            isNull(verificationTokens.usedAt),
            gt(verificationTokens.expiresAt, now),
          ),
        )
        .returning();
      return consumed ?? null;
    },
    async invalidateUserVerificationTokens(userId, purpose, usedAt) {
      await getDb()
        .update(verificationTokens)
        .set({ usedAt })
        .where(
          and(
            eq(verificationTokens.userId, userId),
            eq(verificationTokens.purpose, purpose),
            isNull(verificationTokens.usedAt),
          ),
        );
    },
    async deleteVerificationTokensByIds(ids) {
      if (ids.length === 0) {
        return;
      }
      await getDb()
        .delete(verificationTokens)
        .where(inArray(verificationTokens.id, [...ids]));
    },
    async deleteExpiredRecords(now) {
      const db = getDb();
      const [deletedSessions, deletedTokens] = await Promise.all([
        db
          .delete(refreshSessions)
          .where(or(lt(refreshSessions.expiresAt, now), isNotNull(refreshSessions.revokedAt)))
          .returning({ id: refreshSessions.id }),
        db
          .delete(verificationTokens)
          .where(or(lt(verificationTokens.expiresAt, now), isNotNull(verificationTokens.usedAt)))
          .returning({ id: verificationTokens.id }),
      ]);
      return {
        sessions: deletedSessions.length,
        tokens: deletedTokens.length,
      };
    },
  };
}
