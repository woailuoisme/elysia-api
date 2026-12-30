import { pick } from 'es-toolkit';
import type { UserRow } from '@/db/schema/users';
import type { AuthRepository } from '@/features/shared/auth/repository';
import {
  ALL_VERIFICATION_PURPOSES,
  SENSITIVE_VERIFICATION_PURPOSES,
  applyPasswordResetInTx,
  normalizeEmail,
} from '@/features/shared/auth/service';
import { type PublicUser, toPublicUser } from '@/features/shared/users/model';
import { generateUuidV7 } from '@/lib/crypto';
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { type ExcelColumn, exportObjectsToExcelBuffer, neutralizeFormulaInjection } from '@/lib/excel';
import { type PaginatedResponse, buildPaginatedResponse, normalizePagination } from '@/lib/pagination';
import { hashPassword } from '@/lib/password';
import { parseQueryString } from '@/lib/query-builder';
import { getServices } from '@/services';
import * as AdminModel from './model';
import { ADMIN_USERS_QUERY_CONFIG } from './repository';

const EXPORT_MAX_ROWS = 1000;

function textCol(header: string, getter: (row: PublicUser) => string, width: number): ExcelColumn<PublicUser> {
  return { header, type: String, value: (row) => neutralizeFormulaInjection(getter(row)), width };
}

const EXPORT_COLUMNS: ExcelColumn<PublicUser>[] = [
  textCol('ID', (row) => row.id, 38),
  textCol('Email', (row) => row.email, 28),
  textCol('Name', (row) => row.name, 20),
  textCol('Role', (row) => row.role, 12),
  textCol('Status', (row) => row.status, 12),
  textCol('Created At', (row) => row.createdAt, 26),
];

async function assertNotLastActiveSuperadmin(txRepo: AuthRepository, existing: UserRow, message: string) {
  if (existing.role === 'superadmin' && existing.status === 'active' && (await txRepo.countActiveSuperadmins()) <= 1) {
    throw new ForbiddenError(message);
  }
}

export async function listUsers(
  url: string,
  paginationInput: { page?: number; pageSize?: number },
): Promise<PaginatedResponse<Partial<PublicUser> | PublicUser>> {
  const parsed = parseQueryString(url, ADMIN_USERS_QUERY_CONFIG);
  const { page, pageSize, limit, offset } = normalizePagination(paginationInput);
  const { rows, total } = await getServices().adminUsersLister.list({ parsed, limit, offset });

  const items = rows.map((row) => {
    const publicUser = toPublicUser(row);
    return parsed.fields && parsed.fields.length > 0
      ? pick(publicUser, parsed.fields as (keyof typeof publicUser)[])
      : publicUser;
  });
  return buildPaginatedResponse(items, page, pageSize, total);
}

export async function exportUsersExcel(url: string): Promise<{ buffer: Buffer; truncated: boolean }> {
  const parsed = parseQueryString(url, ADMIN_USERS_QUERY_CONFIG);
  const { rows } = await getServices().adminUsersLister.list({
    parsed,
    limit: EXPORT_MAX_ROWS + 1,
    offset: 0,
    skipCount: true,
  });
  const truncated = rows.length > EXPORT_MAX_ROWS;
  const slice = truncated ? rows.slice(0, EXPORT_MAX_ROWS) : rows;
  const buffer = await exportObjectsToExcelBuffer(slice.map(toPublicUser), EXPORT_COLUMNS);
  return { buffer, truncated };
}

export async function getUser(id: string): Promise<PublicUser> {
  const user = await getServices().authRepo.findPublicUserById(id);
  if (!user) {
    throw new NotFoundError('User not found');
  }
  return toPublicUser(user);
}

