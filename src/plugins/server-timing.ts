import { serverTiming } from '@elysia/server-timing';
import { isProduction } from '@/config/env';
import { HEALTH_PROBES } from '@/constants';

export function createServerTimingPlugin() {
  return serverTiming({
    enabled: !isProduction,
    allow: ({ request }) => !HEALTH_PROBES.has(new URL(request.url).pathname),
  });
}
