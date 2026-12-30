import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { type AdminRole, isAdminRole } from '@/lib/authz';
import { generateUuidV7 } from '@/lib/crypto';
import { ConflictError } from '@/lib/errors';
import { hashPassword } from '@/lib/password';
import { getServices } from '@/services';

export interface AdminAccountRawInput {
  email: string;
  name: string;
  password: string;
  role?: string;
}

export interface AdminAccountInput {
  email: string;
  name: string;
  password: string;
  role: AdminRole;
}

const AdminEmailSchema = Type.String({ format: 'email', maxLength: 255 });
const AdminNameSchema = Type.String({ minLength: 1, maxLength: 100 });
const AdminPasswordSchema = Type.String({ minLength: 8, maxLength: 128, pattern: '\\S' });

export function validateAdminEmail(value: string | undefined): string | undefined {
  const normalized = (value ?? '').trim().toLowerCase();
  return Value.Check(AdminEmailSchema, normalized) ? undefined : 'Enter a valid email address';
}

export function validateAdminName(value: string | undefined): string | undefined {
  const normalized = (value ?? '').trim();
  if (normalized.length > 100) {
    return 'Display name must be at most 100 characters';
  }
  return Value.Check(AdminNameSchema, normalized) ? undefined : 'Display name is required';
}

export function validateAdminPassword(value: string | undefined): string | undefined {
  const raw = value ?? '';
  if (raw.length < 8) {
    return 'Password must be at least 8 characters';
  }
  if (raw.length > 128) {
    return 'Password must be at most 128 characters';
  }
  return Value.Check(AdminPasswordSchema, raw) ? undefined : 'Password cannot be only whitespace';
}

export function parseAdminRole(raw: string | undefined): AdminRole {
  const normalized = raw?.trim() || 'admin';
  if (!isAdminRole(normalized)) {
    throw new Error(`Invalid --role "${normalized}". Expected "admin" or "superadmin".`);
  }
  return normalized;
}

export function validateAdminInput(raw: AdminAccountRawInput): AdminAccountInput {
  const email = raw.email.trim().toLowerCase();
  const name = raw.name.trim();
  const error = validateAdminEmail(email) ?? validateAdminName(name) ?? validateAdminPassword(raw.password);
  if (error) {
    throw new Error(error);
  }
  return { email, name, password: raw.password, role: parseAdminRole(raw.role) };
}

/** 原子插入管理员账户，依靠唯一约束处理并发冲突（不关闭全局数据库连接池） */
export async function createAdminAccount(
  raw: AdminAccountRawInput,
  repo?: Pick<ReturnType<typeof getServices>['authRepo'], 'createUser'>,
): Promise<{ created: boolean; input: AdminAccountInput }> {
  const input = validateAdminInput(raw);
  const authRepo = repo ?? getServices().authRepo;
  const now = new Date();
  try {
    await authRepo.createUser({
      id: generateUuidV7(),
      email: input.email,
      passwordHash: await hashPassword(input.password),
      name: input.name,
      bio: null,
      role: input.role,
      status: 'active',
      emailVerifiedAt: now,
      sessionVersion: 1,
      createdAt: now,
      updatedAt: now,
    });
    return { created: true, input };
  } catch (error) {
    if (error instanceof ConflictError) {
      return { created: false, input };
    }
    throw error;
  }
}
