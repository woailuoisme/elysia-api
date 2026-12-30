import { describe, expect, it, mock } from 'bun:test';
import {
  createAdminAccount,
  parseAdminRole,
  validateAdminEmail,
  validateAdminInput,
  validateAdminName,
  validateAdminPassword,
} from '@/lib/admin-account';
import { parseSeedCount } from '@/lib/cli-commands';
import { ConflictError } from '@/lib/errors';
import { registerShutdownHandlers } from '@/lib/shutdown';
import { createMemoryAuthStore } from './helpers/memory-repos';

describe('admin account & CLI validation', () => {
  it('parses seed count and admin role strictly', () => {
    expect(parseSeedCount(undefined)).toBe(0);
    expect(parseSeedCount('10')).toBe(10);
    expect(() => parseSeedCount('-1')).toThrow();
    expect(parseAdminRole(undefined)).toBe('admin');
    expect(parseAdminRole('superadmin')).toBe('superadmin');
    expect(() => parseAdminRole('user')).toThrow();
  });

  it('reuses TypeBox field validators for CLI prompts and rejects invalid input before DB access', async () => {
    expect(validateAdminEmail('bad')).toBeDefined();
    expect(validateAdminEmail(' Admin@Example.com ')).toBeUndefined();
    expect(validateAdminName('   ')).toBeDefined();
    expect(validateAdminName('a'.repeat(101))).toBe('Display name must be at most 100 characters');
    expect(validateAdminName('Admin')).toBeUndefined();
    expect(validateAdminPassword('short')).toBeDefined();
    expect(validateAdminPassword('        ')).toBeDefined();
    expect(validateAdminPassword('password123')).toBeUndefined();
    expect(() => validateAdminInput({ email: 'bad', name: 'A', password: 'password123' })).toThrow();

    await expect(createAdminAccount({ email: 'bad', name: 'A', password: 'password123' })).rejects.toThrow(
      'Enter a valid email address',
    );
  });

  it('creates admin atomically and handles unique conflicts cleanly', async () => {
    const authStore = createMemoryAuthStore();
    const created = await createAdminAccount(
      { email: ' Admin@Example.com ', name: ' Admin ', password: 'password123', role: 'admin' },
      authStore.repo,
    );
    expect(created.created).toBe(true);
    expect(created.input.email).toBe('admin@example.com');
    expect(created.input.name).toBe('Admin');
    expect(created.input.role).toBe('admin');

    // 模拟并发唯一索引冲突（23505 -> ConflictError），验证返回 { created: false }
    authStore.repo.createUserWithCredential = mock(async () => {
      throw new ConflictError('An account with this email already exists');
    });
    const duplicate = await createAdminAccount(
      { email: 'admin@example.com', name: 'Admin', password: 'password123', role: 'admin' },
      authStore.repo,
    );
    expect(duplicate.created).toBe(false);
  });

  it('runs shutdown cleanup at most once across concurrent calls', async () => {
    let calls = 0;
    const controller = registerShutdownHandlers('Test', async () => {
      calls += 1;
      await Bun.sleep(10);
    });
    try {
      await Promise.all([controller.runCleanup(), controller.runCleanup()]);
      expect(calls).toBe(1);
    } finally {
      controller.dispose();
    }
  });
});
