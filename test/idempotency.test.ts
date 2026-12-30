import { describe, expect, it } from 'bun:test';
import { Elysia } from 'elysia';
import { ERROR_CODES } from '@/constants';
import { filterReplayableHeaders, type IdempotencyStore, type StoredIdempotentResponse } from '@/lib/idempotency';
import { createIdempotencyPlugin } from '@/plugins/idempotency';
import { requestIdPlugin } from '@/plugins/request-id';

function createMemoryIdempotencyStore(): IdempotencyStore & {
  locks: Map<string, string>;
  entries: Map<string, StoredIdempotentResponse>;
} {
  const locks = new Map<string, string>();
  const entries = new Map<string, StoredIdempotentResponse>();

  return {
    locks,
    entries,
    async get(key) {
      return entries.get(key) ?? null;
    },
    async acquireLock(lockKey, _ttlMs, ownerToken) {
      if (locks.has(lockKey)) {
        return false;
      }
      locks.set(lockKey, ownerToken);
      return true;
    },
    async releaseLock(lockKey, ownerToken) {
      if (locks.get(lockKey) === ownerToken) {
        locks.delete(lockKey);
      }
    },
    async set(key, value) {
      entries.set(key, value);
    },
  };
}

const VALID_KEY = '019572d4-a6c8-78b1-8cf0-281b94c032a1';

