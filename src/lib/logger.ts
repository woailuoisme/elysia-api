import { inAotBuild } from 'elysia';
import pino, { type Logger, type LoggerOptions } from 'pino';
import { env, isProduction, isTest } from '@/config/env';

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'headers.authorization',
  'headers.cookie',
  'password',
  'currentPassword',
  'newPassword',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'apiKey',
  '*.password',
  '*.accessToken',
  '*.refreshToken',
  '*.token',
  '*.secret',
  '*.apiKey',
];

function createLoggerOptions(): LoggerOptions {
  const baseOptions: LoggerOptions = {
    level: isTest ? 'silent' : env.LOG_LEVEL,
    base: {
      service: env.APP_NAME,
      env: env.NODE_ENV,
    },
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  // 仅在本地非测试且非 AOT 编译阶段使用 pino-pretty，避免 worker transport 打包进 distroless 单二进制
  if (!isProduction && !isTest && !inAotBuild() && process.stdout.isTTY) {
    return {
      ...baseOptions,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      },
    };
  }

  return baseOptions;
}

export const logger: Logger = pino(createLoggerOptions());

export function createRequestLogger(requestId: string, traceId?: string): Logger {
  return logger.child({
    requestId,
    ...(traceId ? { traceId } : {}),
  });
}
