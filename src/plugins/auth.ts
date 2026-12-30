import { jwt } from '@elysia/jwt';
import { Elysia } from 'elysia';
import { env } from '@/config/env';
import { UUID_REGEX } from '@/constants';
import { USER_ROLES, type UserRole, type UserStatus } from '@/db/schema/users';
import { assertPermission, isAdminRole, type Permission } from '@/lib/authz';
import { sha256Hex } from '@/lib/crypto';
import { ForbiddenError, InvalidTokenError, UnauthorizedError } from '@/lib/errors';
import { extractBearerToken } from '@/lib/request';
import { getServices } from '@/services';

export interface AuthPrincipal {
  id: string;
  email: string;
  role: UserRole;
  sessionVersion: number;
  sessionId: string;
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
  findLiveAdminSession: (userId: string, sessionId: string, now: Date) => Promise<LiveAdminRecord | null>;
}

const WWW_AUTHENTICATE_BEARER = { 'www-authenticate': 'Bearer' };
const WWW_AUTHENTICATE_INVALID_TOKEN = { 'www-authenticate': 'Bearer error="invalid_token"' };

function isValidPayload(
  payload: unknown,
): payload is { sub: string; email: string; role: UserRole; sv: number; sid: string } {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const p = payload as Record<string, unknown>;
  return (
    typeof p.sub === 'string' &&
    UUID_REGEX.test(p.sub) &&
    typeof p.email === 'string' &&
    typeof p.role === 'string' &&
    (USER_ROLES as readonly string[]).includes(p.role) &&
    typeof p.sv === 'number' &&
    Number.isInteger(p.sv) &&
    p.sv >= 1 &&
    typeof p.sid === 'string' &&
    UUID_REGEX.test(p.sid)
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

type JwtVerifier = {
  verify(jwt?: string, options?: { issuer: string; audience: string; algorithms: string[] }): Promise<unknown>;
};

export function createAuthPlugin(options: AuthPluginOptions) {
  const secret = options.jwtSecret ?? env.JWT_ACCESS_SECRET;
  const issuer = options.jwtIssuer ?? env.JWT_ISSUER;
  const audience = options.jwtAudience ?? env.JWT_AUDIENCE;
  const exp = options.jwtAccessTtl ?? env.JWT_ACCESS_TTL;
  const verifyOptions = { issuer, audience, algorithms: ['HS256'] };

  const deriveAdmin = async (request: Request, accessJwt: JwtVerifier, permission?: Permission) => {
    const payload = await verifyAccessPayload(request, (token) => accessJwt.verify(token, verifyOptions));
    // 管理端每请求实时 JOIN session + user，确保登出、单会话吊销、禁用、降级或改邮箱后立即失效
    const user = await options.findLiveAdminSession(payload.sub, payload.sid, new Date());
    if (!user || user.status !== 'active' || user.sessionVersion !== payload.sv) {
      throw new InvalidTokenError('Session has been revoked', WWW_AUTHENTICATE_INVALID_TOKEN);
    }
    if (!isAdminRole(user.role)) {
      throw new ForbiddenError('Administrator privileges required');
    }
    if (permission) {
      assertPermission(user.role, permission);
    }
    return { adminUser: { ...user, sessionId: payload.sid } };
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
          const payload = await verifyAccessPayload(request, (token) => accessJwt.verify(token, verifyOptions));
          const authUser: AuthPrincipal = {
            id: payload.sub,
            email: payload.email,
            role: payload.role,
            sessionVersion: payload.sv,
            sessionId: payload.sid,
          };
          return { authUser };
        },
      },
      requireAdmin: {
        detail: { security: [{ bearerAuth: [] }] },
        derive: ({ request, accessJwt }) => deriveAdmin(request, accessJwt),
      },
      requirePermission: (permission: Permission) => ({
        detail: { security: [{ bearerAuth: [] }] },
        derive: ({ request, accessJwt }) => deriveAdmin(request, accessJwt, permission),
      }),
    });
}

export const authPlugin = createAuthPlugin({
  findLiveAdminSession: (userId, sessionId, now) => getServices().authRepo.findLiveAdminSession(userId, sessionId, now),
});
