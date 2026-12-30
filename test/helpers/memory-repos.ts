import {
  type AccountRow,
  CREDENTIAL_PROVIDER_ID,
  type SessionRow,
  type VerificationPurpose,
  type VerificationRow,
} from '@/db/schema/auth';
import type { PublicUserRow, UserRow } from '@/db/schema/users';
import type { AdminUsersLister } from '@/features/admin/users/repository';
import type { AuthRepository } from '@/features/shared/auth/repository';
import { generateUuidV7 } from '@/lib/crypto';
import { ConflictError } from '@/lib/errors';
import type { MailMessage, Mailer } from '@/lib/mailer';

function cloneMap<K, V extends object>(source: Map<K, V>): Map<K, V> {
  const copy = new Map<K, V>();
  for (const [k, v] of source.entries()) {
    copy.set(k, Object.assign({}, v));
  }
  return copy;
}

function restoreMap<K, V>(target: Map<K, V>, snapshot: Map<K, V>): void {
  target.clear();
  for (const [k, v] of snapshot.entries()) {
    target.set(k, v);
  }
}

export function createMemoryAuthStore() {
  const usersById = new Map<string, UserRow>();
  const accountsByUserId = new Map<string, AccountRow>();
  const sessionsByHash = new Map<string, SessionRow>();
  const verificationsByValue = new Map<string, VerificationRow>();

  const repo: AuthRepository = {
    async withTransaction(fn) {
      const snapUsers = cloneMap(usersById);
      const snapAccounts = cloneMap(accountsByUserId);
      const snapSessions = cloneMap(sessionsByHash);
      const snapVerifications = cloneMap(verificationsByValue);
      try {
        return await fn(repo);
      } catch (error) {
        restoreMap(usersById, snapUsers);
        restoreMap(accountsByUserId, snapAccounts);
        restoreMap(sessionsByHash, snapSessions);
        restoreMap(verificationsByValue, snapVerifications);
        throw error;
      }
    },
    async findUserByEmail(email) {
      for (const user of usersById.values()) {
        if (user.email === email) {
          return { ...user };
        }
      }
      return null;
    },
    async findUserWithCredentialByEmail(email) {
      for (const user of usersById.values()) {
        if (user.email === email) {
          const passwordHash = accountsByUserId.get(user.id)?.password;
          return passwordHash ? { user: { ...user }, passwordHash } : null;
        }
      }
      return null;
    },
    async findCredentialPasswordByUserId(userId) {
      return accountsByUserId.get(userId)?.password ?? null;
    },
    async findUserById(id) {
      const row = usersById.get(id);
      return row ? { ...row } : null;
    },
    async lockUserById(id) {
      const row = usersById.get(id);
      return row ? { ...row } : null;
    },
    async findPublicUserById(id) {
      const user = usersById.get(id);
      if (!user) {
        return null;
      }
      const { sessionVersion: _, ...publicRow } = user;
      return publicRow;
    },
    async findLiveAdminSession(userId, sessionId, now) {
      const user = usersById.get(userId);
      if (!user) {
        return null;
      }
      for (const session of sessionsByHash.values()) {
        if (
          session.id === sessionId &&
          session.userId === userId &&
          !session.revokedAt &&
          session.expiresAt.getTime() > now.getTime()
        ) {
          return {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            status: user.status,
            sessionVersion: user.sessionVersion,
          };
        }
      }
      return null;
    },
    async lockSuperadminGuard() {},
    async countActiveSuperadmins() {
      let count = 0;
      for (const user of usersById.values()) {
        if (user.role === 'superadmin' && user.status === 'active') {
          count += 1;
        }
      }
      return count;
    },
    async createUserWithCredential(input, passwordHash) {
      for (const existing of usersById.values()) {
        if (existing.email === input.email) {
          throw new ConflictError('An account with this email already exists');
        }
      }
      const now = input.createdAt ?? new Date();
      const row: UserRow = {
        id: input.id,
        email: input.email,
        name: input.name,
        image: input.image ?? null,
        bio: input.bio ?? null,
        role: input.role ?? 'user',
        status: input.status ?? 'active',
        emailVerifiedAt: input.emailVerifiedAt ?? null,
        sessionVersion: input.sessionVersion ?? 1,
        createdAt: now,
        updatedAt: input.updatedAt ?? now,
      };
      const accountRow: AccountRow = {
        id: generateUuidV7(),
        userId: row.id,
        accountId: row.id,
        providerId: CREDENTIAL_PROVIDER_ID,
        accessToken: null,
        refreshToken: null,
        idToken: null,
        accessTokenExpiresAt: null,
        refreshTokenExpiresAt: null,
        scope: null,
        password: passwordHash,
        createdAt: now,
        updatedAt: now,
      };
      usersById.set(row.id, row);
      accountsByUserId.set(row.id, accountRow);
      return { ...row };
    },
    async updateCredentialPassword(userId, passwordHash, expectedPasswordHash) {
      const account = accountsByUserId.get(userId);
      if (!account || (expectedPasswordHash !== undefined && account.password !== expectedPasswordHash)) {
        return false;
      }
      accountsByUserId.set(userId, { ...account, password: passwordHash, updatedAt: new Date() });
      return true;
    },
    async updateUser(id, patch, options) {
      const existing = usersById.get(id);
      if (!existing || (options?.requireActive && existing.status !== 'active')) {
        return null;
      }
      if (patch.email !== undefined && patch.email !== existing.email) {
        for (const other of usersById.values()) {
          if (other.id !== id && other.email === patch.email) {
            throw new ConflictError('An account with this email already exists');
          }
        }
      }
      const next: UserRow = {
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.image !== undefined ? { image: patch.image } : {}),
        ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
        ...(patch.email !== undefined ? { email: patch.email } : {}),
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.emailVerifiedAt !== undefined ? { emailVerifiedAt: patch.emailVerifiedAt } : {}),
        sessionVersion: patch.bumpSessionVersion ? existing.sessionVersion + 1 : existing.sessionVersion,
        updatedAt: new Date(),
      };
      usersById.set(id, next);
      return { ...next };
    },
    async deleteUser(id) {
      const deleted = usersById.delete(id);
      if (deleted) {
        accountsByUserId.delete(id);
        for (const [hash, session] of sessionsByHash.entries()) {
          if (session.userId === id) {
            sessionsByHash.delete(hash);
          }
        }
        for (const [value, verification] of verificationsByValue.entries()) {
          if (verification.userId === id) {
            verificationsByValue.delete(value);
          }
        }
      }
      return deleted;
    },
    async createSession(input) {
      const row: SessionRow = {
        ...input,
        revokedAt: null,
        updatedAt: input.createdAt,
      };
      sessionsByHash.set(row.tokenHash, row);
      return { ...row };
    },
    async findSessionByHash(tokenHash) {
      const session = sessionsByHash.get(tokenHash);
      return session ? { ...session } : null;
    },
    async listActiveSessions(userId, now) {
      return [...sessionsByHash.values()]
        .filter((s) => s.userId === userId && !s.revokedAt && s.expiresAt.getTime() > now.getTime())
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
        .slice(0, 100)
        .map((s) => Object.assign({}, s));
    },
    async revokeSessionById(id, userId, revokedAt) {
      for (const row of sessionsByHash.values()) {
        if (row.id === id && row.userId === userId && !row.revokedAt) {
          row.revokedAt = revokedAt;
          row.updatedAt = revokedAt;
          return true;
        }
      }
      return false;
    },
    async revokeSessionByHash(tokenHash, revokedAt, userId) {
      const row = sessionsByHash.get(tokenHash);
      if (row && !row.revokedAt && row.userId === userId) {
        row.revokedAt = revokedAt;
        row.updatedAt = revokedAt;
        return true;
      }
      return false;
    },
    async revokeAllUserSessions(userId, revokedAt, excludeSessionId) {
      for (const row of sessionsByHash.values()) {
        if (row.userId === userId && !row.revokedAt && row.id !== excludeSessionId) {
          row.revokedAt = revokedAt;
          row.updatedAt = revokedAt;
        }
      }
    },
    async createVerifications(inputs) {
      return inputs.map((input) => {
        const row: VerificationRow = {
          id: input.id,
          userId: input.userId,
          identifier: input.identifier,
          value: input.value,
          target: input.target ?? null,
          expiresAt: input.expiresAt,
          usedAt: null,
          createdAt: input.createdAt,
          updatedAt: input.createdAt,
        };
        verificationsByValue.set(row.value, row);
        return { ...row };
      });
    },
    async findUserIdByAnyVerification(entries) {
      for (const entry of entries) {
        const row = verificationsByValue.get(entry.value);
        if (row && row.identifier === entry.identifier) {
          return row.userId;
        }
      }
      return null;
    },
    async consumeAnyVerification(entries, now) {
      for (const entry of entries) {
        const row = verificationsByValue.get(entry.value);
        if (row && row.identifier === entry.identifier && !row.usedAt && row.expiresAt.getTime() > now.getTime()) {
          row.usedAt = now;
          row.updatedAt = now;
          return { ...row };
        }
      }
      return null;
    },
    async invalidateUserVerifications(userId, identifiers: readonly VerificationPurpose[], usedAt) {
      const idSet = new Set(identifiers);
      for (const row of verificationsByValue.values()) {
        if (row.userId === userId && idSet.has(row.identifier) && !row.usedAt) {
          row.usedAt = usedAt;
          row.updatedAt = usedAt;
        }
      }
    },
    async invalidateActiveVerificationsByTarget(identifier, target, usedAt) {
      for (const row of verificationsByValue.values()) {
        if (row.identifier === identifier && row.target === target && !row.usedAt) {
          row.usedAt = usedAt;
          row.updatedAt = usedAt;
        }
      }
    },
    async deleteVerificationsByIds(ids) {
      const idSet = new Set(ids);
      for (const [key, row] of verificationsByValue.entries()) {
        if (idSet.has(row.id)) {
          verificationsByValue.delete(key);
        }
      }
    },
    async deleteExpiredRecords(now) {
      let sessions = 0;
      let tokens = 0;
      for (const [k, s] of sessionsByHash.entries()) {
        if (s.expiresAt < now) {
          sessionsByHash.delete(k);
          sessions += 1;
        }
      }
      for (const [k, t] of verificationsByValue.entries()) {
        if (t.expiresAt < now || t.usedAt) {
          verificationsByValue.delete(k);
          tokens += 1;
        }
      }
      return { sessions, tokens };
    },
  };

  const lister: AdminUsersLister = {
    async list({ parsed, limit, offset, skipCount }) {
      let list = [...usersById.values()];
      for (const filter of parsed.filters) {
        list = list.filter((u) => {
          const fieldVal = u[filter.field as keyof UserRow];
          if (fieldVal instanceof Date && ['gt', 'gte', 'lt', 'lte'].includes(filter.operator)) {
            const target = new Date(filter.values[0] ?? '').getTime();
            const current = fieldVal.getTime();
            if (filter.operator === 'gt') {
              return current > target;
            }
            if (filter.operator === 'gte') {
              return current >= target;
            }
            if (filter.operator === 'lt') {
              return current < target;
            }
            return current <= target;
          }
          const raw = String(fieldVal ?? '');
          if (filter.operator === 'like') {
            return filter.values.some((v) => raw.toLowerCase().includes(v.toLowerCase()));
          }
          if (filter.operator === 'neq') {
            return !filter.values.includes(raw);
          }
          return filter.values.includes(raw);
        });
      }
      if (parsed.search) {
        const needle = parsed.search.toLowerCase();
        list = list.filter((u) => u.email.toLowerCase().includes(needle) || u.name.toLowerCase().includes(needle));
      }
      const primarySort = parsed.sorts[0];
      if (primarySort) {
        const dir = primarySort.direction === 'desc' ? -1 : 1;
        list.sort((a, b) => {
          const av = a[primarySort.field as keyof UserRow];
          const bv = b[primarySort.field as keyof UserRow];
          if (av instanceof Date && bv instanceof Date) {
            return (av.getTime() - bv.getTime()) * dir;
          }
          return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
        });
      }
      const sliced = list.slice(offset, offset + limit).map((u): PublicUserRow => {
        const { sessionVersion: _, ...publicRow } = u;
        return publicRow;
      });
      return {
        rows: sliced,
        total: skipCount ? sliced.length : list.length,
      };
    },
  };

  return { repo, lister, usersById, accountsByUserId, sessionsByHash, verificationsByValue };
}

export function createMemoryMailer(): Mailer & { sent: MailMessage[] } {
  const sent: MailMessage[] = [];
  return {
    sent,
    async send(message) {
      sent.push(message);
    },
  };
}
