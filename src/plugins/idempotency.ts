import { Elysia, ElysiaStatus } from 'elysia';
import { env } from '@/config/env';
import { ERROR_CODES, IDEMPOTENCY_DEFAULTS } from '@/constants';
import { generateUuidV7, sha256Hex } from '@/lib/crypto';
import { toErrorBody } from '@/lib/errors';
import {
  buildIdempotencyKeys,
  filterReplayableHeaders,
  type IdempotencyStore,
  isIdempotencyExcluded,
  isNullBodyStatus,
  isValidIdempotencyKey,
  RedisIdempotencyStore,
} from '@/lib/idempotency';
import { getAppLogger } from '@/lib/logger';
import { extractBearerToken, getClientIp, type ServerWithRequestIp } from '@/lib/request';
import { getRequestId } from '@/plugins/request-id';

const log = getAppLogger('idempotency');

export interface IdempotencyPluginOptions {
  ttlSeconds?: number;
  lockTtlMs?: number;
  maxBodyBytes?: number;
  trustProxy?: boolean;
  store?: IdempotencyStore;
  resolveScope?: (request: Request, server?: ServerWithRequestIp | null) => string;
}

interface PendingIdempotencyEntry {
  cacheKey: string;
  lockKey: string;
  ownerToken: string;
  ttlSeconds: number;
}

const pendingEntries = new WeakMap<Request, PendingIdempotencyEntry>();

interface SerializedResponse {
  status: number;
  body: string;
  headers: Headers;
}

async function serializeResponse(
  responseValue: unknown,
  set: { status?: number | string; headers: Record<string, unknown> },
): Promise<SerializedResponse | null> {
  let status = typeof set.status === 'number' ? set.status : 200;
  let payload: unknown = responseValue;
  const headers = new Headers();

  for (const [k, v] of Object.entries(set.headers)) {
    if (typeof v === 'string') {
      headers.set(k, v);
    }
  }

  if (payload instanceof ElysiaStatus) {
    if (typeof payload.status === 'number') {
      status = payload.status;
    }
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
    const body = status >= 200 && status < 400 && !isNullBodyStatus(status) ? await payload.clone().text() : '';
    return { status, body, headers };
  }

  if (
    payload instanceof ReadableStream ||
    payload instanceof Blob ||
    payload instanceof ArrayBuffer ||
    ArrayBuffer.isView(payload)
  ) {
    // 流式或二进制响应不写入幂等缓存
    return null;
  }

  if (isNullBodyStatus(status) || payload === undefined || payload === null) {
    return { status, body: '', headers };
  }

  if (typeof payload === 'string') {
    if (!headers.has('content-type')) {
      headers.set('content-type', 'text/plain; charset=utf-8');
    }
    return { status, body: payload, headers };
  }

  if (!headers.has('content-type')) {
    headers.set('content-type', 'application/json; charset=utf-8');
  }
  return { status, body: JSON.stringify(payload), headers };
}

function defaultResolveScope(request: Request, server: ServerWithRequestIp | null | undefined, trustProxy: boolean) {
  const token = extractBearerToken(request.headers.get('authorization'));
  if (token) {
    return `bearer:${sha256Hex(token).slice(0, 32)}`;
  }
  const ip = getClientIp(request, server, trustProxy) ?? 'unknown';
  const ua = request.headers.get('user-agent')?.slice(0, 64) || 'unknown';
  return `anon:${sha256Hex(`${ip}|${ua}`).slice(0, 24)}`;
}

