export const API_VERSION = 'v1';
export const API_PREFIX = `/${API_VERSION}`;

export const ERROR_CODES = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_TOKEN: 'INVALID_TOKEN',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  CONFLICT: 'CONFLICT',
  REQUEST_TOO_LARGE: 'REQUEST_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  BAD_GATEWAY: 'BAD_GATEWAY',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  GATEWAY_TIMEOUT: 'GATEWAY_TIMEOUT',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const PAGINATION_DEFAULTS = {
  page: 1,
  maxPage: 1000,
  pageSize: 20,
  maxPageSize: 100,
} as const;

const AUTH_PREFIXES = [`${API_PREFIX}/auth/`, `${API_PREFIX}/admin/auth/`] as const;

export const IDEMPOTENCY_DEFAULTS = {
  headerName: 'idempotency-key',
  keyLength: 36,
  lockTtlMs: 30_000,
  ttlSeconds: 1800,
  excludedPrefixes: AUTH_PREFIXES,
  methods: new Set(['POST', 'PUT', 'PATCH', 'DELETE']),
  nonReplayableHeaders: new Set([
    'set-cookie',
    'x-request-id',
    'server-timing',
    'content-length',
    'transfer-encoding',
    'connection',
    'keep-alive',
    'date',
  ]),
  nonReplayableHeaderPrefixes: ['access-control-', 'x-ratelimit-'] as const,
} as const;

export const HEALTH_PROBES = new Set(['/livez', '/readyz']);
const NO_CONTENT_BROWSER_PATHS = new Set(['/favicon.ico']);

export const RATE_LIMIT_EXEMPT_PATHS = new Set([`${API_PREFIX}/webhooks`]);

// 严格限流仅覆盖凭证校验与发信端点，避免误限 get-session / list-sessions / admin/auth/me 等只读请求
export const RATE_LIMIT_AUTH_PREFIXES = [
  `${API_PREFIX}/auth/sign-up/`,
  `${API_PREFIX}/auth/sign-in/`,
  `${API_PREFIX}/auth/refresh-token`,
  `${API_PREFIX}/auth/change-email`,
  `${API_PREFIX}/auth/change-password`,
  `${API_PREFIX}/auth/verify-email`,
  `${API_PREFIX}/auth/send-verification-email`,
  `${API_PREFIX}/auth/request-password-reset`,
  `${API_PREFIX}/auth/reset-password`,
  `${API_PREFIX}/auth/delete-user`,
  `${API_PREFIX}/admin/auth/sign-in/`,
  `${API_PREFIX}/admin/auth/refresh-token`,
  `${API_PREFIX}/admin/auth/password`,
] as const;

/** 判断请求是否跳过访问日志、Server-Timing 与 OpenTelemetry 追踪（/favicon.ico 仅豁免预期的 GET/HEAD 204） */
export function isObservabilityExempt(request: Request, statusCode?: number, parsedPathname?: string): boolean {
  const pathname = parsedPathname ?? new URL(request.url).pathname;
  if (HEALTH_PROBES.has(pathname)) {
    return true;
  }
  if (!NO_CONTENT_BROWSER_PATHS.has(pathname)) {
    return false;
  }
  const isReadMethod = request.method === 'GET' || request.method === 'HEAD';
  return isReadMethod && (statusCode === undefined || statusCode === 204);
}

export const REQUEST_ID_HEADER = 'x-request-id';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 与 Zod 4 z.email() 对齐（要求至少 2 位 TLD，拒绝 a@b 与 a@b.c），消除注册与 OTP 校验规则漂移
export const EMAIL_REGEX =
  /^(?:[A-Za-z0-9_+'-]+\.)*[A-Za-z0-9_+'-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

export const AUTH_TOKEN = {
  OTP_LENGTH: 6,
  OTP_TTL_SECONDS: 600,
  RESET_TOKEN_TTL_SECONDS: 3600,
  VERIFY_TOKEN_TTL_SECONDS: 86_400,
} as const;

export const EXCEL = {
  XLSX_MIME_TYPE: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;
