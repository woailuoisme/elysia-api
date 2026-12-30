import { Elysia } from 'elysia';
import { env } from '@/config/env';
import { ERROR_CODES } from '@/constants';
import { toErrorBody } from '@/lib/errors';

const BODYLESS_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface BodyLimitOptions {
  maxBytes?: number;
}

async function exceedsByteLimit(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<boolean> {
  const reader = stream.getReader();
  const readNext = async (total: number): Promise<boolean> => {
    const { done, value } = await reader.read();
    if (done) {
      return false;
    }
    const nextTotal = total + value.byteLength;
    if (nextTotal > maxBytes) {
      await reader.cancel();
      return true;
    }
    return readNext(nextTotal);
  };
  try {
    return await readNext(0);
  } finally {
    reader.releaseLock();
  }
}

export function createBodyLimitPlugin(options: BodyLimitOptions = {}) {
  const maxBytes = options.maxBytes ?? env.BODY_MAX_BYTES;

  return new Elysia({
    name: 'body-limit',
    seed: String(maxBytes),
  }).onRequest(async ({ request, status }) => {
    const contentLengthHeader = request.headers.get('content-length');
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        return status(413, toErrorBody(ERROR_CODES.REQUEST_TOO_LARGE, 'Request payload exceeds the allowed limit'));
      }
    }

    if (BODYLESS_METHODS.has(request.method.toUpperCase()) || !request.body) {
      return undefined;
    }

    // 仅计数并丢弃分块，防止伪造/异常 content-length 或 chunked 流绕过上限，同时避免二次缓冲
    if (await exceedsByteLimit(request.clone().body as ReadableStream<Uint8Array>, maxBytes)) {
      return status(413, toErrorBody(ERROR_CODES.REQUEST_TOO_LARGE, 'Request payload exceeds the allowed limit'));
    }
    return undefined;
  });
}
