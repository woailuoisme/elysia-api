import { Elysia, NotFound, ParseError, ValidationError } from 'elysia';
import { isProduction } from '@/config/env';
import { ERROR_CODES, REQUEST_ID_HEADER } from '@/constants';
import { AppError, formatValidationErrors, toErrorBody } from '@/lib/errors';
import { logger } from '@/lib/logger';
import { getRequestId } from '@/plugins/request-id';

function applyHeaders(setHeaders: Record<string, unknown>, request: Request, extra?: Record<string, string>): void {
  setHeaders[REQUEST_ID_HEADER] = getRequestId(request);
  if (extra) {
    Object.assign(setHeaders, extra);
  }
}

const STATUS_ERROR_MAP: Readonly<
  Record<number, { code: (typeof ERROR_CODES)[keyof typeof ERROR_CODES]; message: string }>
> = {
  405: { code: ERROR_CODES.METHOD_NOT_ALLOWED, message: 'Method not allowed' },
  413: { code: ERROR_CODES.REQUEST_TOO_LARGE, message: 'Request payload exceeds the allowed limit' },
  415: { code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, message: 'Unsupported media type' },
};

export const errorHandlerPlugin = new Elysia({ name: 'error-handler' })
  .onError('global', AppError, ({ error, request, set, status }) => {
    if (error.status >= 500) {
      const { pathname } = new URL(request.url);
      logger.error(
        {
          err: error,
          requestId: getRequestId(request),
          method: request.method,
          path: pathname,
          code: error.code,
          status: error.status,
        },
        error.message,
      );
    }
    applyHeaders(set.headers, request, error.headers);
    return status(error.status, toErrorBody(error.code, error.message, error.errors));
  })
  .onError('global', ValidationError, ({ error, request, set, status }) => {
    applyHeaders(set.headers, request);
    // 响应 schema 校验失败属于服务端异常（500），不可向客户端泄露内部数据结构
    if (error.status === 500) {
      const { pathname } = new URL(request.url);
      logger.error(
        { err: error, requestId: getRequestId(request), method: request.method, path: pathname, issues: error.all },
        'Response validation failed',
      );
      return status(500, toErrorBody(ERROR_CODES.INTERNAL_SERVER_ERROR, 'An unexpected error occurred'));
    }
    return status(422, toErrorBody(ERROR_CODES.VALIDATION_FAILED, 'Validation failed', formatValidationErrors(error)));
  })
  .onError('global', ParseError, ({ request, set, status }) => {
    applyHeaders(set.headers, request);
    return status(400, toErrorBody(ERROR_CODES.BAD_REQUEST, 'Malformed request body'));
  })
  .onError('global', NotFound, ({ request, set, status }) => {
    applyHeaders(set.headers, request);
    return status(404, toErrorBody(ERROR_CODES.NOT_FOUND, 'Resource not found'));
  })
  .onError('global', ({ error, request, set, status }) => {
    applyHeaders(set.headers, request);
    const candidate = error as { status?: unknown } | undefined;
    if (candidate && typeof candidate.status === 'number') {
      const mapped = STATUS_ERROR_MAP[candidate.status];
      if (mapped) {
        return status(candidate.status, toErrorBody(mapped.code, mapped.message));
      }
    }

    const { pathname } = new URL(request.url);
    logger.error(
      { err: error, requestId: getRequestId(request), method: request.method, path: pathname },
      'Unhandled server error',
    );
    const message =
      !isProduction && error instanceof Error && error.message ? error.message : 'An unexpected error occurred';

    return status(500, toErrorBody(ERROR_CODES.INTERNAL_SERVER_ERROR, message));
  });
