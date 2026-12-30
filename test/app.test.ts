import { describe, expect, it } from 'bun:test';
import { createApp } from '@/app';
import { ERROR_CODES, isObservabilityExempt } from '@/constants';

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

  it('handles GET/HEAD /favicon.ico with 204 and scopes observability exemptions precisely', async () => {
    const app = createApp({ rateLimitEnabled: false });
    await app.modules;

    const responses = await Promise.all(
      (['GET', 'HEAD'] as const).map(async (method) => {
        const res = await app.handle(new Request('http://localhost/favicon.ico', { method }));
        return {
          status: res.status,
          cacheControl: res.headers.get('cache-control'),
          requestId: res.headers.get('x-request-id'),
          body: await res.text(),
        };
      }),
    );
    for (const res of responses) {
      expect(res.status).toBe(204);
      expect(res.cacheControl).toBe('public, max-age=86400');
      expect(res.requestId).toBeTruthy();
      expect(res.body).toBe('');
    }

    const postRes = await app.handle(new Request('http://localhost/favicon.ico', { method: 'POST' }));
    expect(postRes.status).toBe(404);

    expect(isObservabilityExempt(new Request('http://localhost/livez'), 200)).toBe(true);
    expect(isObservabilityExempt(new Request('http://localhost/favicon.ico'), 204)).toBe(true);
    expect(isObservabilityExempt(new Request('http://localhost/favicon.ico', { method: 'HEAD' }), 204)).toBe(true);
    expect(isObservabilityExempt(new Request('http://localhost/favicon.ico'), 500)).toBe(false);
    expect(isObservabilityExempt(new Request('http://localhost/favicon.ico', { method: 'POST' }), 404)).toBe(false);
    expect(isObservabilityExempt(new Request('http://localhost/missing'), 404)).toBe(false);
  });

  it('exposes /openapi.json with bearerAuth and /docs Redoc UI', async () => {
    const app = createApp({ rateLimitEnabled: false });
    await app.modules;

    const specRes = await app.handle('http://localhost/openapi.json');
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as {
      openapi: string;
      info: { title: string; description: string };
      tags: Array<{ name: string; description: string }>;
      'x-tagGroups': Array<{ name: string; tags: string[] }>;
      components?: {
        securitySchemes?: Record<string, { description?: string }>;
        schemas?: Record<string, unknown>;
      };
      paths?: Record<string, Record<string, Record<string, unknown>>>;
    };
    expect(spec.openapi).toMatch(/^3\.1/u);
    expect(spec.info.title).toBe('API');
    expect(spec.info.description).toContain('## 鉴权');
    expect(spec.info.description).toContain('PATCH');
    expect(spec['x-tagGroups'].map((g) => g.name)).toEqual(['客户端', '管理端']);
    expect(spec.components?.securitySchemes?.bearerAuth?.description).toBeTruthy();
    expect(spec.components?.schemas?.ErrorResponse).toBeUndefined();
    expect(spec.components?.schemas?.ValidationErrorResponse).toBeUndefined();
    expect(spec.paths?.['/']).toBeUndefined();
    expect(spec.paths?.['/livez']).toBeUndefined();
    expect(spec.paths?.['/readyz']).toBeUndefined();
    expect(spec.paths?.['/favicon.ico']).toBeUndefined();
    expect(spec.paths?.['/v1/users/me']?.get?.security).toEqual([{ bearerAuth: [] }]);
    expect(spec.paths?.['/v1/admin/auth/me']?.get?.security).toEqual([{ bearerAuth: [] }]);
    expect(spec.paths?.['/v1/admin/users']?.get?.security).toEqual([{ bearerAuth: [] }]);

    // 校验全部暴露端点仅展示 2xx 成功响应（/readyz 已 hide: true 不在文档中），且枚举补齐 type: "string"
    for (const pathItem of Object.values(spec.paths ?? {})) {
      for (const operation of Object.values(pathItem)) {
        const statuses = Object.keys(operation.responses ?? {});
        expect(statuses.length).toBeGreaterThan(0);
        expect(statuses.every((code) => /^2\d{2}$/u.test(code))).toBe(true);
      }
    }

    const meGetResponses = spec.paths?.['/v1/users/me']?.get?.responses as Record<
      string,
      {
        description?: string;
        content?: { 'application/json'?: { schema?: { properties?: Record<string, Record<string, unknown>> } } };
      }
    >;
    expect(meGetResponses['200']?.description).toBe('获取成功');
    expect(meGetResponses['401']).toBeUndefined();
    expect(meGetResponses['200']?.content?.['application/json']?.schema?.properties?.role).toMatchObject({
      type: 'string',
      enum: ['user', 'admin', 'superadmin'],
    });
    expect(spec.info.description).toContain('/v1/admin/auth/sign-in/email');
    expect(spec.info.description).toContain('Retry-After');

    // JSON 端点仅保留 application/json
    const mePatchBody = spec.paths?.['/v1/users/me']?.patch?.requestBody as { content?: Record<string, unknown> };
    expect(Object.keys(mePatchBody.content ?? {})).toEqual(['application/json']);

    const adminUsersParams = spec.paths?.['/v1/admin/users']?.get?.parameters as Array<{ name: string }>;
    expect(adminUsersParams.some((p) => p.name === 'filter[role]')).toBe(true);
    expect(adminUsersParams.some((p) => p.name === 'pageSize')).toBe(true);

    const docsRes = await app.handle('http://localhost/docs');
    expect(docsRes.status).toBe(200);
    expect(docsRes.headers.get('content-type')).toContain('text/html');
    const html = await docsRes.text();
    expect(html).toContain('<html lang="zh-CN">');
    expect(html).toContain('spec-url="/openapi.json"');
    expect(html).toContain('hide-schema-pattern');
    expect(html).toContain('hide-properties-prefix');
    expect(html).toContain('sort-required-props-first');
    expect(html).toContain('json-samples-expand-level="2"');
    expect(html).toContain('max-displayed-enum-values="5"');
    expect(html).toContain(
      '<script type="module" src="https://cdn.redoc.ly/redoc/v3.x/bundles/redoc.standalone.js"></script>',
    );
    expect(html).toContain('.menu-content a[href="https://redocly.com/redoc/"]');
    expect(html).toContain('.menu-content :has(> a[href="https://redocly.com/redoc/"])');
  });

  it('rejects oversized payloads including chunked streams and multipart with 413', async () => {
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

    const nonUploadMultipart = await app.handle(
      new Request('http://localhost/v1/anything', {
        method: 'POST',
        headers: {
          'content-type': 'multipart/form-data; boundary=test',
          'content-length': String(2 * 1024 * 1024),
        },
        body: '{}',
      }),
    );
    expect(nonUploadMultipart.status).toBe(413);

    const chunkedStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
        controller.close();
      },
    });
    const chunkedRes = await app.handle(
      new Request('http://localhost/v1/anything', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: chunkedStream,
      }),
    );
    expect(chunkedRes.status).toBe(413);

    // 伪造偏小的 content-length 仍须被流计数拦截返回 413
    const spoofedLengthRes = await app.handle(
      new Request('http://localhost/v1/anything', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': '10' },
        body: new Uint8Array(1024 * 1024 + 1),
      }),
    );
    expect(spoofedLengthRes.status).toBe(413);
  });
});