export function createIdempotencyPlugin(options: IdempotencyPluginOptions = {}) {
  const ttlSeconds = options.ttlSeconds ?? env.IDEMPOTENCY_TTL_SECONDS;
  const lockTtlMs = options.lockTtlMs ?? IDEMPOTENCY_DEFAULTS.lockTtlMs;
  const maxBodyBytes = options.maxBodyBytes ?? env.BODY_MAX_BYTES;
  const trustProxy = options.trustProxy ?? env.TRUST_PROXY;
  const store = options.store ?? new RedisIdempotencyStore();
  const resolveScope = options.resolveScope ?? ((request, server) => defaultResolveScope(request, server, trustProxy));

  const persistAndUnlock = async (
    request: Request,
    responseValue: unknown,
    set: { status?: number | string; headers: Record<string, unknown> },
  ): Promise<void> => {
    const pending = pendingEntries.get(request);
    if (!pending) {
      return;
    }
    pendingEntries.delete(request);

    try {
      const serialized = await serializeResponse(responseValue, set);
      if (!serialized) {
        return;
      }
      if (
        serialized.status >= 200 &&
        serialized.status < 400 &&
        Buffer.byteLength(serialized.body, 'utf8') <= maxBodyBytes
      ) {
        await store.set(
          pending.cacheKey,
          {
            status: serialized.status,
            body: serialized.body,
            headers: filterReplayableHeaders(serialized.headers),
          },
          pending.ttlSeconds,
        );
      }
    } catch (error) {
      log.warn('Failed to persist idempotency response', { err: error, requestId: getRequestId(request) });
    } finally {
      await store.releaseLock(pending.lockKey, pending.ownerToken).catch((error: unknown) => {
        log.warn('Failed to release idempotency lock', { err: error, requestId: getRequestId(request) });
      });
    }
  };

  const unlockPending = async (request: Request, reason: string): Promise<void> => {
    const pending = pendingEntries.get(request);
    if (!pending) {
      return;
    }
    pendingEntries.delete(request);
    await store.releaseLock(pending.lockKey, pending.ownerToken).catch((error: unknown) => {
      log.warn(`Failed to release idempotency lock ${reason}`, { err: error, requestId: getRequestId(request) });
    });
  };

  return new Elysia({
    name: 'idempotency',
    seed: `${ttlSeconds}:${lockTtlMs}:${maxBodyBytes}:${trustProxy ? '1' : '0'}`,
  })
    .onRequest(async ({ request, set, server, status }) => {
      const key = request.headers.get(IDEMPOTENCY_DEFAULTS.headerName)?.trim();
      if (!key) {
        return undefined;
      }

      const { pathname, search } = new URL(request.url);
      if (isIdempotencyExcluded(request.method, pathname, request.headers.get('content-type'))) {
        return undefined;
      }

      if (!isValidIdempotencyKey(key)) {
        return status(400, toErrorBody(ERROR_CODES.BAD_REQUEST, 'Idempotency-Key must be a 36-character UUID'));
      }

      const scope = resolveScope(request, server);
      const bodyHash = request.body ? sha256Hex(new Uint8Array(await request.clone().arrayBuffer())) : '';
      const fingerprint = sha256Hex(`${search}|${bodyHash}`).slice(0, 16);
      const { cacheKey, lockKey } = buildIdempotencyKeys(scope, request.method, pathname, key, fingerprint);

      try {
        const cached = await store.get(cacheKey);
        if (cached) {
          return new Response(isNullBodyStatus(cached.status) ? null : cached.body, {
            status: cached.status,
            headers: cached.headers,
          });
        }

        const ownerToken = generateUuidV7();
        const locked = await store.acquireLock(lockKey, lockTtlMs, ownerToken);
        if (!locked) {
          set.headers['retry-after'] = '1';
          return status(
            409,
            toErrorBody(ERROR_CODES.CONFLICT, 'A request with this Idempotency-Key is already in progress'),
          );
        }

        pendingEntries.set(request, { cacheKey, lockKey, ownerToken, ttlSeconds });
        return undefined;
      } catch (error) {
        log.error('Idempotency store unavailable', { err: error, requestId: getRequestId(request), path: pathname });
        return status(503, toErrorBody(ERROR_CODES.SERVICE_UNAVAILABLE, 'Idempotency store unavailable'));
      }
    })
    .onAfterHandle('global', async ({ request, responseValue, set }) => {
      await persistAndUnlock(request, responseValue, set);
    })
    .onAfterResponse('global', async ({ request }) => {
      // 兜底：若路由被前序钩子提前短路未进入 onAfterHandle，仅释放锁避免误缓存未转换响应
      await unlockPending(request, 'after response');
    })
    .onError('global', async ({ request }) => {
      await unlockPending(request, 'on error');
    });
}
