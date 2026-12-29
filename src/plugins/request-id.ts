import { Elysia, ElysiaStatus } from 'elysia';
import { HEALTH_PROBES, REQUEST_ID_HEADER, UUID_REGEX } from '@/constants';
import { generateUuidV7 } from '@/lib/crypto';
import { createRequestLogger } from '@/lib/logger';
import { getCurrentSpan } from '@/lib/telemetry';

const requestIds = new WeakMap<Request, string>();
const requestStartTimes = new WeakMap<Request, number>();

export function getOrCreateRequestId(request: Request): string {
  const existing = requestIds.get(request);
  if (existing) {
    return existing;
  }
  const incoming = request.headers.get(REQUEST_ID_HEADER)?.trim();
  const id =
    incoming &&
    incoming.length > 0 &&
    incoming.length <= 128 &&
    (UUID_REGEX.test(incoming) || /^[\w.:-]+$/u.test(incoming))
      ? incoming
      : generateUuidV7();
  requestIds.set(request, id);
  return id;
}

export function getRequestId(request: Request): string {
  return getOrCreateRequestId(request);
}

function resolveResponseStatus(responseValue: unknown, setStatus: unknown): number {
  if (responseValue instanceof ElysiaStatus) {
    return responseValue.status;
  }
  if (responseValue instanceof Response) {
    return responseValue.status;
  }
  return typeof setStatus === 'number' ? setStatus : 200;
}

export const requestIdPlugin = new Elysia({ name: 'request-id' })
  .onRequest(({ request, set }) => {
    const requestId = getOrCreateRequestId(request);
    requestStartTimes.set(request, performance.now());
    set.headers[REQUEST_ID_HEADER] = requestId;
  })
  .derive('global', ({ request }) => {
    const requestId = getOrCreateRequestId(request);
    const traceId = getCurrentSpan()?.spanContext().traceId;
    return {
      requestId,
      log: createRequestLogger(requestId, traceId),
    };
  })
  .onAfterResponse('global', ({ request, responseValue, set }) => {
    const { pathname } = new URL(request.url);
    if (HEALTH_PROBES.has(pathname)) {
      return;
    }
    const start = requestStartTimes.get(request);
    const durationMs = start !== undefined ? Math.round((performance.now() - start) * 100) / 100 : 0;
    const statusCode = resolveResponseStatus(responseValue, set.status);
    const requestId = getOrCreateRequestId(request);
    const traceId = getCurrentSpan()?.spanContext().traceId;
    const log = createRequestLogger(requestId, traceId);
    const payload = {
      method: request.method,
      path: pathname,
      status: statusCode,
      durationMs,
    };

    if (statusCode >= 500) {
      log.error(payload, 'HTTP request failed');
    } else if (statusCode >= 400) {
      log.warn(payload, 'HTTP request completed with client error');
    } else {
      log.info(payload, 'HTTP request completed');
    }
  });
