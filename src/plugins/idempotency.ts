import { Elysia, ElysiaStatus } from 'elysia';
import { env } from '@/config/env';
import { ERROR_CODES, IDEMPOTENCY_DEFAULTS, REQUEST_ID_HEADER } from '@/constants';
import { sha256Hex } from '@/lib/crypto';
import { toErrorBody } from '@/lib/errors';
import {
  type IdempotencyStore,
  RedisIdempotencyStore,
  buildIdempotencyKeys,
  filterReplayableHeaders,
  isIdempotencyExcluded,
  isValidIdempotencyKey,
} from '@/lib/idempotency';
import { logger } from '@/lib/logger';
import { getRequestId } from '@/plugins/request-id';

export interface IdempotencyPluginOptions {
  ttlSeconds?: number;
  lockTtlMs?: number;
  store?: IdempotencyStore;
  resolveScope?: (request: Request) => string;
}

interface PendingIdempotencyEntry {
  cacheKey: string;
  lockKey: string;
  ttlSeconds: number;
}

const pendingEntries = new WeakMap<Request, PendingIdempotencyEntry>();

function defaultResolveScope(request: Request): string {
  const auth = request.headers.get('authorization');
  if (auth && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) {
      return `bearer:${sha256Hex(token).slice(0, 32)}`;
    }
  }
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  const ua = request.headers.get('user-agent')?.slice(0, 64) || 'unknown';
  return `anon:${sha256Hex(`${ip}|${ua}`).slice(0, 24)}`;
}

export function createIdempotencyPlugin(options: IdempotencyPluginOptions = {}) {
  const ttlSeconds = options.ttlSeconds ?? env.IDEMPOTENCY_TTL_SECONDS;
  const lockTtlMs = options.lockTtlMs ?? IDEMPOTENCY_DEFAULTS.lockTtlMs;
  const store = options.store ?? new RedisIdempotencyStore();
  const resolveScope = options.resolveScope ?? defaultResolveScope;

  return new Elysia({
    name: 'idempotency',
    seed: `${ttlSeconds}:${lockTtlMs}`,
  })
    .onRequest(async ({ request, set, status }) => {
      const key = request.headers.get(IDEMPOTENCY_DEFAULTS.headerName)?.trim();
      if (!key) {
        return undefined;
      }

      const { pathname } = new URL(request.url);
      if (isIdempotencyExcluded(request.method, pathname, request.headers.get('content-type'))) {
        return undefined;
      }

      if (!isValidIdempotencyKey(key)) {
        set.headers[REQUEST_ID_HEADER] = getRequestId(request);
        return status(400, toErrorBody(ERROR_CODES.BAD_REQUEST, 'Idempotency-Key must be a 36-character UUID'));
      }

      const scope = resolveScope(request);
      const { cacheKey, lockKey } = buildIdempotencyKeys(scope, request.method, pathname, key);

      try {
        const cached = await store.get(cacheKey);
        if (cached) {
          return new Response(cached.body, {
            status: cached.status,
            headers: {
              ...cached.headers,
              [REQUEST_ID_HEADER]: getRequestId(request),
            },
          });
        }

        const locked = await store.acquireLock(lockKey, lockTtlMs);
        if (!locked) {
          set.headers['retry-after'] = '1';
          set.headers[REQUEST_ID_HEADER] = getRequestId(request);
          return status(
            409,
            toErrorBody(ERROR_CODES.CONFLICT, 'A request with this Idempotency-Key is already in progress'),
          );
        }

        pendingEntries.set(request, { cacheKey, lockKey, ttlSeconds });
        return undefined;
      } catch (error) {
        logger.error({ err: error, requestId: getRequestId(request), path: pathname }, 'Idempotency store unavailable');
        set.headers[REQUEST_ID_HEADER] = getRequestId(request);
        return status(503, toErrorBody(ERROR_CODES.SERVICE_UNAVAILABLE, 'Idempotency store unavailable'));
      }
    })
    .onAfterResponse('global', async ({ request, responseValue, set }) => {
      const pending = pendingEntries.get(request);
      if (!pending) {
        return;
      }
      pendingEntries.delete(request);

      try {
        let status = typeof set.status === 'number' ? set.status : 200;
        let payload: unknown = responseValue;
        let body = '';
        const headers = new Headers();

        for (const [k, v] of Object.entries(set.headers)) {
          if (typeof v === 'string') {
            headers.set(k, v);
          }
        }

        if (payload instanceof ElysiaStatus) {
          status = payload.status;
          if (payload.headers) {
            for (const [k, v] of Object.entries(payload.headers)) {
              headers.set(k, v);
            }
          }
          payload = payload.response;
        }

        if (payload instanceof Response) {
          status = payload.status;
          payload.headers.forEach((v, k) => headers.set(k, v));
          if (status >= 200 && status < 400 && status !== 204) {
            body = await payload.clone().text();
          }
        } else if (payload instanceof ReadableStream || payload instanceof Blob || payload instanceof ArrayBuffer) {
          // 流式或二进制响应不写入幂等缓存
          return;
        } else if (status === 204 || payload === undefined || payload === null) {
          body = '';
        } else if (typeof payload === 'string') {
          if (!headers.has('content-type')) {
            headers.set('content-type', 'text/plain; charset=utf-8');
          }
          body = payload;
        } else {
          if (!headers.has('content-type')) {
            headers.set('content-type', 'application/json; charset=utf-8');
          }
          body = JSON.stringify(payload);
        }

        if (status >= 200 && status < 400 && Buffer.byteLength(body, 'utf8') <= env.BODY_MAX_BYTES) {
          await store.set(
            pending.cacheKey,
            {
              status,
              body,
              headers: filterReplayableHeaders(headers),
            },
            pending.ttlSeconds,
          );
        }
      } catch (error) {
        logger.warn({ err: error, requestId: getRequestId(request) }, 'Failed to persist idempotency response');
      } finally {
        await store.releaseLock(pending.lockKey).catch((error: unknown) => {
          logger.warn({ err: error, requestId: getRequestId(request) }, 'Failed to release idempotency lock');
        });
      }
    })
    .onError('global', async ({ request }) => {
      const pending = pendingEntries.get(request);
      if (!pending) {
        return;
      }
      pendingEntries.delete(request);
      await store.releaseLock(pending.lockKey).catch((error: unknown) => {
        logger.warn({ err: error, requestId: getRequestId(request) }, 'Failed to release idempotency lock on error');
      });
    });
}
