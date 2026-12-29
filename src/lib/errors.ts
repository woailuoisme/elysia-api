import { ERROR_CODES, type ErrorCode } from '@/constants';

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  errors?: Record<string, string[]>;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly errors?: Record<string, string[]>;

  constructor(
    code: ErrorCode,
    status: number,
    message: string,
    options?: {
      headers?: Record<string, string>;
      errors?: Record<string, string[]>;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.headers = options?.headers;
    this.errors = options?.errors;
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request', options?: { cause?: unknown }) {
    super(ERROR_CODES.BAD_REQUEST, 400, message, options);
  }
}

export class UnauthorizedError extends AppError {
  constructor(
    message = 'Authentication required',
    code: ErrorCode = ERROR_CODES.UNAUTHORIZED,
    headers?: Record<string, string>,
  ) {
    super(code, 401, message, headers ? { headers } : undefined);
  }
}

export class InvalidTokenError extends AppError {
  constructor(message = 'Invalid or expired token', headers?: Record<string, string>) {
    super(ERROR_CODES.INVALID_TOKEN, 401, message, headers ? { headers } : undefined);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden') {
    super(ERROR_CODES.FORBIDDEN, 403, message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(ERROR_CODES.NOT_FOUND, 404, message);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict', headers?: Record<string, string>) {
    super(ERROR_CODES.CONFLICT, 409, message, headers ? { headers } : undefined);
  }
}

export class ValidationFailedError extends AppError {
  constructor(errors: Record<string, string[]>, message = 'Validation failed') {
    super(ERROR_CODES.VALIDATION_FAILED, 422, message, { errors });
  }
}

export class BadGatewayError extends AppError {
  constructor(message = 'Upstream dependency failed', options?: { cause?: unknown }) {
    super(ERROR_CODES.BAD_GATEWAY, 502, message, options);
  }
}

function normalizeIssuePath(rawPath: unknown): string {
  if (Array.isArray(rawPath)) {
    const segments = rawPath
      .map((segment) => {
        if (typeof segment === 'string' || typeof segment === 'number') {
          return String(segment);
        }
        if (segment && typeof segment === 'object' && 'key' in segment) {
          const key = (segment as { key?: unknown }).key;
          if (typeof key === 'string' || typeof key === 'number') {
            return String(key);
          }
        }
        return '';
      })
      .filter((segment) => segment.length > 0);
    return segments.length > 0 ? segments.join('.') : 'root';
  }
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    return 'root';
  }
  const trimmed = rawPath.startsWith('/') ? rawPath.slice(1) : rawPath;
  if (!trimmed) {
    return 'root';
  }
  return trimmed.replaceAll('/', '.');
}

function extractIssueMessage(raw: { message?: unknown; summary?: unknown }): string {
  if (typeof raw.message === 'string' && raw.message.trim().length > 0) {
    return raw.message.trim();
  }
  if (typeof raw.summary === 'string' && raw.summary.trim().length > 0) {
    return raw.summary.trim();
  }
  return 'Invalid value';
}

/**
 * 将 Elysia v2 ValidationError.all 归集为 API.md 约定的扁平 errors 映射。
 * 严格排除用户提交的原始值（value / found），避免生产环境泄露敏感输入。
 */
export function formatValidationErrors(error: { all: readonly unknown[] }): Record<string, string[]> {
  const grouped: Record<string, string[]> = {};
  const issues = Array.isArray(error.all) ? error.all : [];

  for (const issue of issues) {
    if (!issue || typeof issue !== 'object') {
      continue;
    }
    const raw = issue as { path?: unknown; message?: unknown; summary?: unknown };
    const field = normalizeIssuePath(raw.path);
    const message = extractIssueMessage(raw);

    const list = (grouped[field] ??= []);
    if (!list.includes(message)) {
      list.push(message);
    }
  }

  if (Object.keys(grouped).length === 0) {
    grouped.root = ['Invalid request payload'];
  }

  return grouped;
}

export function toErrorBody(code: ErrorCode, message: string, errors?: Record<string, string[]>): ApiErrorBody {
  if (errors) {
    return { code, message, errors };
  }
  return { code, message };
}
