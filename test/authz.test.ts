import { describe, expect, it } from 'bun:test';
import { PERMISSIONS, assertPermission, getPermissionsForRole, hasPermission, isAdminRole } from '@/lib/authz';
import { ForbiddenError } from '@/lib/errors';

describe('authz static RBAC matrix', () => {
  it('enforces role permissions and wildcard access', () => {
    expect(isAdminRole('user')).toBe(false);
    expect(isAdminRole('admin')).toBe(true);
    expect(isAdminRole('superadmin')).toBe(true);

    expect(hasPermission('user', PERMISSIONS.PROFILE_READ)).toBe(true);
    expect(hasPermission('user', PERMISSIONS.PROFILE_UPDATE)).toBe(true);
    expect(hasPermission('user', PERMISSIONS.USERS_LIST)).toBe(false);

    // admin 包含 user 权限及用户管理（不含删除）
    expect(hasPermission('admin', PERMISSIONS.PROFILE_READ)).toBe(true);
    expect(hasPermission('admin', PERMISSIONS.USERS_LIST)).toBe(true);
    expect(hasPermission('admin', PERMISSIONS.USERS_CREATE)).toBe(true);
    expect(hasPermission('admin', PERMISSIONS.USERS_EXPORT)).toBe(true);
    expect(hasPermission('admin', PERMISSIONS.USERS_DELETE)).toBe(false);

    // superadmin 拥有全部权限
    expect(hasPermission('superadmin', PERMISSIONS.USERS_DELETE)).toBe(true);
    expect(hasPermission('superadmin', PERMISSIONS.ADMINS_MANAGE)).toBe(true);
  });

  it('rejects missing permissions with ForbiddenError', () => {
    expect(() => assertPermission('admin', PERMISSIONS.USERS_DELETE)).toThrow(ForbiddenError);
    expect(() => assertPermission('superadmin', PERMISSIONS.USERS_DELETE)).not.toThrow();
    const userPerms = getPermissionsForRole('user');
    expect(userPerms).toContain(PERMISSIONS.PROFILE_READ);
    expect(userPerms).not.toContain(PERMISSIONS.USERS_LIST);
  });
});
