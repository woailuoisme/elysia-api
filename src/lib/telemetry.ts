import { getCurrentSpan, opentelemetry } from '@elysia/opentelemetry';
import { Elysia, inAotBuild } from 'elysia';
import { env } from '@/config/env';
import { isObservabilityExempt } from '@/constants';

export { getCurrentSpan };

export function createTelemetryPlugin() {
  if (!env.OTEL_ENABLED || !env.OTEL_EXPORTER_OTLP_ENDPOINT || inAotBuild()) {
    return new Elysia({ name: 'telemetry-noop' });
  }

  process.env.OTEL_TRACES_EXPORTER ??= 'otlp';
  process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL ??= 'http/protobuf';
  process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??= env.OTEL_EXPORTER_OTLP_ENDPOINT;

  return opentelemetry({
    serviceName: env.OTEL_SERVICE_NAME,
    checkIfShouldTrace: (request) => !isObservabilityExempt(request),
    recordBody: false,
    headersToSpanAttributes: {
      request: ['x-request-id'],
      response: ['x-request-id'],
    },
  });
}
