import { describe, expect, it } from 'bun:test';
import { Elysia, t } from 'elysia';
import { z } from 'zod';
import { createApp } from '@/app';
import { ERROR_CODES } from '@/constants';
import { ConflictError, formatValidationErrors } from '@/lib/errors';
import { errorHandlerPlugin } from '@/plugins/error-handler';
import { requestIdPlugin } from '@/plugins/request-id';

function buildTestApp() {
  return new Elysia({ normalize: false })
    .use(requestIdPlugin)
    .use(errorHandlerPlugin)
    .post(
      '/validate',
      {
        body: t.Object(
          {
            email: t.String({ format: 'email' }),
            name: t.String({ minLength: 2 }),
          },
          { additionalProperties: false },
        ),
      },
      ({ body }): unknown => body,
    )
    .post(
      '/validate-zod',
      {
        body: z
          .strictObject({
            password: z.string().min(8),
            confirmPassword: z.string().min(8),
          })
          .refine((data) => data.password === data.confirmPassword, {
            path: ['confirmPassword'],
            error: 'Passwords must match',
          }),
      },
      ({ body }) => ({ matched: body.password === body.confirmPassword }),
    )
    .get('/conflict', () => {
      throw new ConflictError('Email already exists');
    })
    .get('/boom', () => {
      throw new Error('sensitive db password leak');
    })
    .get(
      '/bad-response',
      {
        response: t.Object({ id: t.String() }),
      },
      () => ({ id: 123 }) as unknown as { id: string },
    );
}

describe('error handling', () => {
  it('formats nested validation issues without leaking submitted values', () => {
    const formatted = formatValidationErrors({
      all: [
        { path: '/users/0/email', message: 'Expected email format', value: 'secret@bad' },
        { path: 'authorization.role', message: 'Invalid role' },
        { path: [{ key: 'items' }, 2, 'sku'], message: 'Invalid SKU' },
        { path: '', message: 'Object required' },
      ],
    });

    expect(formatted).toEqual({
      'users.0.email': ['Expected email format'],
      'authorization.role': ['Invalid role'],
      'items.2.sku': ['Invalid SKU'],
      root: ['Object required'],
    });
    expect(JSON.stringify(formatted)).not.toContain('secret@bad');
  });

  it('returns 422 VALIDATION_FAILED envelope for invalid request body', async () => {
    const app = buildTestApp();
    const res = await app.handle(
      new Request('http://localhost/validate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email', name: 'x' }),
      }),
    );

    expect(res.status).toBe(422);
    expect(res.headers.get('x-request-id')).toBeTruthy();
    const body = (await res.json()) as { code: string; message: string; errors: Record<string, string[]> };
    expect(body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(body.message).toBe('Validation failed');
    expect(body.errors.email).toBeDefined();
    expect(body.errors.name).toBeDefined();
    expect(JSON.stringify(body)).not.toContain('not-an-email');
  });

  it('returns 400 BAD_REQUEST on malformed JSON', async () => {
    const app = buildTestApp();
    const res = await app.handle(
      new Request('http://localhost/validate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{invalid-json',
      }),
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe(ERROR_CODES.BAD_REQUEST);
  });

  it('maps AppError and NotFound to flat API.md error structure', async () => {
    const app = buildTestApp();

    const conflictRes = await app.handle('http://localhost/conflict');
    expect(conflictRes.status).toBe(409);
    expect(await conflictRes.json()).toEqual({
      code: ERROR_CODES.CONFLICT,
      message: 'Email already exists',
    });

    const notFoundRes = await app.handle('http://localhost/does-not-exist');
    expect(notFoundRes.status).toBe(404);
    expect(await notFoundRes.json()).toEqual({
      code: ERROR_CODES.NOT_FOUND,
      message: 'Resource not found',
    });
  });

  it('hides internal details on response validation failure (500)', async () => {
    const app = buildTestApp();
    const res = await app.handle('http://localhost/bad-response');

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      code: ERROR_CODES.INTERNAL_SERVER_ERROR,
      message: 'An unexpected error occurred',
    });
  });

  it('rejects unknown fields with 422 for TypeBox strict objects under normalize: false', async () => {
    const app = buildTestApp();
    const res = await app.handle(
      new Request('http://localhost/validate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', name: 'Ada', typoField: 1 }),
      }),
    );

    expect(res.status).toBe(422);
    const body = (await res.json()) as { code: string; errors: Record<string, string[]> };
    expect(body.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(Object.keys(body.errors).length).toBeGreaterThan(0);
  });

  it('validates Zod 4 strictObject and cross-field refine and emits OpenAPI schema', async () => {
    const app = buildTestApp();

    const extraRes = await app.handle(
      new Request('http://localhost/validate-zod', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'password123', confirmPassword: 'password123', extra: true }),
      }),
    );
    expect(extraRes.status).toBe(422);

    const mismatchRes = await app.handle(
      new Request('http://localhost/validate-zod', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'password123', confirmPassword: 'password456' }),
      }),
    );
    expect(mismatchRes.status).toBe(422);
    const mismatchBody = (await mismatchRes.json()) as { code: string; errors: Record<string, string[]> };
    expect(mismatchBody.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(mismatchBody.errors.confirmPassword).toEqual(['Passwords must match']);
    expect(JSON.stringify(mismatchBody)).not.toContain('password123');

    const okRes = await app.handle(
      new Request('http://localhost/validate-zod', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'password123', confirmPassword: 'password123' }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ matched: true });

    // 验证 root app 的 mapJsonSchema: { zod: z.toJSONSchema } 能输出 OpenAPI 3.1 JSON Schema
    const docApp = createApp({ rateLimitEnabled: false }).post(
      '/v1/zod-check',
      {
        body: z.strictObject({
          code: z.string().min(4),
        }),
      },
      ({ body }): unknown => body,
    );
    await docApp.modules;
    const specRes = await docApp.handle('http://localhost/openapi.json');
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as {
      paths?: Record<
        string,
        {
          post?: {
            requestBody?: { content?: { 'application/json'?: { schema?: { properties?: Record<string, unknown> } } } };
          };
        }
      >;
    };
    expect(
      spec.paths?.['/v1/zod-check']?.post?.requestBody?.content?.['application/json']?.schema?.properties?.code,
    ).toBeDefined();
  });
});
