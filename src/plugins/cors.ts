import { cors } from '@elysia/cors';
import { Elysia } from 'elysia';
import { env, isProduction } from '@/config/env';

function parseAllowedOrigins(raw: string): true | string[] {
  const origins = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (origins.length === 0) {
    return isProduction ? [] : true;
  }
  if (origins.includes('*') && !isProduction) {
    return true;
  }
  return origins.filter((item) => item !== '*');
}

export function createCorsPlugin() {
  const origin = parseAllowedOrigins(env.CORS_ORIGINS);
  return new Elysia({ name: 'cors-config', seed: Array.isArray(origin) ? origin.join(',') : 'all' }).use(
    cors({
      origin,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
      allowedHeaders: ['Content-Type', 'Accept', 'Authorization', 'x-request-id', 'Idempotency-Key'],
      exposeHeaders: [
        'x-request-id',
        'x-ratelimit-limit',
        'x-ratelimit-remaining',
        'x-ratelimit-reset',
        'retry-after',
        'server-timing',
      ],
      credentials: false,
      maxAge: 600,
    }),
  );
}
