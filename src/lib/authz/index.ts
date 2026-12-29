import { type Enforcer, StringAdapter, newEnforcer, newModelFromString } from 'casbin';
import type { UserRole } from '@/db/schema/users';
import { ForbiddenError } from '@/lib/errors';

export const PERMISSIONS = {
  PROFILE_READ: 'profile:read',
  PROFILE_UPDATE: 'profile:update',
  MEDIA_UPLOAD: 'media:upload',
  MEDIA_READ_OWN: 'media:read:own',
  MEDIA_DELETE_OWN: 'media:delete:own',
  MEDIA_READ_ANY: 'media:read:any',
  MEDIA_DELETE_ANY: 'media:delete:any',
  USERS_LIST: 'users:list',
  USERS_READ: 'users:read',
  USERS_CREATE: 'users:create',
  USERS_UPDATE: 'users:update',
  USERS_DELETE: 'users:delete',
  USERS_EXPORT: 'users:export',
  ADMINS_MANAGE: 'admins:manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

// 内联 RBAC 模型（零磁盘 .conf 文件依赖，适配 distroless 单二进制）
// 支持角色继承（g: superadmin -> admin -> user）与资源动作通配符（*）
const CASBIN_MODEL_CONF = `
[request_definition]
r = sub, obj, act

[policy_definition]
p = sub, obj, act

[role_definition]
g = _, _

[policy_effect]
e = some(where (p.eft == allow))

[matchers]
m = g(r.sub, p.sub) && (p.obj == "*" || r.obj == p.obj || keyMatch(r.obj, p.obj)) && (p.act == "*" || r.act == p.act)
`.trim();

const CASBIN_POLICY_CSV = `
p, user, profile, read
p, user, profile, update
p, user, media, upload
p, user, media:own, read
p, user, media:own, delete

p, admin, media:any, read
p, admin, media:any, delete
p, admin, users, list
p, admin, users, read
p, admin, users, create
p, admin, users, update
p, admin, users, export

p, superadmin, *, *

g, admin, user
g, superadmin, admin
`.trim();

function splitPermission(permission: Permission): [string, string] {
  const idx = permission.indexOf(':');
  if (idx === -1) {
    return [permission, '*'];
  }
  const lastIdx = permission.lastIndexOf(':');
  if (lastIdx > idx) {
    // e.g. "media:read:own" -> obj="media:own", act="read"
    const resource = permission.slice(0, idx);
    const action = permission.slice(idx + 1, lastIdx);
    const scope = permission.slice(lastIdx + 1);
    return [`${resource}:${scope}`, action];
  }
  return [permission.slice(0, idx), permission.slice(idx + 1)];
}

let enforcerPromise: Promise<Enforcer> | undefined;

export async function getAuthzEnforcer(): Promise<Enforcer> {
  enforcerPromise ??= (async () => {
    const model = newModelFromString(CASBIN_MODEL_CONF);
    const adapter = new StringAdapter(CASBIN_POLICY_CSV);
    return newEnforcer(model, adapter);
  })();
  return enforcerPromise;
}

export type AdminRole = Extract<UserRole, 'admin' | 'superadmin'>;

export function isAdminRole(role: string): role is AdminRole {
  return role === 'admin' || role === 'superadmin';
}

export async function hasPermission(role: UserRole, permission: Permission): Promise<boolean> {
  const enforcer = await getAuthzEnforcer();
  const [obj, act] = splitPermission(permission);
  return enforcer.enforce(role, obj, act);
}

export async function assertPermission(role: UserRole, permission: Permission): Promise<void> {
  const allowed = await hasPermission(role, permission);
  if (!allowed) {
    throw new ForbiddenError(`Missing required permission: ${permission}`);
  }
}

export async function getPermissionsForRole(role: UserRole): Promise<Permission[]> {
  const allPermissions = Object.values(PERMISSIONS);
  const results = await Promise.all(
    allPermissions.map(async (perm) => ((await hasPermission(role, perm)) ? perm : null)),
  );
  return results.filter((item): item is Permission => item !== null);
}
