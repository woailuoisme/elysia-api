import { EMAIL_REGEX } from '@/constants';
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

export function validateAdminEmail(value: string | undefined): string | undefined {
  const normalized = (value ?? '').trim().toLowerCase();
  return normalized.length <= 255 && EMAIL_REGEX.test(normalized) ? undefined : 'Enter a valid email address';
}

export function validateAdminName(value: string | undefined): string | undefined {
  const normalized = (value ?? '').trim();
  if (normalized.length === 0) {
    return 'Display name is required';
  }
  return normalized.length <= 100 ? undefined : 'Display name must be at most 100 characters';
}

export function validateAdminPassword(value: string | undefined): string | undefined {
  const raw = value ?? '';
  if (raw.length < 8) {
    return 'Password must be at least 8 characters';
  }
  if (raw.length > 128) {
    return 'Password must be at most 128 characters';
  }
  return /\S/.test(raw) ? undefined : 'Password cannot be only whitespace';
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
  repo?: Pick<ReturnType<typeof getServices>['authRepo'], 'createUserWithCredential'>,
): Promise<{ created: boolean; input: AdminAccountInput }> {
  const input = validateAdminInput(raw);
  const authRepo = repo ?? getServices().authRepo;
  try {
    await authRepo.createUserWithCredential(
      {
        id: generateUuidV7(),
        email: input.email,
        name: input.name,
        role: input.role,
        emailVerifiedAt: new Date(),
      },
      await hashPassword(input.password),
    );
    return { created: true, input };
  } catch (error) {
    if (error instanceof ConflictError) {
      return { created: false, input };
    }
    throw error;
  }
}
