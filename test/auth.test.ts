import { afterEach, describe, expect, it } from 'bun:test';
import { createApp } from '@/app';
import { ERROR_CODES } from '@/constants';
import { isPgUniqueViolation } from '@/db/errors';
import { setUserPasswordAndRevoke } from '@/features/auth/service';
import { NotFoundError } from '@/lib/errors';
import { extractBearerToken, getClientIp } from '@/lib/request';
import { configureServices, resetServices } from '@/services';
import { createMemoryAuthStore, createMemoryMailer } from './helpers/memory-repos';

function extractToken(text: string): string {
  const match = /token:\s*([A-Za-z0-9_-]+)/iu.exec(text);
  if (!match?.[1]) {
    throw new Error(`No token found in email text: ${text}`);
  }
  return match[1];
}

function extractOtp(text: string): string {
  const match = /\(OTP\):\s*(\d{6})/iu.exec(text);
  if (!match?.[1]) {
    throw new Error(`No OTP found in email text: ${text}`);
  }
  return match[1];
}

describe('auth lifecycle', () => {
  afterEach(() => {
    resetServices();
  });

  it('handles sign-up, duplicate conflict, sign-in, refresh rotation, reuse detection, verify-email, and reset-password', async () => {
    const authStore = createMemoryAuthStore();
    const mailer = createMemoryMailer();
    configureServices({
      authRepo: authStore.repo,
      adminUsersLister: authStore.lister,
      mailer,
    });
    const app = createApp({
      rateLimitEnabled: false,
    });
    await app.modules;

    // 1. 注册
    const signUpRes = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'Password123!', name: 'Ada' }),
      }),
    );
    expect(signUpRes.status).toBe(201);
    const signUpData = (await signUpRes.json()) as {
      accessToken: string;
      refreshToken: string;
      tokenType: string;
      user: { id: string; email: string; role: string; passwordHash?: string };
    };
    expect(signUpData.tokenType).toBe('Bearer');
    expect(signUpData.user.role).toBe('user');
    expect(signUpData.user.passwordHash).toBeUndefined();
    expect(mailer.sent).toHaveLength(1);

    // 2. 重复邮箱 409
    const dupRes = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'Password123!', name: 'Ada' }),
      }),
    );
    expect(dupRes.status).toBe(409);

    // 3. 通过 6 位 OTP 验证邮箱后，同批链接 token 也立即失效
    const verifyToken = extractToken(mailer.sent[0]!.text);
    const verifyOtp = extractOtp(mailer.sent[0]!.text);
    const verifyRes = await app.handle(
      new Request('http://localhost/v1/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', otp: verifyOtp }),
      }),
    );
    expect(verifyRes.status).toBe(204);

    const siblingTokenRes = await app.handle(
      new Request('http://localhost/v1/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: verifyToken }),
      }),
    );
    expect(siblingTokenRes.status).toBe(401);

    // 3b. 获取当前会话 GET /v1/auth/get-session + RFC 6750 WWW-Authenticate 校验
    expect(extractBearerToken('Bearer abc')).toBe('abc');
    expect(extractBearerToken('bearer abc')).toBe('abc');
    expect(extractBearerToken('  Bearer   abc  ')).toBe('abc');
    expect(extractBearerToken('BearerXYZ')).toBeUndefined();
    expect(extractBearerToken('Basic abc')).toBeUndefined();
    expect(extractBearerToken('Bearer   ')).toBeUndefined();
    expect(extractBearerToken(null)).toBeUndefined();

    const missingBearerRes = await app.handle(
      new Request(`http://localhost/v1/auth/get-session?access_token=${encodeURIComponent(signUpData.accessToken)}`),
    );
    expect(missingBearerRes.status).toBe(401);
    expect(missingBearerRes.headers.get('www-authenticate')).toBe('Bearer');

    const invalidBearerRes = await app.handle(
      new Request('http://localhost/v1/auth/get-session', {
        headers: { authorization: 'Bearer invalid.jwt.token' },
      }),
    );
    expect(invalidBearerRes.status).toBe(401);
    expect(invalidBearerRes.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"');

    const sessionRes = await app.handle(
      new Request('http://localhost/v1/auth/get-session', {
        headers: { authorization: `Bearer ${signUpData.accessToken}` },
      }),
    );
    expect(sessionRes.status).toBe(200);
    expect(((await sessionRes.json()) as { user: { email: string } }).user.email).toBe('ada@example.com');

    // 4. 错误密码 401（表单认证不返回 Bearer challenge）
    const badLogin = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'WrongPassword!' }),
      }),
    );
    expect(badLogin.status).toBe(401);
    expect(badLogin.headers.get('www-authenticate')).toBeNull();

    // 5. 普通用户不能登录管理端
    const userOnAdmin = await app.handle(
      new Request('http://localhost/v1/admin/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'Password123!' }),
      }),
    );
    expect(userOnAdmin.status).toBe(403);

    // 6. 刷新令牌轮换
    const refreshRes = await app.handle(
      new Request('http://localhost/v1/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: signUpData.refreshToken }),
      }),
    );
    expect(refreshRes.status).toBe(200);
    const rotated = (await refreshRes.json()) as { accessToken: string; refreshToken: string };
    expect(rotated.refreshToken).not.toBe(signUpData.refreshToken);

    // 7. 复用已吊销的旧 refresh token → 401 并级联吊销全部会话
    const reuseRes = await app.handle(
      new Request('http://localhost/v1/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: signUpData.refreshToken }),
      }),
    );
    expect(reuseRes.status).toBe(401);
    expect((await reuseRes.json()) as { code: string }).toMatchObject({ code: ERROR_CODES.INVALID_TOKEN });

    const rotatedAfterReuse = await app.handle(
      new Request('http://localhost/v1/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: rotated.refreshToken }),
      }),
    );
    expect(rotatedAfterReuse.status).toBe(401);

    // 8. 改密校验（Zod 4 跨字段 refine: 相同密码拒绝 422）
    const samePwRes = await app.handle(
      new Request('http://localhost/v1/auth/change-password', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${rotated.accessToken}`,
        },
        body: JSON.stringify({ currentPassword: 'Password123!', newPassword: 'Password123!' }),
      }),
    );
    expect(samePwRes.status).toBe(422);

    // 9. 忘记密码 + 重置密码
    const forgotRes = await app.handle(
      new Request('http://localhost/v1/auth/forgot-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com' }),
      }),
    );
    expect(forgotRes.status).toBe(204);
    expect(mailer.sent).toHaveLength(2);

    const resetToken = extractToken(mailer.sent[1]!.text);
    const resetRes = await app.handle(
      new Request('http://localhost/v1/auth/reset-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: resetToken, newPassword: 'NewPassword456!' }),
      }),
    );
    expect(resetRes.status).toBe(204);

    // 新密码可登录
    const newLoginRes = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'NewPassword456!' }),
      }),
    );
    expect(newLoginRes.status).toBe(200);
  });

  it('prevents concurrent refresh rotation and double OTP consumption, and enforces TRUST_PROXY and 23505 detection', async () => {
    const authStore = createMemoryAuthStore();
    const mailer = createMemoryMailer();
    configureServices({
      authRepo: authStore.repo,
      adminUsersLister: authStore.lister,
      mailer,
    });
    const app = createApp({
      rateLimitEnabled: false,
    });
    await app.modules;

    const signUpRes = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'race@example.com', password: 'Password123!', name: 'Race User' }),
      }),
    );
    const { refreshToken } = (await signUpRes.json()) as { refreshToken: string };
    const otp = extractOtp(mailer.sent[0]!.text);

    // 并发 OTP 验证：仅允许 1 次 204，另 1 次返回 401
    const verifyResults = await Promise.all([
      app.handle(
        new Request('http://localhost/v1/auth/verify-email', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'race@example.com', otp }),
        }),
      ),
      app.handle(
        new Request('http://localhost/v1/auth/verify-email', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'race@example.com', otp }),
        }),
      ),
    ]);
    expect(verifyResults.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([204, 401]);

    // 并发 refresh 轮换：仅允许 1 次 200，另 1 次返回 401
    const refreshResults = await Promise.all([
      app.handle(
        new Request('http://localhost/v1/auth/refresh', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        }),
      ),
      app.handle(
        new Request('http://localhost/v1/auth/refresh', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        }),
      ),
    ]);
    expect(refreshResults.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([200, 401]);

    // 登录接口接受短密码格式校验（返回 401 而非 422），不锁定未来存量弱密码用户
    const shortPwSignIn = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'race@example.com', password: 'abc' }),
      }),
    );
    expect(shortPwSignIn.status).toBe(401);

    // getClientIp 在 TRUST_PROXY=false 时忽略伪造的 x-forwarded-for
    const spoofed = new Request('http://localhost/', { headers: { 'x-forwarded-for': '1.2.3.4' } });
    expect(getClientIp(spoofed, { requestIP: () => ({ address: '10.0.0.1' }) }, false)).toBe('10.0.0.1');
    expect(getClientIp(spoofed, { requestIP: () => ({ address: '10.0.0.1' }) }, true)).toBe('1.2.3.4');

    // PostgreSQL 23505 检测（直层与 cause 嵌套）
    expect(isPgUniqueViolation({ code: '23505' })).toBe(true);
    expect(isPgUniqueViolation({ cause: { code: '23505' } })).toBe(true);
    expect(isPgUniqueViolation({ code: '22P02' })).toBe(false);

    // 并发删除用户后执行 setUserPasswordAndRevoke 应抛出 NotFoundError（404）而非静默成功
    await expect(setUserPasswordAndRevoke('019572d4-a6c8-78b1-8cf0-281b94c032a1', 'NewPass123!')).rejects.toThrow(
      NotFoundError,
    );

    // refresh JOIN 命中被禁用用户时应吊销会话并返回 401
    const raceUser = await authStore.repo.findUserByEmail('race@example.com');
    const winningRes = refreshResults.find((r) => r.status === 200);
    const activeRefreshToken = winningRes
      ? ((await winningRes.json()) as { refreshToken: string }).refreshToken
      : undefined;
    expect(raceUser).toBeTruthy();
    expect(activeRefreshToken).toBeTruthy();
    if (raceUser) {
      await authStore.repo.updateUser(raceUser.id, { status: 'disabled' });
    }
    const disabledRefresh = await app.handle(
      new Request('http://localhost/v1/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: activeRefreshToken }),
      }),
    );
    expect(disabledRefresh.status).toBe(401);
  });
});
