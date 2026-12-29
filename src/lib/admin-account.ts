import { z } from 'zod';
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

const AdminEmailSchema = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address'));
const AdminNameSchema = z.string().trim().min(1, 'Display name is required');
const AdminPasswordSchema = z.string().min(8, 'Password must be at least 8 characters');
const AdminRoleSchema = z
  .string()
  .optional()
  .transform((value) => value?.trim() || 'admin')
  .refine(isAdminRole, { error: 'Expected "admin" or "superadmin"' });

const AdminAccountSchema = z.strictObject({
  email: AdminEmailSchema,
  name: AdminNameSchema,
  password: AdminPasswordSchema,
  role: AdminRoleSchema,
});

function formatSchemaError(result: { error: z.ZodError }): string {
  return result.error.issues[0]?.message ?? 'Invalid admin account input';
}

export function validateAdminEmail(value: string | undefined): string | undefined {
  const result = AdminEmailSchema.safeParse(value ?? '');
  return result.success ? undefined : formatSchemaError(result);
}

export function validateAdminName(value: string | undefined): string | undefined {
  const result = AdminNameSchema.safeParse(value ?? '');
  return result.success ? undefined : formatSchemaError(result);
}

export function validateAdminPassword(value: string | undefined): string | undefined {
  const result = AdminPasswordSchema.safeParse(value ?? '');
  return result.success ? undefined : formatSchemaError(result);
}

export function parseAdminRole(raw: string | undefined): AdminRole {
  const normalized = raw?.trim() || 'admin';
  if (!isAdminRole(normalized)) {
    throw new Error(`Invalid --role "${normalized}". Expected "admin" or "superadmin".`);
  }
  return normalized;
}

export function validateAdminInput(raw: AdminAccountRawInput): AdminAccountInput {
  const parsed = AdminAccountSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(formatSchemaError(parsed));
  }
  return parsed.data;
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
