import { describe, expect, it } from 'bun:test';
import { loadEnv } from '@/config/env';

describe('loadEnv', () => {
  it('applies safe development defaults when env is empty', () => {
    const parsed = loadEnv({});
    expect(parsed.NODE_ENV).toBe('development');
    expect(parsed.PORT).toBe(3151);
    expect(parsed.BODY_MAX_BYTES).toBe(1024 * 1024);
    expect(parsed.AUTO_MIGRATE).toBe(false);
    expect(parsed.OPENAPI_DOCS_ENABLED).toBe(true);
    expect(parsed.S3_ENDPOINT).toBe('http://localhost:3900');
    expect(parsed.S3_REGION).toBe('garage');
    expect(parsed.S3_VIRTUAL_HOSTED_STYLE).toBe(false);
    expect(parsed.MAIL_DRIVER).toBe('smtp');
    expect(parsed.SMTP_HOST).toBe('127.0.0.1');
    expect(parsed.SMTP_PORT).toBe(1025);
  });

  it('defaults MAIL_DRIVER to resend in production', () => {
    const parsed = loadEnv({
      NODE_ENV: 'production',
      DB_URL: 'postgres://u:p@db:5432/app',
      REDIS_URL: 'redis://valkey:6379',
      JWT_ACCESS_SECRET: 'a-very-long-production-secret-key-123456',
    });
    expect(parsed.MAIL_DRIVER).toBe('resend');
    expect(parsed.S3_VIRTUAL_HOSTED_STYLE).toBe(false);
  });

  it('parses boolean and integer overrides', () => {
    const parsed = loadEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      DB_URL: 'postgres://u:p@db:5432/app',
      REDIS_URL: 'redis://redis:6379',
      JWT_ACCESS_SECRET: 'a-very-long-production-secret-key-123456',
      TRUST_PROXY: '1',
      OPENAPI_DOCS_ENABLED: 'false',
      AUTO_MIGRATE: 'true',
    });

    expect(parsed.NODE_ENV).toBe('production');
    expect(parsed.PORT).toBe(8080);
    expect(parsed.TRUST_PROXY).toBe(true);
    expect(parsed.OPENAPI_DOCS_ENABLED).toBe(false);
    expect(parsed.AUTO_MIGRATE).toBe(true);
  });

  it('fails in production when required secrets are missing', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow(/Invalid environment configuration/u);
  });

  it('allows AOT build capture under NODE_ENV=production without baking secrets while keeping prod defaults', () => {
    const parsed = loadEnv({ NODE_ENV: 'production' }, { inAot: true });
    expect(parsed.NODE_ENV).toBe('production');
    expect(parsed.OPENAPI_DOCS_ENABLED).toBe(false);
    expect(parsed.MAIL_DRIVER).toBe('resend');
    expect(parsed.CORS_ORIGINS).toBe('');
    expect(parsed.DB_URL).toContain('postgres://');
  });

  it('fails in production when JWT_ACCESS_SECRET is shorter than 32 chars', () => {
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        DB_URL: 'postgres://u:p@db:5432/app',
        REDIS_URL: 'redis://redis:6379',
        JWT_ACCESS_SECRET: 'short-secret-12345',
      }),
    ).toThrow(/at least 32 characters/u);
  });

  it('rejects invalid boolean, integer, or URL values', () => {
    expect(() => loadEnv({ TRUST_PROXY: 'maybe' })).toThrow(/Invalid boolean/u);
    expect(() => loadEnv({ PORT: 'abc' })).toThrow(/Invalid integer/u);
    expect(() => loadEnv({ APP_URL: 'not-a-url' })).toThrow(/valid URL/u);
    expect(() => loadEnv({ APP_URL: 'javascript:alert(1)' })).toThrow(/http or https/u);
    expect(() => loadEnv({ APP_URL: 'ftp://example.com' })).toThrow(/http or https/u);
  });
});
