import { describe, expect, it } from 'bun:test';
import { createCache, createVersionedCache } from '@/lib/cache';

describe('cache (Bun.RedisClient)', () => {
  it('coalesces concurrent in-flight loads and prevents stale backfill after invalidate', async () => {
    const cache = createCache({ namespace: 'test-singleflight', defaultTtlSeconds: 60 });
    let calls = 0;

    const results = await Promise.all([
      cache.remember('k1', async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { v: 1 };
      }),
      cache.remember('k1', async () => {
        calls += 1;
        return { v: 2 };
      }),
    ]);

    expect(calls).toBe(1);
    expect(results).toEqual([{ v: 1 }, { v: 1 }]);

    // 命中缓存
    const cached = await cache.remember('k1', async () => {
      calls += 1;
      return { v: 3 };
    });
    expect(calls).toBe(1);
    expect(cached).toEqual({ v: 1 });

    // 失效后重新加载
    await cache.invalidate('k1');
    const reloaded = await cache.remember('k1', async () => {
      calls += 1;
      return { v: 4 };
    });
    expect(calls).toBe(2);
    expect(reloaded).toEqual({ v: 4 });
  });

  it('invalidates versioned caches in O(1) via bumpVersion', async () => {
    const listCache = createVersionedCache({ namespace: 'test-versioned', defaultTtlSeconds: 60 });
    let calls = 0;

    const first = await listCache.remember('page:1', async () => {
      calls += 1;
      return ['a'];
    });
    const second = await listCache.remember('page:1', async () => {
      calls += 1;
      return ['b'];
    });
    expect(first).toEqual(['a']);
    expect(second).toEqual(['a']);
    expect(calls).toBe(1);

    await listCache.bumpVersion();
    const third = await listCache.remember('page:1', async () => {
      calls += 1;
      return ['c'];
    });
    expect(third).toEqual(['c']);
    expect(calls).toBe(2);
  });
});