describe('idempotency plugin', () => {
  it('strips non-replayable headers', () => {
    const headers = new Headers({
      'content-type': 'application/json',
      'set-cookie': 'sid=abc',
      'access-control-allow-origin': '*',
      'x-ratelimit-remaining': '5',
      'x-request-id': 'req-1',
      'server-timing': 'total;dur=1',
      'x-custom': 'keep',
    });
    expect(filterReplayableHeaders(headers)).toEqual({
      'content-type': 'application/json',
      'x-custom': 'keep',
    });
  });

  it('replays cached response for repeated key and rejects malformed key', async () => {
    const store = createMemoryIdempotencyStore();
    let count = 0;

    const app = new Elysia()
      .use(requestIdPlugin)
      .use(createIdempotencyPlugin({ store, resolveScope: () => 'u1' }))
      .post('/v1/orders', ({ status }) => {
        count += 1;
        return status(201, { orderNo: `ORD-${count}` });
      })
      .post('/v1/auth/sign-in/email', () => ({ ok: true }));

    // 非 36 字符 UUID 拒绝 400
    const bad = await app.handle(
      new Request('http://localhost/v1/orders', {
        method: 'POST',
        headers: { 'idempotency-key': 'bad-key' },
      }),
    );
    expect(bad.status).toBe(400);

    // 首次执行并写入缓存
    const first = await app.handle(
      new Request('http://localhost/v1/orders', {
        method: 'POST',
        headers: { 'idempotency-key': VALID_KEY },
      }),
    );
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ orderNo: 'ORD-1' });
    // 异步 afterResponse 写入完成
    await new Promise((resolve) => setTimeout(resolve, 10));

    // 二次提交命中回放，不重复执行 handler
    const second = await app.handle(
      new Request('http://localhost/v1/orders', {
        method: 'POST',
        headers: { 'idempotency-key': VALID_KEY },
      }),
    );
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual({ orderNo: 'ORD-1' });
    expect(count).toBe(1);

    // auth 端点排除幂等拦截
    const authRes = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'idempotency-key': 'bad-key' },
      }),
    );
    expect(authRes.status).toBe(200);
  });

  it('returns 409 CONFLICT when lock is already held and 503 when store throws', async () => {
    const busyStore: IdempotencyStore = {
      async get() {
        return null;
      },
      async acquireLock() {
        return false;
      },
      async releaseLock() {},
      async set() {},
    };
    const busyApp = new Elysia()
      .use(requestIdPlugin)
      .use(createIdempotencyPlugin({ store: busyStore, resolveScope: () => 'u1' }))
      .post('/v1/orders', () => ({ ok: true }));

    const r409 = await busyApp.handle(
      new Request('http://localhost/v1/orders', {
        method: 'POST',
        headers: { 'idempotency-key': VALID_KEY },
      }),
    );
    expect(r409.status).toBe(409);
    expect(r409.headers.get('retry-after')).toBe('1');
    expect((await r409.json()) as { code: string }).toMatchObject({ code: ERROR_CODES.CONFLICT });

    const downStore: IdempotencyStore = {
      async get() {
        throw new Error('redis unavailable');
      },
      async acquireLock() {
        return false;
      },
      async releaseLock() {},
      async set() {},
    };
    const downApp = new Elysia()
      .use(requestIdPlugin)
      .use(createIdempotencyPlugin({ store: downStore, resolveScope: () => 'u1' }))
      .post('/v1/orders', () => ({ ok: true }));

    const r503 = await downApp.handle(
      new Request('http://localhost/v1/orders', {
        method: 'POST',
        headers: { 'idempotency-key': VALID_KEY },
      }),
    );
    expect(r503.status).toBe(503);
    expect((await r503.json()) as { code: string }).toMatchObject({ code: ERROR_CODES.SERVICE_UNAVAILABLE });
  });

  it('replays 204 responses with null body, enforces owner-token unlock, and honors trustProxy + case-insensitive Bearer', async () => {
    const store = createMemoryIdempotencyStore();
    let deleteCount = 0;

    const app = new Elysia()
      .use(requestIdPlugin)
      .use(createIdempotencyPlugin({ store, trustProxy: false }))
      .delete('/v1/items/1', ({ status }) => {
        deleteCount += 1;
        return status(204);
      });

    const first = await app.handle(
      new Request('http://localhost/v1/items/1', {
        method: 'DELETE',
        headers: {
          'idempotency-key': VALID_KEY,
          authorization: 'bearer token-abc',
          'x-forwarded-for': '1.2.3.4',
        },
      }),
    );
    expect(first.status).toBe(204);

    // 同一 bearer token（大小写不同）命中 204 回放，不抛 null-body TypeError
    const second = await app.handle(
      new Request('http://localhost/v1/items/1', {
        method: 'DELETE',
        headers: {
          'idempotency-key': VALID_KEY,
          authorization: 'Bearer token-abc',
          'x-forwarded-for': '9.9.9.9',
        },
      }),
    );
    expect(second.status).toBe(204);
    expect(deleteCount).toBe(1);

    // 匿名请求在 trustProxy=false 下修改伪造的 x-forwarded-for 仍共享相同 anon scope
    const anon1 = await app.handle(
      new Request('http://localhost/v1/items/1', {
        method: 'DELETE',
        headers: { 'idempotency-key': VALID_KEY, 'x-forwarded-for': '1.1.1.1' },
      }),
    );
    const anon2 = await app.handle(
      new Request('http://localhost/v1/items/1', {
        method: 'DELETE',
        headers: { 'idempotency-key': VALID_KEY, 'x-forwarded-for': '2.2.2.2' },
      }),
    );
    expect(anon1.status).toBe(204);
    expect(anon2.status).toBe(204);
    expect(deleteCount).toBe(2);

    // ownerToken 不匹配时不可释放他人锁
    await store.acquireLock('shared-lock', 1000, 'owner-a');
    await store.releaseLock('shared-lock', 'owner-b');
    expect(store.locks.get('shared-lock')).toBe('owner-a');
    await store.releaseLock('shared-lock', 'owner-a');
    expect(store.locks.has('shared-lock')).toBe(false);
  });

  it('releases lock immediately on handler error and separates cache by query/body fingerprint', async () => {
    const store = createMemoryIdempotencyStore();
    let calls = 0;
    const app = new Elysia()
      .use(requestIdPlugin)
      .use(createIdempotencyPlugin({ store, resolveScope: () => 'u1' }))
      .post('/v1/orders', ({ body }) => {
        calls += 1;
        if (calls === 1) {
          throw new Error('transient');
        }
        return { calls, body };
      });

    const failed = await app.handle(
      new Request('http://localhost/v1/orders', {
        method: 'POST',
        headers: { 'idempotency-key': VALID_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ sku: 'A' }),
      }),
    );
    expect(failed.status).toBe(500);
    expect(store.locks.size).toBe(0);

    // 相同 key + body 重试不再返回 409
    const retried = await app.handle(
      new Request('http://localhost/v1/orders', {
        method: 'POST',
        headers: { 'idempotency-key': VALID_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ sku: 'A' }),
      }),
    );
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual({ calls: 2, body: { sku: 'A' } });

    // 相同 key 但不同 body 不应误回放旧响应
    const different = await app.handle(
      new Request('http://localhost/v1/orders', {
        method: 'POST',
        headers: { 'idempotency-key': VALID_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ sku: 'B' }),
      }),
    );
    expect(different.status).toBe(200);
    expect(await different.json()).toEqual({ calls: 3, body: { sku: 'B' } });
  });
});
