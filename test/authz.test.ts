import { describe, expect, it } from 'bun:test';
import { PERMISSIONS, assertPermission, getPermissionsForRole, hasPermission, isAdminRole } from '@/lib/authz';
import { ForbiddenError } from '@/lib/errors';

describe('authz Casbin RBAC matrix', () => {
  it('enforces role inheritance and wildcard permissions via Casbin', async () => {
    expect(isAdminRole('user')).toBe(false);
    expect(isAdminRole('admin')).toBe(true);
    expect(isAdminRole('superadmin')).toBe(true);

    expect(await hasPermission('user', PERMISSIONS.PROFILE_READ)).toBe(true);
    expect(await hasPermission('user', PERMISSIONS.MEDIA_UPLOAD)).toBe(true);
    expect(await hasPermission('user', PERMISSIONS.USERS_LIST)).toBe(false);

    // admin 继承 user
    expect(await hasPermission('admin', PERMISSIONS.PROFILE_READ)).toBe(true);
    expect(await hasPermission('admin', PERMISSIONS.USERS_LIST)).toBe(true);
    expect(await hasPermission('admin', PERMISSIONS.USERS_CREATE)).toBe(true);
    expect(await hasPermission('admin', PERMISSIONS.USERS_EXPORT)).toBe(true);
    expect(await hasPermission('admin', PERMISSIONS.USERS_DELETE)).toBe(false);

    // superadmin 通配符 * *
    expect(await hasPermission('superadmin', PERMISSIONS.USERS_DELETE)).toBe(true);
    expect(await hasPermission('superadmin', PERMISSIONS.ADMINS_MANAGE)).toBe(true);
  });

  it('rejects missing permissions with ForbiddenError', async () => {
    await expect(assertPermission('admin', PERMISSIONS.USERS_DELETE)).rejects.toThrow(ForbiddenError);
    await expect(assertPermission('superadmin', PERMISSIONS.USERS_DELETE)).resolves.toBeUndefined();
    const userPerms = await getPermissionsForRole('user');
    expect(userPerms).toContain(PERMISSIONS.PROFILE_READ);
    expect(userPerms).not.toContain(PERMISSIONS.USERS_LIST);
  });
});
