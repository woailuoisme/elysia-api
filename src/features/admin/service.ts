import type { UserRow } from '@/db/schema/users';
import { generateUuidV7 } from '@/lib/crypto';
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { type ExcelColumn, exportObjectsToExcelBuffer, neutralizeFormulaInjection } from '@/lib/excel';
import { type PaginatedResponse, buildPaginatedResponse, normalizePagination } from '@/lib/pagination';
import { hashPassword } from '@/lib/password';
import { parseQueryString, pickSparseFields } from '@/lib/query-builder';
import { getServices } from '@/services';
import * as AdminModel from './model';
import { ADMIN_USERS_QUERY_CONFIG } from './repository';

const EXPORT_MAX_ROWS = 1000;

const EXPORT_COLUMNS: ExcelColumn<AdminModel.PublicUser>[] = [
  { header: 'ID', type: String, value: (row) => neutralizeFormulaInjection(row.id), width: 38 },
  { header: 'Email', type: String, value: (row) => neutralizeFormulaInjection(row.email), width: 28 },
  { header: 'Name', type: String, value: (row) => neutralizeFormulaInjection(row.name), width: 20 },
  { header: 'Role', type: String, value: (row) => neutralizeFormulaInjection(row.role), width: 12 },
  { header: 'Status', type: String, value: (row) => neutralizeFormulaInjection(row.status), width: 12 },
  { header: 'Created At', type: String, value: (row) => neutralizeFormulaInjection(row.createdAt), width: 26 },
];

export async function listUsers(
  url: string,
  paginationInput?: { page?: number; pageSize?: number },
): Promise<PaginatedResponse<Partial<AdminModel.PublicUser> | AdminModel.PublicUser>> {
  const parsed = parseQueryString(url, ADMIN_USERS_QUERY_CONFIG);
  const { page, pageSize, limit, offset } = normalizePagination(paginationInput);
  const { rows, total } = await getServices().adminUsersLister.list({ parsed, limit, offset });

  const items = rows.map((row) => pickSparseFields(AdminModel.toPublicUser(row), parsed.fields));
  return buildPaginatedResponse(items, page, pageSize, total);
}

export async function exportUsersExcel(url: string): Promise<{ buffer: Buffer; truncated: boolean }> {
  const parsed = parseQueryString(url, ADMIN_USERS_QUERY_CONFIG);
  const { rows } = await getServices().adminUsersLister.list({ parsed, limit: EXPORT_MAX_ROWS + 1, offset: 0 });
  const truncated = rows.length > EXPORT_MAX_ROWS;
  const slice = truncated ? rows.slice(0, EXPORT_MAX_ROWS) : rows;
  const buffer = await exportObjectsToExcelBuffer(slice.map(AdminModel.toPublicUser), EXPORT_COLUMNS);
  return { buffer, truncated };
}

export async function getUser(id: string): Promise<AdminModel.PublicUser> {
  const user = await getServices().authRepo.findUserById(id);
  if (!user) {
    throw new NotFoundError('User not found');
  }
  return AdminModel.toPublicUser(user);
}

export async function createUser(
  actorRole: UserRow['role'],
  input: AdminModel.UsersPost['Body'],
): Promise<AdminModel.PublicUser> {
  const targetRole = input.role ?? 'user';
  if (targetRole === 'superadmin' && actorRole !== 'superadmin') {
    throw new ForbiddenError('Only superadmin can create superadmin accounts');
  }

  const { authRepo } = getServices();
  const email = input.email.trim().toLowerCase();
  const existing = await authRepo.findUserByEmail(email);
  if (existing) {
    throw new ConflictError('An account with this email already exists');
  }

  const now = new Date();
  const created = await authRepo.createUser({
    id: generateUuidV7(),
    email,
    passwordHash: await hashPassword(input.password),
    name: input.name.trim(),
    bio: input.bio ?? null,
    role: targetRole,
    status: input.status ?? 'active',
    emailVerifiedAt: input.emailVerified ? now : null,
    sessionVersion: 1,
    createdAt: now,
    updatedAt: now,
  });
  return AdminModel.toPublicUser(created);
}

export async function resetUserPassword(actorRole: UserRow['role'], id: string, newPassword: string): Promise<void> {
  const { authRepo } = getServices();
  const existing = await authRepo.findUserById(id);
  if (!existing) {
    throw new NotFoundError('User not found');
  }
  if (existing.role === 'superadmin' && actorRole !== 'superadmin') {
    throw new ForbiddenError('Only superadmin can reset superadmin password');
  }
  const passwordHash = await hashPassword(newPassword);
  await authRepo.withTransaction(async (txRepo) => {
    await txRepo.updateUser(id, {
      passwordHash,
      bumpSessionVersion: true,
    });
    await txRepo.revokeAllUserSessions(id, new Date());
  });
}

export async function updateUser(
  actorRole: UserRow['role'],
  id: string,
  input: AdminModel.UserByIdPatch['Body'],
): Promise<AdminModel.PublicUser> {
  const { authRepo } = getServices();
  const existing = await authRepo.findUserById(id);
  if (!existing) {
    throw new NotFoundError('User not found');
  }

  if ((input.role === 'superadmin' || existing.role === 'superadmin') && actorRole !== 'superadmin') {
    throw new ForbiddenError('Only superadmin can modify superadmin accounts');
  }

  const nextEmail = input.email !== undefined ? input.email.trim().toLowerCase() : undefined;
  if (nextEmail && nextEmail !== existing.email) {
    const conflict = await authRepo.findUserByEmail(nextEmail);
    if (conflict && conflict.id !== existing.id) {
      throw new ConflictError('An account with this email already exists');
    }
  }

  // 修改邮箱、禁用或降级角色时，递增 sessionVersion 并立即吊销所有 refresh session
  const shouldRevoke =
    (nextEmail !== undefined && nextEmail !== existing.email) ||
    (input.status !== undefined && input.status === 'disabled' && existing.status !== 'disabled') ||
    (input.role !== undefined && input.role !== existing.role);

  const updated = await authRepo.withTransaction(async (txRepo) => {
    const saved = await txRepo.updateUser(id, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
      ...(nextEmail !== undefined ? { email: nextEmail } : {}),
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(shouldRevoke ? { bumpSessionVersion: true } : {}),
    });

    if (!saved) {
      throw new NotFoundError('User not found');
    }

    if (shouldRevoke) {
      await txRepo.revokeAllUserSessions(id, new Date());
    }

    return saved;
  });

  return AdminModel.toPublicUser(updated);
}

export async function deleteUser(actorId: string, id: string): Promise<void> {
  if (actorId === id) {
    throw new ForbiddenError('Administrators cannot delete their own account');
  }
  const deleted = await getServices().authRepo.deleteUser(id);
  if (!deleted) {
    throw new NotFoundError('User not found');
  }
}
