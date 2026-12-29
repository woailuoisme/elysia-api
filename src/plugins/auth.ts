import { jwt } from '@elysia/jwt';
import { Elysia } from 'elysia';
import { env } from '@/config/env';
import { USER_ROLES, type UserRole, type UserStatus } from '@/db/schema/users';
import { type Permission, assertPermission, isAdminRole } from '@/lib/authz';
import { ForbiddenError, InvalidTokenError, UnauthorizedError } from '@/lib/errors';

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

/**
 * 严格按 API.md 仅从 Authorization: Bearer <token> 请求头提取令牌，
 * 不接受 URL query (?access_token=) 传递凭证（避免凭证泄露到访问日志）。
 */
function extractBearerToken(headerValue: string | null): string | undefined {
  if (!headerValue) {
    return undefined;
  }
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  return match?.[1]?.trim() || undefined;
}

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

export function createAuthPlugin(options: AuthPluginOptions) {
  const secret = options.jwtSecret ?? env.JWT_ACCESS_SECRET;
  const issuer = options.jwtIssuer ?? env.JWT_ISSUER;
  const audience = options.jwtAudience ?? env.JWT_AUDIENCE;
  const exp = options.jwtAccessTtl ?? env.JWT_ACCESS_TTL;

  const verifyAdminFromRequest = async (
    token: string | undefined,
    verify: (jwt?: string) => Promise<unknown>,
  ): Promise<LiveAdminRecord> => {
    if (!token) {
      throw new UnauthorizedError('Authentication required');
    }
    const payload = await verify(token);
    if (!payload || !isValidPayload(payload)) {
      throw new InvalidTokenError('Invalid or expired access token');
    }
    // 管理端每请求实时查库，确保禁用/降级/修改邮箱后会话立即失效
    const user = await options.findUserById(payload.sub);
    if (!user || user.status !== 'active' || user.sessionVersion !== payload.sv) {
      throw new InvalidTokenError('Session has been revoked');
    }
    if (!isAdminRole(user.role)) {
      throw new ForbiddenError('Administrator privileges required');
    }
    return user;
  };

  return new Elysia({ name: 'auth-plugin', seed: `${issuer}:${audience}:${exp}` })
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
        async derive({ request, accessJwt }) {
          const token = extractBearerToken(request.headers.get('authorization'));
          if (!token) {
            throw new UnauthorizedError('Authentication required');
          }
          const payload = await accessJwt.verify(token);
          if (!payload || !isValidPayload(payload)) {
            throw new InvalidTokenError('Invalid or expired access token');
          }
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
        async derive({ request, accessJwt }) {
          const token = extractBearerToken(request.headers.get('authorization'));
          const adminUser = await verifyAdminFromRequest(token, (jwtToken) => accessJwt.verify(jwtToken));
          return { adminUser };
        },
      },
      requirePermission: (permission: Permission) => ({
        async derive({ request, accessJwt }) {
          const token = extractBearerToken(request.headers.get('authorization'));
          const adminUser = await verifyAdminFromRequest(token, (jwtToken) => accessJwt.verify(jwtToken));
          await assertPermission(adminUser.role, permission);
          return { adminUser };
        },
      }),
    });
}
