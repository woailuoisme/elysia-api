import type { UserRole } from '@/db/schema/users';
import { ForbiddenError } from '@/lib/errors';

export const PERMISSIONS = {
  PROFILE_READ: 'profile:read',
  PROFILE_UPDATE: 'profile:update',
  USERS_LIST: 'users:list',
  USERS_READ: 'users:read',
  USERS_CREATE: 'users:create',
  USERS_UPDATE: 'users:update',
  USERS_DELETE: 'users:delete',
  USERS_EXPORT: 'users:export',
  ADMINS_MANAGE: 'admins:manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export type AdminRole = Extract<UserRole, 'admin' | 'superadmin'>;

const USER_PERMISSIONS: readonly Permission[] = [PERMISSIONS.PROFILE_READ, PERMISSIONS.PROFILE_UPDATE];
const ADMIN_PERMISSIONS: readonly Permission[] = [
  ...USER_PERMISSIONS,
  PERMISSIONS.USERS_LIST,
  PERMISSIONS.USERS_READ,
  PERMISSIONS.USERS_CREATE,
  PERMISSIONS.USERS_UPDATE,
  PERMISSIONS.USERS_EXPORT,
];

const ROLE_PERMISSIONS: Readonly<Record<UserRole, ReadonlySet<Permission>>> = {
  user: new Set(USER_PERMISSIONS),
  admin: new Set(ADMIN_PERMISSIONS),
  superadmin: new Set(Object.values(PERMISSIONS)),
};

export function isAdminRole(role: string): role is AdminRole {
  return role === 'admin' || role === 'superadmin';
}

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function assertPermission(role: UserRole, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new ForbiddenError(`Missing required permission: ${permission}`);
  }
}

export function getPermissionsForRole(role: UserRole): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}
