import type { RefreshSessionRow, VerificationPurpose, VerificationTokenRow } from '@/db/schema/auth';
import type { MediaRow } from '@/db/schema/media';
import type { PublicUserRow, UserRow } from '@/db/schema/users';
import type { AdminUsersLister } from '@/features/admin/repository';
import type { AuthRepository } from '@/features/auth/repository';
import type { MediaRepository } from '@/features/media/repository';
import { ConflictError } from '@/lib/errors';
import type { MailMessage, Mailer } from '@/lib/mailer';
import type { StorageService } from '@/lib/storage';

export function createMemoryAuthStore() {
  const usersById = new Map<string, UserRow>();
  const sessionsByHash = new Map<string, RefreshSessionRow>();
  const tokensByHash = new Map<string, VerificationTokenRow>();

  const repo: AuthRepository = {
    async withTransaction(fn) {
      return fn(repo);
    },
    async findUserByEmail(email) {
      for (const user of usersById.values()) {
        if (user.email === email) {
          return { ...user };
        }
      }
      return null;
    },
    async findUserById(id) {
      const rows = usersById.get(id);
      return rows ? { ...rows } : null;
    },
    async findPublicUserById(id) {
      const user = usersById.get(id);
      if (!user) {
        return null;
      }
      const { passwordHash: _, sessionVersion: __, ...publicRow } = user;
      return publicRow;
    },
    async createUser(input) {
      for (const existing of usersById.values()) {
        if (existing.email === input.email) {
          throw new ConflictError('An account with this email already exists');
        }
      }
      const row: UserRow = {
        id: input.id,
        email: input.email,
        passwordHash: input.passwordHash,
        name: input.name,
        bio: input.bio ?? null,
        role: input.role ?? 'user',
        status: input.status ?? 'active',
        emailVerifiedAt: input.emailVerifiedAt ?? null,
        sessionVersion: input.sessionVersion ?? 1,
        createdAt: input.createdAt ?? new Date(),
        updatedAt: input.updatedAt ?? new Date(),
      };
      usersById.set(row.id, row);
      return { ...row };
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
        ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
        ...(patch.email !== undefined ? { email: patch.email } : {}),
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.emailVerifiedAt !== undefined ? { emailVerifiedAt: patch.emailVerifiedAt } : {}),
        ...(patch.passwordHash !== undefined ? { passwordHash: patch.passwordHash } : {}),
        sessionVersion: patch.bumpSessionVersion ? existing.sessionVersion + 1 : existing.sessionVersion,
        updatedAt: new Date(),
      };
      usersById.set(id, next);
      return { ...next };
    },
    async deleteUser(id) {
      return usersById.delete(id);
    },
    async createRefreshSession(input) {
      const row: RefreshSessionRow = {
        ...input,
        revokedAt: null,
        createdAt: new Date(),
      };
      sessionsByHash.set(row.tokenHash, row);
      return { ...row };
    },
    async findRefreshSessionWithUserByHash(tokenHash) {
      const session = sessionsByHash.get(tokenHash);
      if (!session) {
        return null;
      }
      const user = usersById.get(session.userId);
      if (!user) {
        return null;
      }
      return { session: { ...session }, user: { ...user } };
    },
    async revokeRefreshSessionByHash(tokenHash, revokedAt, userId) {
      const row = sessionsByHash.get(tokenHash);
      if (row && !row.revokedAt && (userId === undefined || row.userId === userId)) {
        row.revokedAt = revokedAt;
        return true;
      }
      return false;
    },
    async revokeAllUserSessions(userId, revokedAt) {
      for (const row of sessionsByHash.values()) {
        if (row.userId === userId && !row.revokedAt) {
          row.revokedAt = revokedAt;
        }
      }
    },
    async createVerificationTokens(inputs) {
      return inputs.map((input) => {
        const row: VerificationTokenRow = {
          ...input,
          usedAt: null,
          createdAt: new Date(),
        };
        tokensByHash.set(row.tokenHash, row);
        return { ...row };
      });
    },
    async consumeVerificationToken(tokenHash, purpose: VerificationPurpose, now) {
      const row = tokensByHash.get(tokenHash);
      if (!row || row.purpose !== purpose || row.usedAt || row.expiresAt.getTime() <= now.getTime()) {
        return null;
      }
      row.usedAt = now;
      return { ...row };
    },
    async invalidateUserVerificationTokens(userId, purpose, usedAt) {
      for (const row of tokensByHash.values()) {
        if (row.userId === userId && row.purpose === purpose && !row.usedAt) {
          row.usedAt = usedAt;
        }
      }
    },
    async deleteVerificationTokensByIds(ids) {
      const idSet = new Set(ids);
      for (const [key, row] of tokensByHash.entries()) {
        if (idSet.has(row.id)) {
          tokensByHash.delete(key);
        }
      }
    },
    async deleteExpiredRecords(now) {
      let sessions = 0;
      let tokens = 0;
      for (const [k, s] of sessionsByHash.entries()) {
        if (s.expiresAt < now || s.revokedAt) {
          sessionsByHash.delete(k);
          sessions += 1;
        }
      }
      for (const [k, t] of tokensByHash.entries()) {
        if (t.expiresAt < now || t.usedAt) {
          tokensByHash.delete(k);
          tokens += 1;
        }
      }
      return { sessions, tokens };
    },
  };

  const lister: AdminUsersLister = {
    async list({ parsed, limit, offset }) {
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
      return {
        rows: list.slice(offset, offset + limit).map((u): PublicUserRow => {
          const { passwordHash: _, sessionVersion: __, ...publicRow } = u;
          return publicRow;
        }),
        total: list.length,
      };
    },
  };

  return { repo, lister, usersById, sessionsByHash, tokensByHash };
}

export function createMemoryMediaRepo(): MediaRepository {
  const rows = new Map<string, MediaRow>();
  return {
    async create(input) {
      const row: MediaRow = {
        ...input,
        createdAt: input.createdAt ?? new Date(),
      };
      rows.set(row.id, row);
      return { ...row };
    },
    async findById(id) {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    async list({ ownerId, limit, offset }) {
      const filtered = [...rows.values()]
        .filter((row) => (ownerId ? row.ownerId === ownerId : true))
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return {
        rows: filtered.slice(offset, offset + limit).map((r) => Object.assign({}, r)),
        total: filtered.length,
      };
    },
    async delete(id) {
      return rows.delete(id);
    },
  };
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

export function createMemoryStorage(): StorageService & {
  objects: Map<string, { contentType: string; size: number }>;
} {
  const objects = new Map<string, { contentType: string; size: number }>();
  return {
    bucket: 'test-bucket',
    objects,
    async putObject(input) {
      const size =
        input.body instanceof Blob
          ? input.body.size
          : input.body instanceof ArrayBuffer
            ? input.body.byteLength
            : input.body.byteLength;
      objects.set(input.key, { contentType: input.contentType, size });
    },
    async deleteObject(key) {
      objects.delete(key);
    },
    presignGetUrl(key) {
      return `http://localhost:3900/test-bucket/${key}?signed=1`;
    },
    presignPutUrl(key, contentType, expiresIn = 300) {
      return `http://localhost:3900/test-bucket/${key}?method=PUT&ct=${encodeURIComponent(contentType)}&exp=${expiresIn}`;
    },
    getPublicUrl(key) {
      return `http://localhost:3900/test-bucket/${key}`;
    },
  };
}
