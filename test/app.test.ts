import { describe, expect, it } from 'bun:test';
import { createApp } from '@/app';
import { ERROR_CODES } from '@/constants';

describe('app integration', () => {
  it('serves /, /livez, /readyz (200 & 503), and x-request-id', async () => {
    const okApp = createApp({
      rateLimitEnabled: false,
      health: {
        checkDatabase: async () => ({ ok: true, latencyMs: 1.2 }),
        checkRedis: async () => ({ ok: true, latencyMs: 0.8 }),
      },
    });
    await okApp.modules;

    const rootRes = await okApp.handle('http://localhost/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get('x-request-id')).toBeTruthy();
    expect(await rootRes.json()).toMatchObject({ apiVersion: 'v1', status: 'ok' });

    const liveRes = await okApp.handle('http://localhost/livez');
    expect(liveRes.status).toBe(200);
    expect(await liveRes.json()).toEqual({ status: 'ok' });

    const readyRes = await okApp.handle('http://localhost/readyz');
    expect(readyRes.status).toBe(200);
    expect(await readyRes.json()).toEqual({
      status: 'ok',
      checks: {
        database: { status: 'ok', latencyMs: 1.2 },
        redis: { status: 'ok', latencyMs: 0.8 },
      },
    });

    const downApp = createApp({
      rateLimitEnabled: false,
      health: {
        checkDatabase: async () => ({ ok: false, latencyMs: 2.0, error: 'down' }),
        checkRedis: async () => ({ ok: true, latencyMs: 0.5 }),
      },
    });
    await downApp.modules;

    const downRes = await downApp.handle('http://localhost/readyz');
    expect(downRes.status).toBe(503);
    expect(await downRes.json()).toEqual({
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      message: 'One or more dependencies are unavailable',
    });
  });

  it('exposes /openapi.json with bearerAuth and /docs Redoc UI', async () => {
    const app = createApp({ rateLimitEnabled: false });
    await app.modules;

    const specRes = await app.handle('http://localhost/openapi.json');
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as {
      openapi: string;
      components?: { securitySchemes?: Record<string, unknown> };
      paths?: Record<string, unknown>;
    };
    expect(spec.openapi).toMatch(/^3\.1/u);
    expect(spec.components?.securitySchemes?.bearerAuth).toBeDefined();
    expect(spec.paths?.['/livez']).toBeDefined();
    expect(spec.paths?.['/readyz']).toBeDefined();

    const docsRes = await app.handle('http://localhost/docs');
    expect(docsRes.status).toBe(200);
    expect(docsRes.headers.get('content-type')).toContain('text/html');
    const html = await docsRes.text();
    expect(html).toContain('<redoc spec-url="/openapi.json"></redoc>');
    expect(html).toContain(
      '<script type="module" src="https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js"></script>',
    );
  });

  it('rejects oversized non-multipart payloads with 413', async () => {
    const app = createApp({ rateLimitEnabled: false });
    await app.modules;

    const res = await app.handle(
      new Request('http://localhost/v1/anything', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(2 * 1024 * 1024),
        },
        body: '{}',
      }),
    );

    expect(res.status).toBe(413);
    expect((await res.json()) as { code: string }).toMatchObject({ code: ERROR_CODES.REQUEST_TOO_LARGE });
  });
});
