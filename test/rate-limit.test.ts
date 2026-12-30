import { describe, expect, it } from 'bun:test';
import { Elysia } from 'elysia';
import { ERROR_CODES } from '@/constants';
import {
  computeRateLimitResult,
  isAuthRateLimitPath,
  type RateLimitResult,
  type RateLimitStore,
} from '@/lib/rate-limit';
import { createRateLimitPlugin } from '@/plugins/rate-limit';
import { requestIdPlugin } from '@/plugins/request-id';

function createMemoryRateLimitStore(): RateLimitStore {
  const counts = new Map<string, number>();
  return {
    async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return computeRateLimitResult(next, windowMs, limit);
    },
  };
}

describe('rate-limit plugin', () => {
  it('sets quota headers and rejects requests above limit with 429', async () => {
    const app = new Elysia()
      .use(requestIdPlugin)
      .use(
        createRateLimitPlugin({
          enabled: true,
          windowMs: 60_000,
          max: 2,
          authMax: 1,
          store: createMemoryRateLimitStore(),
          resolveSubject: () => 'test-user',
        }),
      )
      .get('/v1/ping', () => ({ ok: true }))
      .post('/v1/auth/sign-in/email', () => ({ ok: true }))
      .get('/livez', () => ({ status: 'ok' }));

    const r1 = await app.handle('http://localhost/v1/ping');
    expect(r1.status).toBe(200);
    expect(r1.headers.get('x-ratelimit-limit')).toBe('2');
    expect(r1.headers.get('x-ratelimit-remaining')).toBe('1');
    expect(r1.headers.get('x-ratelimit-reset')).toBeTruthy();

    const r2 = await app.handle('http://localhost/v1/ping');
    expect(r2.status).toBe(200);
    expect(r2.headers.get('x-ratelimit-remaining')).toBe('0');

    const r3 = await app.handle('http://localhost/v1/ping');
    expect(r3.status).toBe(429);
    expect(r3.headers.get('retry-after')).toBeTruthy();
    expect(await r3.json()).toEqual({
      code: ERROR_CODES.RATE_LIMITED,
      message: 'Too many requests',
    });

    // auth 端点使用严格配额（authMax=1）
    const a1 = await app.handle('http://localhost/v1/auth/sign-in/email', { method: 'POST' });
    expect(a1.status).toBe(200);
    expect(a1.headers.get('x-ratelimit-limit')).toBe('1');

    const a2 = await app.handle('http://localhost/v1/auth/sign-in/email', { method: 'POST' });
    expect(a2.status).toBe(429);

    // 严格认证限流仅覆盖凭证与发信接口，不误限只读会话查询
    expect(isAuthRateLimitPath('/v1/auth/sign-in/email')).toBe(true);
    expect(isAuthRateLimitPath('/v1/auth/request-password-reset')).toBe(true);
    expect(isAuthRateLimitPath('/v1/admin/auth/password')).toBe(true);
    expect(isAuthRateLimitPath('/v1/auth/get-session')).toBe(false);
    expect(isAuthRateLimitPath('/v1/auth/list-sessions')).toBe(false);
    expect(isAuthRateLimitPath('/v1/admin/auth/me')).toBe(false);

    // 健康检查豁免限流
    const health = await app.handle('http://localhost/livez');
    expect(health.status).toBe(200);
    expect(health.headers.get('x-ratelimit-limit')).toBeNull();
  });

  it('returns 503 when rate-limit store fails', async () => {
    const failingStore: RateLimitStore = {
      async consume() {
        throw new Error('redis down');
      },
    };
    const app = new Elysia()
      .use(requestIdPlugin)
      .use(createRateLimitPlugin({ enabled: true, store: failingStore }))
      .get('/v1/ping', () => ({ ok: true }));

    const res = await app.handle('http://localhost/v1/ping');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      message: 'Rate limit service unavailable',
    });
  });
});
