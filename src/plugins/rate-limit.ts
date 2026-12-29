import { Elysia } from 'elysia';
import { env } from '@/config/env';
import { API_PREFIX, ERROR_CODES, REQUEST_ID_HEADER } from '@/constants';
import { toErrorBody } from '@/lib/errors';
import { getAppLogger } from '@/lib/logger';
import {
  type RateLimitStore,
  RedisRateLimitStore,
  buildRateLimitHeaders,
  isAuthRateLimitPath,
  isRateLimitExempt,
} from '@/lib/rate-limit';
import { getClientIp } from '@/lib/request';
import { getRequestId } from '@/plugins/request-id';

const log = getAppLogger('rate-limit');

export interface RateLimitPluginOptions {
  enabled?: boolean;
  windowMs?: number;
  max?: number;
  authMax?: number;
  trustProxy?: boolean;
  store?: RateLimitStore;
  resolveSubject?: (request: Request, server: unknown) => string;
}

function defaultResolveSubject(
  request: Request,
  server: { requestIP?: (req: Request) => { address?: string } | null } | null | undefined,
  trustProxy: boolean,
): string {
  return `ip:${getClientIp(request, server, trustProxy) ?? 'unknown'}`;
}

export function createRateLimitPlugin(options: RateLimitPluginOptions = {}) {
  const enabled = options.enabled ?? env.RATE_LIMIT_ENABLED;
  const windowMs = options.windowMs ?? env.RATE_LIMIT_WINDOW_MS;
  const max = options.max ?? env.RATE_LIMIT_MAX;
  const authMax = options.authMax ?? env.RATE_LIMIT_AUTH_MAX;
  const trustProxy = options.trustProxy ?? env.TRUST_PROXY;
  const store = options.store ?? new RedisRateLimitStore();

  if (!enabled) {
    return new Elysia({ name: 'rate-limit', seed: 'disabled' });
  }

  return new Elysia({
    name: 'rate-limit',
    seed: `${windowMs}:${max}:${authMax}:${trustProxy ? '1' : '0'}`,
  }).onRequest(async ({ request, set, server, status }) => {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith(`${API_PREFIX}/`) && pathname !== API_PREFIX) {
      return undefined;
    }
    if (isRateLimitExempt(pathname)) {
      return undefined;
    }

    const isAuthPath = isAuthRateLimitPath(pathname);
    const limit = isAuthPath ? authMax : max;
    const bucket = isAuthPath ? 'auth' : 'api';
    const subject = options.resolveSubject
      ? options.resolveSubject(request, server)
      : defaultResolveSubject(request, server, trustProxy);
    const key = `rl:${bucket}:${subject}`;

    try {
      const result = await store.consume(key, limit, windowMs);
      const headers = buildRateLimitHeaders(result);
      Object.assign(set.headers, headers);

      if (!result.allowed) {
        set.headers['retry-after'] = String(result.retryAfterSeconds);
        set.headers[REQUEST_ID_HEADER] = getRequestId(request);
        return status(429, toErrorBody(ERROR_CODES.RATE_LIMITED, 'Too many requests'));
      }
      return undefined;
    } catch (error) {
      log.error('Rate limiter store unavailable', { err: error, requestId: getRequestId(request), path: pathname });
      set.headers[REQUEST_ID_HEADER] = getRequestId(request);
      return status(503, toErrorBody(ERROR_CODES.SERVICE_UNAVAILABLE, 'Rate limit service unavailable'));
    }
  });
}