export async function createUser(actorRole: UserRow['role'], input: AdminModel.UsersPost['Body']): Promise<PublicUser> {
  const targetRole = input.role ?? 'user';
  if (targetRole === 'superadmin' && actorRole !== 'superadmin') {
    throw new ForbiddenError('Only superadmin can create superadmin accounts');
  }

  const { authRepo } = getServices();
  const email = normalizeEmail(input.email);
  const existing = await authRepo.findUserByEmail(email);
  if (existing) {
    throw new ConflictError('An account with this email already exists');
  }

  const created = await authRepo.createUserWithCredential(
    {
      id: generateUuidV7(),
      email,
      name: input.name.trim(),
      ...(input.image !== undefined ? { image: input.image } : {}),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      role: targetRole,
      ...(input.status !== undefined ? { status: input.status } : {}),
      emailVerifiedAt: input.emailVerified ? new Date() : null,
    },
    await hashPassword(input.password),
  );
  return toPublicUser(created);
}

export async function resetUserPassword(actorRole: UserRow['role'], id: string, newPassword: string): Promise<void> {
  const passwordHash = await hashPassword(newPassword);
  const now = new Date();
  // 权限校验与密码重置合并在单事务锁内，彻底消除 TOCTOU 竞争
  await getServices().authRepo.withTransaction(async (txRepo) => {
    const existing = await txRepo.lockUserById(id);
    if (!existing) {
      throw new NotFoundError('User not found');
    }
    if (existing.role === 'superadmin' && actorRole !== 'superadmin') {
      throw new ForbiddenError('Only superadmin can reset superadmin password');
    }
    await applyPasswordResetInTx(txRepo, id, passwordHash, now);
  });
}

export async function updateUser(
  actorRole: UserRow['role'],
  id: string,
  input: AdminModel.UserByIdPatch['Body'],
): Promise<PublicUser> {
  const nextEmail = input.email !== undefined ? normalizeEmail(input.email) : undefined;
  const now = new Date();

  const updated = await getServices().authRepo.withTransaction(async (txRepo) => {
    await txRepo.lockSuperadminGuard();
    const existing = await txRepo.lockUserById(id);
    if (!existing) {
      throw new NotFoundError('User not found');
    }

    if ((input.role === 'superadmin' || existing.role === 'superadmin') && actorRole !== 'superadmin') {
      throw new ForbiddenError('Only superadmin can modify superadmin accounts');
    }

    const emailChanged = nextEmail !== undefined && nextEmail !== existing.email;
    const disabling = input.status === 'disabled' && existing.status !== 'disabled';
    const roleChanged = input.role !== undefined && input.role !== existing.role;
    const removesActiveSuperadmin = (input.role !== undefined && input.role !== 'superadmin') || disabling;

    if (removesActiveSuperadmin) {
      await assertNotLastActiveSuperadmin(txRepo, existing, 'Cannot demote or disable the last active superadmin');
    }

    const shouldRevoke = emailChanged || disabling || roleChanged;

    const saved = await txRepo.updateUser(id, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.image !== undefined ? { image: input.image } : {}),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      ...(nextEmail !== undefined ? { email: nextEmail } : {}),
      ...(emailChanged ? { emailVerifiedAt: null } : {}),
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(shouldRevoke ? { bumpSessionVersion: true } : {}),
    });

    if (!saved) {
      throw new NotFoundError('User not found');
    }

    if (shouldRevoke) {
      await txRepo.invalidateUserVerifications(
        id,
        emailChanged ? ALL_VERIFICATION_PURPOSES : SENSITIVE_VERIFICATION_PURPOSES,
        now,
      );
      await txRepo.revokeAllUserSessions(id, now);
    }

    return saved;
  });

  return toPublicUser(updated);
}

export async function deleteUser(actorId: string, actorRole: UserRow['role'], id: string): Promise<void> {
  if (actorRole !== 'superadmin') {
    throw new ForbiddenError('Only superadmin can delete user accounts');
  }
  if (actorId === id) {
    throw new ForbiddenError('Administrators cannot delete their own account');
  }
  await getServices().authRepo.withTransaction(async (txRepo) => {
    await txRepo.lockSuperadminGuard();
    const existing = await txRepo.lockUserById(id);
    if (!existing) {
      throw new NotFoundError('User not found');
    }
    await assertNotLastActiveSuperadmin(txRepo, existing, 'Cannot delete the last active superadmin');
    const deleted = await txRepo.deleteUser(id);
    if (!deleted) {
      throw new NotFoundError('User not found');
    }
  });
}
