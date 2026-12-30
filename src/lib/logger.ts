import {
  type LogLevel,
  type LogRecord,
  type Logger,
  type Sink,
  configureSync,
  getAnsiColorFormatter,
  getConsoleSink,
  getLogger,
  jsonLinesFormatter,
} from '@logtape/logtape';
import { redactByField } from '@logtape/redaction';
import { format } from 'date-fns';
import { inAotBuild } from 'elysia';
import { env, isProduction, isTest } from '@/config/env';

const DIM = '\u001B[2m';
const RESET = '\u001B[0m';
const BARE_VALUE_RE = /^[\w./:@-]+$/u;
const DEV_OMITTED_KEYS = new Set(['env']);
const HTTP_OMITTED_KEYS = new Set(['env', 'err', 'method', 'path', 'status', 'durationMs']);
const HTTP_OK_OMITTED_KEYS = new Set([...HTTP_OMITTED_KEYS, 'requestId']);

// 精确匹配避免默认 /key/i 误脱敏普通键名
const REDACT_FIELD_PATTERNS: RegExp[] = [
  /^(?:password|currentPassword|newPassword|passwordHash)$/i,
  /^(?:authorization|cookie|set-cookie)$/i,
  /(?:token|tokenHash|secret|api[-_]?key|credential|privateKey)$/i,
];

function serializeError(error: Error, seen = new WeakSet<Error>()): Record<string, unknown> {
  seen.add(error);
  const serialized: Record<string, unknown> = {
    name: error.name,
    message: error.message,
    ...(error.stack ? { stack: error.stack } : {}),
  };
  for (const key of Object.keys(error)) {
    serialized[key] = (error as unknown as Record<string, unknown>)[key];
  }
  if (error.cause instanceof Error && !seen.has(error.cause)) {
    serialized.cause = serializeError(error.cause, seen);
  } else if (error.cause !== undefined) {
    serialized.cause = error.cause;
  }
  return serialized;
}

// @logtape/redaction 的 copyStructured 会跳过 Error 实例上的 stack 属性；
// 先转为普通对象再交给 redactByField，既保留堆栈又照常递归脱敏自定义属性与 cause。
function withSerializedErrors(sink: Sink): Sink {
  return (record: LogRecord) => {
    const err = record.properties.err;
    if (!(err instanceof Error)) {
      sink(record);
      return;
    }
    sink({
      ...record,
      properties: {
        ...record.properties,
        err: serializeError(err),
      },
    });
  };
}

function resolveLogLevel(): LogLevel | null {
  if (isTest || inAotBuild() || env.LOG_LEVEL === 'silent') {
    return null;
  }
  return env.LOG_LEVEL === 'warn' ? 'warning' : env.LOG_LEVEL;
}

function formatDevValue(value: unknown): string {
  if (typeof value === 'string') {
    return BARE_VALUE_RE.test(value) ? value : JSON.stringify(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) {
    return String(value);
  }
  return Bun.inspect(value, { compact: true, depth: 2 }).replaceAll('\n', ' ');
}

function formatErrorStack(err: unknown): string | null {
  if (err instanceof Error) {
    return err.stack ?? `${err.name}: ${err.message}`;
  }
  if (err && typeof err === 'object' && 'stack' in err && typeof err.stack === 'string') {
    return err.stack;
  }
  return null;
}

function createDevFormatter() {
  return getAnsiColorFormatter({
    timestamp: (ts) => format(ts, 'HH:mm:ss'),
    timestampStyle: 'dim',
    level: 'ABBR',
    levelStyle: 'bold',
    levelColors: {
      trace: 'magenta',
      debug: 'blue',
      info: 'green',
      warning: 'yellow',
      error: 'red',
      fatal: 'red',
    },
    category: (parts) => (parts.length > 1 ? parts.slice(1).join('.') : ''),
    categoryStyle: 'dim',
    categoryColor: 'cyan',
    format({ timestamp, level, category, message, record }) {
      const props = record.properties;
      const scope = record.category.length > 1 ? ` [${category}]` : '';
      const { method, path, status, durationMs, err } = props;
      const errStack = formatErrorStack(err);

      const httpSummary =
        record.category[1] === 'http' &&
        typeof method === 'string' &&
        typeof path === 'string' &&
        typeof status === 'number'
          ? `${method} ${path} ${status}${typeof durationMs === 'number' ? ` ${durationMs}ms` : ''}`
          : null;

      const isOkHttp = httpSummary !== null && typeof status === 'number' && status < 400;
      const omittedKeys = isOkHttp ? HTTP_OK_OMITTED_KEYS : httpSummary ? HTTP_OMITTED_KEYS : DEV_OMITTED_KEYS;
      const fields = Object.entries(props)
        .filter(([key]) => !omittedKeys.has(key) && !(key === 'err' && errStack !== null))
        .map(([key, value]) => `${DIM}${key}=${RESET}${formatDevValue(value)}`)
        .join(' ');

      const head = `${timestamp} ${level}${scope} ${httpSummary ?? message}${fields ? `  ${fields}` : ''}`;
      return errStack !== null ? `${head}\n${DIM}${errStack}${RESET}` : head;
    },
  });
}

const usePretty = !isProduction && !isTest && !inAotBuild() && process.stdout.isTTY;

const consoleSink = withSerializedErrors(
  redactByField(
    getConsoleSink({
      formatter: usePretty ? createDevFormatter() : jsonLinesFormatter,
    }),
    {
      fieldPatterns: REDACT_FIELD_PATTERNS,
      action: () => '[REDACTED]',
    },
  ),
);

configureSync({
  reset: true,
  sinks: {
    console: consoleSink,
  },
  loggers: [
    { category: ['logtape', 'meta'], sinks: ['console'], lowestLevel: isTest || inAotBuild() ? null : 'warning' },
    { category: [env.APP_NAME], sinks: ['console'], lowestLevel: resolveLogLevel() },
  ],
});

export const logger: Logger = getLogger([env.APP_NAME]).with({ env: env.NODE_ENV });

export function getAppLogger(...subcategory: [string, ...string[]]): Logger {
  return logger.getChild(subcategory);
}

export function createRequestLogger(requestId: string, traceId?: string): Logger {
  return logger.getChild('http').with({
    requestId,
    ...(traceId ? { traceId } : {}),
  });
}
