import { Elysia } from 'elysia';
import { env } from '@/config/env';
import { ERROR_CODES, REQUEST_ID_HEADER } from '@/constants';
import { toErrorBody } from '@/lib/errors';
import { getRequestId } from '@/plugins/request-id';

export interface BodyLimitOptions {
  maxBytes?: number;
  maxMultipartBytes?: number;
}

export function createBodyLimitPlugin(options: BodyLimitOptions = {}) {
  const maxBytes = options.maxBytes ?? env.BODY_MAX_BYTES;
  const maxMultipartBytes = options.maxMultipartBytes ?? env.MEDIA_MAX_FILE_SIZE;

  return new Elysia({
    name: 'body-limit',
    seed: `${maxBytes}:${maxMultipartBytes}`,
  }).onRequest(({ request, set, status }) => {
    const contentLengthHeader = request.headers.get('content-length');
    if (!contentLengthHeader) {
      return undefined;
    }
    const contentLength = Number(contentLengthHeader);
    if (!Number.isFinite(contentLength) || contentLength < 0) {
      return undefined;
    }

    const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
    const isMultipart = contentType.includes('multipart/form-data');
    const limit = isMultipart ? maxMultipartBytes : maxBytes;

    if (contentLength > limit) {
      set.headers[REQUEST_ID_HEADER] = getRequestId(request);
      return status(413, toErrorBody(ERROR_CODES.REQUEST_TOO_LARGE, 'Request payload exceeds the allowed limit'));
    }
    return undefined;
  });
}
