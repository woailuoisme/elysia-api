import { jwt } from '@elysia/jwt';
import { Elysia } from 'elysia';
import { env } from '@/config/env';
import { USER_ROLES, type UserRole, type UserStatus } from '@/db/schema/users';
import { type Permission, assertPermission, isAdminRole } from '@/lib/authz';
import { sha256Hex } from '@/lib/crypto';
import { ForbiddenError, InvalidTokenError, UnauthorizedError } from '@/lib/errors';
import { extractBearerToken } from '@/lib/request';
import { getServices } from '@/services';

export interface AuthPrincipal {
  id: string;
  email: string;
  role: UserRole;
  sessionVersion: number;
}

export interface LiveAdminRecord {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  status: UserStatus;
  sessionVersion: number;
}

export interface AuthPluginOptions {
  jwtSecret?: string;
  jwtIssuer?: string;
  jwtAudience?: string;
  jwtAccessTtl?: string;
  findUserById: (id: string) => Promise<LiveAdminRecord | null>;
}

const WWW_AUTHENTICATE_BEARER = { 'www-authenticate': 'Bearer' };
const WWW_AUTHENTICATE_INVALID_TOKEN = { 'www-authenticate': 'Bearer error="invalid_token"' };

function isValidPayload(payload: unknown): payload is { sub: string; email: string; role: UserRole; sv: number } {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const p = payload as Record<string, unknown>;
  return (
    typeof p.sub === 'string' &&
    typeof p.email === 'string' &&
    typeof p.role === 'string' &&
    (USER_ROLES as readonly string[]).includes(p.role) &&
    typeof p.sv === 'number' &&
    Number.isInteger(p.sv) &&
    p.sv >= 1
  );
}

async function verifyAccessPayload(request: Request, verify: (jwt?: string) => Promise<unknown>) {
  const token = extractBearerToken(request.headers.get('authorization'));
  if (!token) {
    throw new UnauthorizedError('Authentication required', undefined, WWW_AUTHENTICATE_BEARER);
  }
  const payload = await verify(token);
  if (!payload || !isValidPayload(payload)) {
    throw new InvalidTokenError('Invalid or expired access token', WWW_AUTHENTICATE_INVALID_TOKEN);
  }
  return payload;
}

export function createAuthPlugin(options: AuthPluginOptions) {
  const secret = options.jwtSecret ?? env.JWT_ACCESS_SECRET;
  const issuer = options.jwtIssuer ?? env.JWT_ISSUER;
  const audience = options.jwtAudience ?? env.JWT_AUDIENCE;
  const exp = options.jwtAccessTtl ?? env.JWT_ACCESS_TTL;

  const verifyAdminFromRequest = async (
    request: Request,
    verify: (jwt?: string) => Promise<unknown>,
  ): Promise<LiveAdminRecord> => {
    const payload = await verifyAccessPayload(request, verify);
    // 管理端每请求实时查库，确保禁用/降级/修改邮箱后会话立即失效
    const user = await options.findUserById(payload.sub);
    if (!user || user.status !== 'active' || user.sessionVersion !== payload.sv) {
      throw new InvalidTokenError('Session has been revoked', WWW_AUTHENTICATE_INVALID_TOKEN);
    }
    if (!isAdminRole(user.role)) {
      throw new ForbiddenError('Administrator privileges required');
    }
    return user;
  };

  return new Elysia({ name: 'auth-plugin', seed: `${sha256Hex(secret).slice(0, 12)}:${issuer}:${audience}:${exp}` })
    .use(
      jwt({
        name: 'accessJwt',
        secret,
        iss: issuer,
        aud: audience,
        exp,
      }),
    )
    .macro({
      requireAuth: {
        detail: { security: [{ bearerAuth: [] }] },
        async derive({ request, accessJwt }) {
          const payload = await verifyAccessPayload(request, (jwtToken) => accessJwt.verify(jwtToken));
          const authUser: AuthPrincipal = {
            id: payload.sub,
            email: payload.email,
            role: payload.role,
            sessionVersion: payload.sv,
          };
          return { authUser };
        },
      },
      requireAdmin: {
        detail: { security: [{ bearerAuth: [] }] },
        async derive({ request, accessJwt }) {
          const adminUser = await verifyAdminFromRequest(request, (jwtToken) => accessJwt.verify(jwtToken));
          return { adminUser };
        },
      },
      requirePermission: (permission: Permission) => ({
        detail: { security: [{ bearerAuth: [] }] },
        async derive({ request, accessJwt }) {
          const adminUser = await verifyAdminFromRequest(request, (jwtToken) => accessJwt.verify(jwtToken));
          await assertPermission(adminUser.role, permission);
          return { adminUser };
        },
      }),
    });
}

export const authPlugin = createAuthPlugin({
  findUserById: (id) => getServices().authRepo.findUserById(id),
});
