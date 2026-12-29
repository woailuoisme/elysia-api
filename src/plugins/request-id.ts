import { Elysia, ElysiaStatus } from 'elysia';
import { round } from 'es-toolkit';
import { REQUEST_ID_HEADER, isObservabilityExempt } from '@/constants';
import { generateUuidV7 } from '@/lib/crypto';
import { createRequestLogger } from '@/lib/logger';
import { getCurrentSpan } from '@/lib/telemetry';

const SAFE_REQUEST_ID_RE = /^[\w.:-]{1,128}$/u;
const requestIds = new WeakMap<Request, string>();
const requestStartTimes = new WeakMap<Request, number>();

export function getRequestId(request: Request): string {
  const existing = requestIds.get(request);
  if (existing) {
    return existing;
  }
  const incoming = request.headers.get(REQUEST_ID_HEADER)?.trim();
  const id = incoming && SAFE_REQUEST_ID_RE.test(incoming) ? incoming : generateUuidV7();
  requestIds.set(request, id);
  return id;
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
    const requestId = getRequestId(request);
    requestStartTimes.set(request, performance.now());
    set.headers[REQUEST_ID_HEADER] = requestId;
  })
  .derive('global', ({ request }) => {
    const requestId = getRequestId(request);
    const traceId = getCurrentSpan()?.spanContext().traceId;
    return {
      requestId,
      log: createRequestLogger(requestId, traceId),
    };
  })
  .onAfterResponse('global', ({ request, responseValue, set }) => {
    const start = requestStartTimes.get(request);
    const durationMs = start !== undefined ? round(performance.now() - start, 2) : 0;
    const statusCode = resolveResponseStatus(responseValue, set.status);
    if (isObservabilityExempt(request, statusCode)) {
      return;
    }
    const { pathname } = new URL(request.url);
    const requestId = getRequestId(request);
    const traceId = getCurrentSpan()?.spanContext().traceId;
    const log = createRequestLogger(requestId, traceId);
    const payload = {
      method: request.method,
      path: pathname,
      status: statusCode,
      durationMs,
    };

    if (statusCode >= 500) {
      log.error('HTTP request failed', payload);
    } else if (statusCode >= 400) {
      log.warn('HTTP request completed with client error', payload);
    } else {
      log.info('HTTP request completed', payload);
    }
  });
