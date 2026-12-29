import { serverTiming } from '@elysia/server-timing';
import { isProduction } from '@/config/env';
import { isObservabilityExempt } from '@/constants';

export function createServerTimingPlugin() {
  return serverTiming({
    enabled: !isProduction,
    allow: ({ request }) => !isObservabilityExempt(request),
  });
}
