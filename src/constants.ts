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

export const RATE_LIMIT_EXEMPT_PATHS = new Set([
  '/',
  '/livez',
  '/readyz',
  '/openapi.json',
  '/docs',
  `${API_PREFIX}/webhooks`,
]);

export const RATE_LIMIT_AUTH_PREFIXES = AUTH_PREFIXES;

export const HEALTH_PROBES = new Set(['/livez', '/readyz']);

export const REQUEST_ID_HEADER = 'x-request-id';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const AUTH_TOKEN = {
  OTP_LENGTH: 6,
  OTP_TTL_SECONDS: 600,
  RESET_TOKEN_TTL_SECONDS: 3600,
  VERIFY_TOKEN_TTL_SECONDS: 86_400,
} as const;

export const FILE = {
  DEFAULT_NAME: 'upload',
  DEFAULT_MIME_TYPE: 'application/octet-stream',
  MAX_FILENAME_LENGTH: 120,
} as const;

export const EXCEL = {
  XLSX_MIME_TYPE: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  CSV_MIME_TYPE: 'text/csv; charset=utf-8',
  DEFAULT_MAX_FILE_BYTES: 10 * 1024 * 1024,
} as const;
