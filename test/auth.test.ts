import { afterEach, describe, expect, it } from 'bun:test';
import { jwt } from '@elysia/jwt';
import { Elysia } from 'elysia';
import { createApp } from '@/app';
import { env } from '@/config/env';
import { ERROR_CODES } from '@/constants';
import { isPgUniqueViolation } from '@/db/errors';
import { setUserPasswordAndRevoke } from '@/features/shared/auth/service';
import { NotFoundError } from '@/lib/errors';
import { createMemoryOtpGuard } from '@/lib/otp-guard';
import { extractBearerToken, getClientIp } from '@/lib/request';
import { configureServices, resetServices } from '@/services';
import { createMemoryAuthStore, createMemoryMailer } from './helpers/memory-repos';

function extractToken(text: string): string {
  const match = /验证令牌[：:]\s*([A-Za-z0-9_-]+)/u.exec(text);
  if (!match?.[1]) {
    throw new Error(`No token found in email text: ${text}`);
  }
  return match[1];
}

function extractOtp(text: string): string {
  const match = /验证码（OTP）\s*(\d{6})/u.exec(text);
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
      otpGuard: createMemoryOtpGuard(),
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
    expect(extractBearerToken('Bearer a b')).toBeUndefined();
    expect(extractBearerToken('Bearer abc$def')).toBeUndefined();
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
      new Request('http://localhost/v1/auth/refresh-token', {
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
      new Request('http://localhost/v1/auth/refresh-token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: signUpData.refreshToken }),
      }),
    );
    expect(reuseRes.status).toBe(401);
    expect((await reuseRes.json()) as { code: string }).toMatchObject({ code: ERROR_CODES.INVALID_TOKEN });

    const rotatedAfterReuse = await app.handle(
      new Request('http://localhost/v1/auth/refresh-token', {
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
      new Request('http://localhost/v1/auth/request-password-reset', {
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
      otpGuard: createMemoryOtpGuard(),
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
        new Request('http://localhost/v1/auth/refresh-token', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        }),
      ),
      app.handle(
        new Request('http://localhost/v1/auth/refresh-token', {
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

    // PostgreSQL 23505 检测（Bun.SQL errno，直层与 cause 嵌套，含约束名匹配）
    expect(isPgUniqueViolation({ errno: '23505' })).toBe(true);
    expect(isPgUniqueViolation({ cause: { errno: '23505' } })).toBe(true);
    expect(isPgUniqueViolation({ cause: { errno: '23505', constraint: 'user_email_key' } }, 'user_email_key')).toBe(
      true,
    );
    expect(isPgUniqueViolation({ cause: { errno: '23505', constraint: 'other_key' } }, 'user_email_key')).toBe(false);
    expect(isPgUniqueViolation({ errno: '22P02' })).toBe(false);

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
      new Request('http://localhost/v1/auth/refresh-token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: activeRefreshToken }),
      }),
    );
    expect(disabledRefresh.status).toBe(401);
  });

  it('supports Better Auth session management, send-verification-email, update-user, change-email, and delete-user', async () => {
    const authStore = createMemoryAuthStore();
    const mailer = createMemoryMailer();
    configureServices({
      authRepo: authStore.repo,
      adminUsersLister: authStore.lister,
      mailer,
      otpGuard: createMemoryOtpGuard(),
    });
    const app = createApp({
      rateLimitEnabled: false,
    });
    await app.modules;

    // 1. 注册两个账号
    const adaSignUp = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Device-A' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'Password123!', name: 'Ada' }),
      }),
    );
    expect(adaSignUp.status).toBe(201);
    const adaSessionA = (await adaSignUp.json()) as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; image: string | null };
    };
    expect(adaSessionA.user.image).toBeNull();

    // 未验证邮箱调用 send-verification-email 会再次发信；未知邮箱静默 204
    const resendRes = await app.handle(
      new Request('http://localhost/v1/auth/send-verification-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com' }),
      }),
    );
    expect(resendRes.status).toBe(204);
    expect(mailer.sent).toHaveLength(2);

    const unknownResend = await app.handle(
      new Request('http://localhost/v1/auth/send-verification-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'missing@example.com' }),
      }),
    );
    expect(unknownResend.status).toBe(204);
    expect(mailer.sent).toHaveLength(2);

    // 验证 Ada 邮箱后再次 send-verification-email 不再发信
    const verifyAda = await app.handle(
      new Request('http://localhost/v1/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: extractToken(mailer.sent[1]!.text) }),
      }),
    );
    expect(verifyAda.status).toBe(204);

    const resendAfterVerify = await app.handle(
      new Request('http://localhost/v1/auth/send-verification-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com' }),
      }),
    );
    expect(resendAfterVerify.status).toBe(204);
    expect(mailer.sent).toHaveLength(2);

    const bobSignUp = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Bob-Device' },
        body: JSON.stringify({ email: 'bob@example.com', password: 'Password123!', name: 'Bob' }),
      }),
    );
    expect(bobSignUp.status).toBe(201);
    const bobSession = (await bobSignUp.json()) as { accessToken: string; refreshToken: string };
    expect(mailer.sent).toHaveLength(3);

    // 2. Ada 登录第二台和第三台设备
    const loginB = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Device-B' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'Password123!' }),
      }),
    );
    expect(loginB.status).toBe(200);
    const adaSessionB = (await loginB.json()) as { accessToken: string; refreshToken: string };

    const loginC = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Device-C' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'Password123!' }),
      }),
    );
    expect(loginC.status).toBe(200);
    const adaSessionC = (await loginC.json()) as { accessToken: string; refreshToken: string };

    // 3. list-sessions 返回 3 条活跃会话，仅当前会话 isCurrent=true，且不泄露 tokenHash
    const listRes = await app.handle(
      new Request('http://localhost/v1/auth/list-sessions', {
        headers: { authorization: `Bearer ${adaSessionA.accessToken}` },
      }),
    );
    expect(listRes.status).toBe(200);
    const sessionsList = (await listRes.json()) as Array<{
      id: string;
      userAgent: string | null;
      isCurrent: boolean;
      tokenHash?: string;
    }>;
    expect(sessionsList).toHaveLength(3);
    expect(sessionsList.every((s) => s.tokenHash === undefined)).toBe(true);
    expect(sessionsList.filter((s) => s.isCurrent)).toHaveLength(1);
    expect(sessionsList.find((s) => s.isCurrent)?.userAgent).toBe('Device-A');

    // Bob 不能吊销 Ada 的会话（返回 404）
    const sessionB = sessionsList.find((s) => s.userAgent === 'Device-B')!;
    const crossRevoke = await app.handle(
      new Request('http://localhost/v1/auth/revoke-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bobSession.accessToken}` },
        body: JSON.stringify({ id: sessionB.id }),
      }),
    );
    expect(crossRevoke.status).toBe(404);

    // 4. revoke-session 吊销 Device-B（保留 Device-A 与 Device-C）
    const revokeB = await app.handle(
      new Request('http://localhost/v1/auth/revoke-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adaSessionA.accessToken}` },
        body: JSON.stringify({ id: sessionB.id }),
      }),
    );
    expect(revokeB.status).toBe(204);
    expect([...authStore.sessionsByHash.values()].find((s) => s.id === sessionB.id)?.revokedAt).toBeTruthy();

    const revokeMissing = await app.handle(
      new Request('http://localhost/v1/auth/revoke-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adaSessionA.accessToken}` },
        body: JSON.stringify({ id: sessionB.id }),
      }),
    );
    expect(revokeMissing.status).toBe(404);

    // 5. sign-out 无 refreshToken 仅吊销当前会话（Device-C），不影响 Device-A
    const signOutC = await app.handle(
      new Request('http://localhost/v1/auth/sign-out', {
        method: 'POST',
        headers: { authorization: `Bearer ${adaSessionC.accessToken}` },
      }),
    );
    expect(signOutC.status).toBe(204);

    const afterSignOutList = await app.handle(
      new Request('http://localhost/v1/auth/list-sessions', {
        headers: { authorization: `Bearer ${adaSessionA.accessToken}` },
      }),
    );
    expect(afterSignOutList.status).toBe(200);
    const remainingAfterSignOut = (await afterSignOutList.json()) as Array<{ userAgent: string | null }>;
    expect(remainingAfterSignOut.map((s) => s.userAgent)).toEqual(['Device-A']);

    // 6. revoke-other-sessions 保留当前会话，吊销其余设备
    const loginD = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Device-D' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'Password123!' }),
      }),
    );
    expect(loginD.status).toBe(200);
    const adaSessionD = (await loginD.json()) as { accessToken: string; refreshToken: string };

    const revokeOthers = await app.handle(
      new Request('http://localhost/v1/auth/revoke-other-sessions', {
        method: 'POST',
        headers: { authorization: `Bearer ${adaSessionA.accessToken}` },
      }),
    );
    expect(revokeOthers.status).toBe(204);

    const listAfterOthers = await app.handle(
      new Request('http://localhost/v1/auth/list-sessions', {
        headers: { authorization: `Bearer ${adaSessionA.accessToken}` },
      }),
    );
    expect(listAfterOthers.status).toBe(200);
    const afterOthersRows = (await listAfterOthers.json()) as Array<{ userAgent: string | null; isCurrent: boolean }>;
    expect(afterOthersRows).toHaveLength(1);
    expect(afterOthersRows[0]?.userAgent).toBe('Device-A');
    expect(afterOthersRows[0]?.isCurrent).toBe(true);
    expect([...authStore.sessionsByHash.values()].find((s) => s.userAgent === 'Device-D')?.revokedAt).toBeTruthy();

    // 7. revoke-sessions 吊销当前用户全部活跃会话（包含仍活跃的 Device-A）
    const revokeAll = await app.handle(
      new Request('http://localhost/v1/auth/revoke-sessions', {
        method: 'POST',
        headers: { authorization: `Bearer ${adaSessionA.accessToken}` },
      }),
    );
    expect(revokeAll.status).toBe(204);

    const listAfterAll = await app.handle(
      new Request('http://localhost/v1/auth/list-sessions', {
        headers: { authorization: `Bearer ${adaSessionA.accessToken}` },
      }),
    );
    expect(listAfterAll.status).toBe(200);
    expect(await listAfterAll.json()).toEqual([]);

    const revokedBRefresh = await app.handle(
      new Request('http://localhost/v1/auth/refresh-token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: adaSessionB.refreshToken }),
      }),
    );
    expect(revokedBRefresh.status).toBe(401);

    const revokedDRefresh = await app.handle(
      new Request('http://localhost/v1/auth/refresh-token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: adaSessionD.refreshToken }),
      }),
    );
    expect(revokedDRefresh.status).toBe(401);

    // 8. update-user 3 态语义更新 name/image/bio
    const updateRes = await app.handle(
      new Request('http://localhost/v1/auth/update-user', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adaSessionA.accessToken}` },
        body: JSON.stringify({ name: 'Ada Lovelace', image: 'https://cdn.example.com/ada.png', bio: 'Mathematician' }),
      }),
    );
    expect(updateRes.status).toBe(200);
    expect(await updateRes.json()).toMatchObject({
      name: 'Ada Lovelace',
      image: 'https://cdn.example.com/ada.png',
      bio: 'Mathematician',
    });

    const clearImageRes = await app.handle(
      new Request('http://localhost/v1/auth/update-user', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adaSessionA.accessToken}` },
        body: JSON.stringify({ image: null }),
      }),
    );
    expect(clearImageRes.status).toBe(200);
    expect(await clearImageRes.json()).toMatchObject({
      name: 'Ada Lovelace',
      image: null,
      bio: 'Mathematician',
    });

    // 9. change-email：同邮箱 400、已被占用邮箱静默 204 不发信、新邮箱发信并由 verify-email 原子切换 + 递增 sessionVersion + 吊销全部会话
    const sameEmailRes = await app.handle(
      new Request('http://localhost/v1/auth/change-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adaSessionA.accessToken}` },
        body: JSON.stringify({ newEmail: 'ada@example.com' }),
      }),
    );
    expect(sameEmailRes.status).toBe(400);

    const occupiedEmailRes = await app.handle(
      new Request('http://localhost/v1/auth/change-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adaSessionA.accessToken}` },
        body: JSON.stringify({ newEmail: 'bob@example.com' }),
      }),
    );
    expect(occupiedEmailRes.status).toBe(204);
    expect(mailer.sent).toHaveLength(3);

    const newAdaLogin = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'Password123!' }),
      }),
    );
    const activeAda = (await newAdaLogin.json()) as { accessToken: string; refreshToken: string };
    const beforeUser = await authStore.repo.findUserById(adaSessionA.user.id);
    const beforeVersion = beforeUser?.sessionVersion ?? 0;

    const changeEmailRes = await app.handle(
      new Request('http://localhost/v1/auth/change-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${activeAda.accessToken}` },
        body: JSON.stringify({ newEmail: 'ada.new@example.com' }),
      }),
    );
    expect(changeEmailRes.status).toBe(204);
    expect(mailer.sent).toHaveLength(4);
    expect(mailer.sent[3]?.to).toBe('ada.new@example.com');

    const confirmEmailRes = await app.handle(
      new Request('http://localhost/v1/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada.new@example.com', otp: extractOtp(mailer.sent[3]!.text) }),
      }),
    );
    expect(confirmEmailRes.status).toBe(204);

    const updatedUser = await authStore.repo.findUserById(adaSessionA.user.id);
    expect(updatedUser?.email).toBe('ada.new@example.com');
    expect(updatedUser?.sessionVersion).toBe(beforeVersion + 1);
    expect(await authStore.repo.listActiveSessions(adaSessionA.user.id, new Date())).toHaveLength(0);

    const oldRefreshAfterChange = await app.handle(
      new Request('http://localhost/v1/auth/refresh-token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: activeAda.refreshToken }),
      }),
    );
    expect(oldRefreshAfterChange.status).toBe(401);

    // 10. delete-user：错误密码 401，正确密码 204 并级联清理 account/session/verification
    const reLogin = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada.new@example.com', password: 'Password123!' }),
      }),
    );
    expect(reLogin.status).toBe(200);
    const reLoginData = (await reLogin.json()) as { accessToken: string };

    const wrongPwDelete = await app.handle(
      new Request('http://localhost/v1/auth/delete-user', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${reLoginData.accessToken}` },
        body: JSON.stringify({ password: 'WrongPassword!' }),
      }),
    );
    expect(wrongPwDelete.status).toBe(401);

    const deleteRes = await app.handle(
      new Request('http://localhost/v1/auth/delete-user', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${reLoginData.accessToken}` },
        body: JSON.stringify({ password: 'Password123!' }),
      }),
    );
    expect(deleteRes.status).toBe(204);
    expect(authStore.usersById.has(adaSessionA.user.id)).toBe(false);
    expect(authStore.accountsByUserId.has(adaSessionA.user.id)).toBe(false);
    expect([...authStore.sessionsByHash.values()].filter((s) => s.userId === adaSessionA.user.id)).toHaveLength(0);
    expect([...authStore.verificationsByValue.values()].filter((v) => v.userId === adaSessionA.user.id)).toHaveLength(
      0,
    );

    // 删除后原有 JWT 调用 /get-session 返回 404，refresh-token 返回 401
    const getSessionAfterDelete = await app.handle(
      new Request('http://localhost/v1/auth/get-session', {
        headers: { authorization: `Bearer ${reLoginData.accessToken}` },
      }),
    );
    expect(getSessionAfterDelete.status).toBe(404);
  });

  it('enforces image URL validation, email parity, OTP cooldown/lockout, disabled guards, and change-email rollback', async () => {
    const authStore = createMemoryAuthStore();
    const mailer = createMemoryMailer();
    configureServices({
      authRepo: authStore.repo,
      adminUsersLister: authStore.lister,
      mailer,
      otpGuard: createMemoryOtpGuard(),
    });
    const app = createApp({ rateLimitEnabled: false });
    await app.modules;

    // 1. 拒绝 javascript:/空串 image 以及短 TLD 邮箱（与 Zod 4 z.email() 对齐）
    const xssImageRes = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'xss@example.com',
          password: 'Password123!',
          name: 'XSS',
          image: 'javascript:alert(1)',
        }),
      }),
    );
    expect(xssImageRes.status).toBe(422);

    const emptyImageRes = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'empty@example.com', password: 'Password123!', name: 'Empty', image: '' }),
      }),
    );
    expect(emptyImageRes.status).toBe(422);

    const shortTldRes = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'a@b.c', password: 'Password123!', name: 'Short' }),
      }),
    );
    expect(shortTldRes.status).toBe(422);

    // 2. 合法 https image 注册成功，首次重发成功，冷却窗口内二次重发静默 204 不再发信
    const okSignUp = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'guard@example.com',
          password: 'Password123!',
          name: 'Guard User',
          image: 'https://cdn.example.com/guard.png',
        }),
      }),
    );
    expect(okSignUp.status).toBe(201);
    const guardData = (await okSignUp.json()) as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; image: string | null };
    };
    expect(guardData.user.image).toBe('https://cdn.example.com/guard.png');
    expect(mailer.sent).toHaveLength(1);

    const firstResend = await app.handle(
      new Request('http://localhost/v1/auth/send-verification-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'guard@example.com' }),
      }),
    );
    expect(firstResend.status).toBe(204);
    expect(mailer.sent).toHaveLength(2);
    // 重发作废了旧批次凭证
    const oldTokenTry = await app.handle(
      new Request('http://localhost/v1/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: extractToken(mailer.sent[0]!.text) }),
      }),
    );
    expect(oldTokenTry.status).toBe(401);

    const cooldownResend = await app.handle(
      new Request('http://localhost/v1/auth/send-verification-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'guard@example.com' }),
      }),
    );
    expect(cooldownResend.status).toBe(204);
    expect(mailer.sent).toHaveLength(2);

    // 3. 连续 5 次错误 OTP 触发熔断并作废当前活跃 OTP
    const validOtp = extractOtp(mailer.sent[1]!.text);
    const wrongOtp = validOtp === '000000' ? '111111' : '000000';
    const failResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.handle(
          new Request('http://localhost/v1/auth/verify-email', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: 'guard@example.com', otp: wrongOtp }),
          }),
        ),
      ),
    );
    expect(failResponses.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    const afterLockout = await app.handle(
      new Request('http://localhost/v1/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'guard@example.com', otp: validOtp }),
      }),
    );
    expect(afterLockout.status).toBe(401);

    // 4. change-email 目标邮箱在确认前被他人抢注时返回 409 且事务回滚保留验证记录未使用
    const changeReq = await app.handle(
      new Request('http://localhost/v1/auth/change-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardData.accessToken}` },
        body: JSON.stringify({ newEmail: 'raced@example.com' }),
      }),
    );
    expect(changeReq.status).toBe(204);
    expect(mailer.sent).toHaveLength(3);
    const changeLinkToken = extractToken(mailer.sent[2]!.text);

    const racerRes = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'raced@example.com', password: 'Password123!', name: 'Racer' }),
      }),
    );
    expect(racerRes.status).toBe(201);

    const conflictConfirm = await app.handle(
      new Request('http://localhost/v1/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: changeLinkToken }),
      }),
    );
    expect(conflictConfirm.status).toBe(409);
    const unusedRows = [...authStore.verificationsByValue.values()].filter(
      (v) => v.userId === guardData.user.id && v.identifier === 'change_email' && v.usedAt === null,
    );
    expect(unusedRows).toHaveLength(2);

    // 5. sign-out 显式传 refreshToken 仅吊销对应会话且不可跨用户吊销
    const secondLogin = await app.handle(
      new Request('http://localhost/v1/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'Second-Device' },
        body: JSON.stringify({ email: 'guard@example.com', password: 'Password123!' }),
      }),
    );
    const secondData = (await secondLogin.json()) as { accessToken: string; refreshToken: string };

    const racerData = (await racerRes.json()) as { accessToken: string };
    await app.handle(
      new Request('http://localhost/v1/auth/sign-out', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${racerData.accessToken}` },
        body: JSON.stringify({ refreshToken: secondData.refreshToken }),
      }),
    );
    expect(await authStore.repo.listActiveSessions(guardData.user.id, new Date())).toHaveLength(2);

    const selfSignOutByToken = await app.handle(
      new Request('http://localhost/v1/auth/sign-out', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardData.accessToken}` },
        body: JSON.stringify({ refreshToken: secondData.refreshToken }),
      }),
    );
    expect(selfSignOutByToken.status).toBe(204);
    expect(await authStore.repo.listActiveSessions(guardData.user.id, new Date())).toHaveLength(1);

    // 6. 禁用账号禁止自删与验证邮箱；superadmin 禁止通过 /v1/auth/delete-user 自删
    await authStore.repo.updateUser(guardData.user.id, { status: 'disabled' });
    const disabledDelete = await app.handle(
      new Request('http://localhost/v1/auth/delete-user', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardData.accessToken}` },
        body: JSON.stringify({ password: 'Password123!' }),
      }),
    );
    expect(disabledDelete.status).toBe(404);

    await authStore.repo.updateUser(guardData.user.id, { status: 'active', role: 'superadmin' });
    const superSelfDelete = await app.handle(
      new Request('http://localhost/v1/auth/delete-user', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${guardData.accessToken}` },
        body: JSON.stringify({ password: 'Password123!' }),
      }),
    );
    expect(superSelfDelete.status).toBe(403);
  });

  it('locks out change_email OTP by target, verifies JWT iss/aud/alg, and retains revoked sessions until expiry', async () => {
    const authStore = createMemoryAuthStore();
    const mailer = createMemoryMailer();
    const otpGuard = createMemoryOtpGuard();
    configureServices({
      authRepo: authStore.repo,
      adminUsersLister: authStore.lister,
      mailer,
      otpGuard,
    });
    const app = createApp({ rateLimitEnabled: false });
    await app.modules;

    const signUp = await app.handle(
      new Request('http://localhost/v1/auth/sign-up/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@example.com', password: 'Password123!', name: 'Owner' }),
      }),
    );
    const { accessToken, user } = (await signUp.json()) as { accessToken: string; user: { id: string } };

    // 1. 发起 change-email 到尚未注册的 target 邮箱，5 次错 OTP 后必须作废原 change_email 凭证
    const changeReq = await app.handle(
      new Request('http://localhost/v1/auth/change-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ newEmail: 'pending.target@example.com' }),
      }),
    );
    expect(changeReq.status).toBe(204);
    const realChangeOtp = extractOtp(mailer.sent[1]!.text);

    const sendBadOtp = async (remaining: number): Promise<void> => {
      if (remaining <= 0) {
        return;
      }
      const bad = await app.handle(
        new Request('http://localhost/v1/auth/verify-email', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'pending.target@example.com', otp: '000000' }),
        }),
      );
      expect(bad.status).toBe(401);
      await sendBadOtp(remaining - 1);
    };
    await sendBadOtp(5);
    const replayValidAfterLockout = await app.handle(
      new Request('http://localhost/v1/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'pending.target@example.com', otp: realChangeOtp }),
      }),
    );
    expect(replayValidAfterLockout.status).toBe(401);

    // 2. 同密钥但错误 iss / aud / alg 的 JWT 均必须拒绝 401
    const signerApp = new Elysia()
      .use(
        jwt({
          name: 'badIss',
          secret: env.JWT_ACCESS_SECRET,
          iss: 'wrong-issuer',
          aud: env.JWT_AUDIENCE,
          alg: 'HS256',
          exp: '5m',
        }),
      )
      .use(
        jwt({
          name: 'badAud',
          secret: env.JWT_ACCESS_SECRET,
          iss: env.JWT_ISSUER,
          aud: 'wrong-audience',
          alg: 'HS256',
          exp: '5m',
        }),
      )
      .use(
        jwt({
          name: 'badAlg',
          secret: env.JWT_ACCESS_SECRET,
          iss: env.JWT_ISSUER,
          aud: env.JWT_AUDIENCE,
          alg: 'HS384',
          exp: '5m',
        }),
      )
      .get('/mint', async ({ badIss, badAud, badAlg }) => {
        const claims = {
          sub: user.id,
          email: 'owner@example.com',
          role: 'user',
          sv: 1,
          sid: '019572d4-a6c8-78b1-8cf0-281b94c032a2',
        };
        return {
          iss: await badIss.sign(claims),
          aud: await badAud.sign(claims),
          alg: await badAlg.sign(claims),
        };
      });
    const minted = (await (await signerApp.handle('http://localhost/mint')).json()) as {
      iss: string;
      aud: string;
      alg: string;
    };
    const forgedStatuses = await Promise.all(
      [minted.iss, minted.aud, minted.alg].map(async (forged) => {
        const res = await app.handle(
          new Request('http://localhost/v1/users/me', {
            headers: { authorization: `Bearer ${forged}` },
          }),
        );
        return res.status;
      }),
    );
    expect(forgedStatuses).toEqual([401, 401, 401]);

    // 3. deleteExpiredRecords 保留未过期的已吊销会话以维持重放检测
    const now = new Date();
    await authStore.repo.createSession({
      id: '019572d4-a6c8-78b1-8cf0-281b94c032b9',
      userId: user.id,
      tokenHash: 'revoked-but-unexpired',
      expiresAt: new Date(now.getTime() + 60_000),
      userAgent: null,
      ipAddress: null,
      createdAt: now,
    });
    await authStore.repo.revokeSessionByHash('revoked-but-unexpired', now, user.id);
    await authStore.repo.deleteExpiredRecords(now);
    expect(authStore.sessionsByHash.has('revoked-but-unexpired')).toBe(true);
  });
});
