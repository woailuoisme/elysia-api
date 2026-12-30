import { serverTiming } from '@elysia/server-timing';
import { isProduction } from '@/config/env';
import { isObservabilityExempt } from '@/constants';

export const serverTimingPlugin = serverTiming({
  enabled: !isProduction,
  allow: ({ request }) => !isObservabilityExempt(request),
});
