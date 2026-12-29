import { getCurrentSpan, opentelemetry } from '@elysia/opentelemetry';
import { Elysia, inAotBuild } from 'elysia';
import { env } from '@/config/env';
import { HEALTH_PROBES } from '@/constants';

export { getCurrentSpan };

function shouldTraceRequest(request: Request): boolean {
  const { pathname } = new URL(request.url);
  return !HEALTH_PROBES.has(pathname);
}

/**
 * 轻量 OpenTelemetry 集成：不直接依赖 @opentelemetry/* 子包，
 * 通过标准环境变量交由 @elysia/opentelemetry 内置 NodeSDK 原生创建 OTLP Proto exporter。
 */
export function createTelemetryPlugin() {
  if (!env.OTEL_ENABLED || !env.OTEL_EXPORTER_OTLP_ENDPOINT || inAotBuild()) {
    return new Elysia({ name: 'telemetry-noop' });
  }

  process.env.OTEL_TRACES_EXPORTER ??= 'otlp';
  process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL ??= 'http/protobuf';
  process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??= env.OTEL_EXPORTER_OTLP_ENDPOINT;

  return opentelemetry({
    serviceName: env.OTEL_SERVICE_NAME,
    checkIfShouldTrace: shouldTraceRequest,
    recordBody: false,
    headersToSpanAttributes: {
      request: ['x-request-id'],
      response: ['x-request-id'],
    },
  });
}
