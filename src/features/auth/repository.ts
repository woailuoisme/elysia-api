import { type SQL, and, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { Database } from '@/db';
import { isPgUniqueViolation } from '@/db/errors';
import {
  type RefreshSessionRow,
  type VerificationPurpose,
  type VerificationTokenRow,
  refreshSessions,
  verificationTokens,
} from '@/db/schema/auth';
import { type NewUserRow, type UserRole, type UserRow, type UserStatus, users } from '@/db/schema/users';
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

export interface AuthRepository {
  withTransaction<T>(fn: (txRepo: AuthRepository) => Promise<T>): Promise<T>;
  findUserByEmail(email: string): Promise<UserRow | null>;
  findUserById(id: string): Promise<UserRow | null>;
  createUser(input: NewUserRow): Promise<UserRow>;
  updateUser(id: string, patch: UserPatchInput): Promise<UserRow | null>;
  deleteUser(id: string): Promise<boolean>;
  createRefreshSession(input: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent: string | null;
    ip: string | null;
  }): Promise<RefreshSessionRow>;
  findRefreshSessionByHash(tokenHash: string): Promise<RefreshSessionRow | null>;
  /** 原子吊销尚未吊销的刷新会话；返回 true 表示当前调用成功抢占轮换权 */
  revokeRefreshSessionByHash(tokenHash: string, revokedAt: Date): Promise<boolean>;
  revokeAllUserSessions(userId: string, revokedAt: Date): Promise<void>;
  createVerificationToken(input: {
    id: string;
    userId: string;
    purpose: VerificationPurpose;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<VerificationTokenRow>;
  /** 原子消费未使用且未过期的验证令牌/OTP，防止并发双重消费 */
  consumeVerificationToken(
    tokenHash: string,
    purpose: VerificationPurpose,
    now: Date,
  ): Promise<VerificationTokenRow | null>;
  deleteVerificationTokenById(id: string): Promise<void>;
  deleteExpiredRecords(now: Date): Promise<{ sessions: number; tokens: number }>;
}

type AuthDb = Pick<Database, 'select' | 'insert' | 'update' | 'delete' | 'transaction'>;

function buildUserUpdateSet(
  patch: UserPatchInput,
): Omit<Partial<typeof users.$inferInsert>, 'sessionVersion'> & { sessionVersion?: number | SQL } {
  const updateSet: Omit<Partial<typeof users.$inferInsert>, 'sessionVersion'> & { sessionVersion?: number | SQL } = {
    updatedAt: new Date(),
  };
  if (patch.name !== undefined) {
    updateSet.name = patch.name;
  }
  if (patch.bio !== undefined) {
    updateSet.bio = patch.bio;
  }
  if (patch.email !== undefined) {
    updateSet.email = patch.email;
  }
  if (patch.role !== undefined) {
    updateSet.role = patch.role;
  }
  if (patch.status !== undefined) {
    updateSet.status = patch.status;
  }
  if (patch.emailVerifiedAt !== undefined) {
    updateSet.emailVerifiedAt = patch.emailVerifiedAt;
  }
  if (patch.passwordHash !== undefined) {
    updateSet.passwordHash = patch.passwordHash;
  }
  if (patch.bumpSessionVersion) {
    updateSet.sessionVersion = sql`${users.sessionVersion} + 1`;
  }
  return updateSet;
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
    async createUser(input) {
      try {
        const [created] = await getDb().insert(users).values(input).returning();
        if (!created) {
          throw new Error('Failed to insert user record');
        }
        return created;
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw new ConflictError('An account with this email already exists');
        }
        throw error;
      }
    },
    async updateUser(id, patch) {
      try {
        const [updated] = await getDb()
          .update(users)
          .set(buildUserUpdateSet(patch))
          .where(eq(users.id, id))
          .returning();
        return updated ?? null;
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          throw new ConflictError('An account with this email already exists');
        }
        throw error;
      }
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
    async findRefreshSessionByHash(tokenHash) {
      const rows = await getDb()
        .select()
        .from(refreshSessions)
        .where(eq(refreshSessions.tokenHash, tokenHash))
        .limit(1);
      return rows[0] ?? null;
    },
    async revokeRefreshSessionByHash(tokenHash, revokedAt) {
      const revoked = await getDb()
        .update(refreshSessions)
        .set({ revokedAt })
        .where(and(eq(refreshSessions.tokenHash, tokenHash), isNull(refreshSessions.revokedAt)))
        .returning({ id: refreshSessions.id });
      return revoked.length > 0;
    },
    async revokeAllUserSessions(userId, revokedAt) {
      await getDb()
        .update(refreshSessions)
        .set({ revokedAt })
        .where(and(eq(refreshSessions.userId, userId), isNull(refreshSessions.revokedAt)));
    },
    async createVerificationToken(input) {
      const [created] = await getDb().insert(verificationTokens).values(input).returning();
      if (!created) {
        throw new Error('Failed to insert verification token');
      }
      return created;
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
    async deleteVerificationTokenById(id) {
      await getDb().delete(verificationTokens).where(eq(verificationTokens.id, id));
    },
    async deleteExpiredRecords(now) {
      const deletedSessions = await getDb()
        .delete(refreshSessions)
        .where(or(lt(refreshSessions.expiresAt, now), isNotNull(refreshSessions.revokedAt)))
        .returning({ id: refreshSessions.id });
      const deletedTokens = await getDb()
        .delete(verificationTokens)
        .where(or(lt(verificationTokens.expiresAt, now), isNotNull(verificationTokens.usedAt)))
        .returning({ id: verificationTokens.id });
      return {
        sessions: deletedSessions.length,
        tokens: deletedTokens.length,
      };
    },
  };
}
