import { utc } from '@date-fns/utc';
import { addDays, addSeconds, isAfter } from 'date-fns';
import { env } from '@/config/env';
import { AUTH_TOKEN } from '@/constants';
import { isPgUniqueViolation } from '@/db/errors';
import type { SessionRow, VerificationPurpose, VerificationRow } from '@/db/schema/auth';
import type { UserRow } from '@/db/schema/users';
import { toPublicUser } from '@/features/shared/users/model';
import { isAdminRole } from '@/lib/authz';
import { generateUuidV7, sha256Hex } from '@/lib/crypto';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InvalidTokenError,
  NotFoundError,
  UnauthorizedError,
} from '@/lib/errors';
import { getAppLogger } from '@/lib/logger';
import { buildChangeEmailVerificationEmail, buildPasswordResetEmail, buildVerificationEmail } from '@/lib/mailer';
import { hashPassword, verifyPassword } from '@/lib/password';
import { getClientIp } from '@/lib/request';
import { getServices } from '@/services';
import * as AuthModel from './model';
import type { AuthRepository, VerificationLookup } from './repository';

const log = getAppLogger('auth');
const OTP_INSERT_MAX_RETRIES = 3;
export const SENSITIVE_VERIFICATION_PURPOSES: readonly VerificationPurpose[] = ['reset_password', 'change_email'];
export const ALL_VERIFICATION_PURPOSES: readonly VerificationPurpose[] = [
  'verify_email',
  'reset_password',
  'change_email',
];

let cachedDummyHash: Promise<string> | undefined;

function getDummyPasswordHash(): Promise<string> {
  cachedDummyHash ??= hashPassword('dummy-timing-shield-do-not-use');
  return cachedDummyHash;
}

export async function cleanupVerificationTokens(tokenRecordIds: readonly string[]): Promise<number> {
  if (tokenRecordIds.length === 0) {
    return 0;
  }
  try {
    await getServices().authRepo.deleteVerificationsByIds(tokenRecordIds);
    return 0;
  } catch {
    return tokenRecordIds.length;
  }
}

/** 在调用方持有的事务锁内原子更新凭证密码、递增 sessionVersion、作废敏感令牌并吊销全部活跃会话 */
export async function applyPasswordResetInTx(
  txRepo: AuthRepository,
  userId: string,
  passwordHash: string,
  now: Date,
  options?: { requireActive?: boolean; expectedPasswordHash?: string },
): Promise<void> {
  const updatedUser = await txRepo.updateUser(userId, { bumpSessionVersion: true }, options);
  if (!updatedUser) {
    throw new NotFoundError('User not found');
  }
  const updatedCred = await txRepo.updateCredentialPassword(userId, passwordHash, options?.expectedPasswordHash);
  if (!updatedCred) {
    if (options?.expectedPasswordHash !== undefined) {
      throw new UnauthorizedError('Current password is incorrect');
    }
    throw new NotFoundError('Credential account not found');
  }
  await txRepo.invalidateUserVerifications(userId, SENSITIVE_VERIFICATION_PURPOSES, now);
  await txRepo.revokeAllUserSessions(userId, now);
}

/** 原子更新 credential account 密码、递增 sessionVersion、作废挂起敏感令牌并吊销全部活跃会话 */
export async function setUserPasswordAndRevoke(
  userId: string,
  newPassword: string,
  expectedPasswordHash?: string,
): Promise<void> {
  const passwordHash = await hashPassword(newPassword);
  const now = new Date();
  await getServices().authRepo.withTransaction(async (txRepo) => {
    const locked = await txRepo.lockUserById(userId);
    if (!locked) {
      throw new NotFoundError('User not found');
    }
    await applyPasswordResetInTx(txRepo, userId, passwordHash, now, { expectedPasswordHash });
  });
}

export type AccessTokenSigner = (payload: {
  sub: string;
  email: string;
  role: UserRow['role'];
  sv: number;
  sid: string;
}) => Promise<string>;

export interface ClientMeta {
  userAgent: string | null;
  ipAddress: string | null;
}

export function extractClientMeta(
  request: Request,
  server: { requestIP?: (req: Request) => { address?: string } | null } | null | undefined,
): ClientMeta {
  return {
    userAgent: request.headers.get('user-agent'),
    ipAddress: getClientIp(request, server, env.TRUST_PROXY),
  };
}

function generateOpaqueToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return bytes.toBase64({ alphabet: 'base64url', omitPadding: true });
}

function generateOtpCode(): string {
  const max = 10 ** AUTH_TOKEN.OTP_LENGTH;
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  if (limit <= 0) {
    throw new RangeError('OTP_LENGTH must be between 1 and 9');
  }
  const buffer = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0] ?? 0;
  } while (value >= limit);
  return String(value % max).padStart(AUTH_TOKEN.OTP_LENGTH, '0');
}

function hashOtp(identifier: VerificationPurpose, email: string, otp: string): string {
  return sha256Hex(`${identifier}:${email}:${otp}`);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function hashVerificationInput(
  identifier: VerificationPurpose,
  input: { token: string } | { email: string; otp: string },
): string {
  return 'token' in input ? sha256Hex(input.token) : hashOtp(identifier, normalizeEmail(input.email), input.otp);
}

function toSessionItem(row: SessionRow, currentSessionId: string): AuthModel.SessionItem {
  return {
    id: row.id,
    userAgent: row.userAgent,
    ipAddress: row.ipAddress,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    isCurrent: row.id === currentSessionId,
  };
}

async function createSessionRecord(
  user: UserRow,
  meta: ClientMeta,
  repo: AuthRepository,
): Promise<{ sessionId: string; refreshToken: string }> {
  const now = new Date();
  const sessionId = generateUuidV7();
  const refreshToken = generateOpaqueToken();
  const expiresAt = addDays(now, env.REFRESH_TOKEN_TTL_DAYS, { in: utc });

  await repo.createSession({
    id: sessionId,
    userId: user.id,
    tokenHash: sha256Hex(refreshToken),
    expiresAt,
    userAgent: meta.userAgent,
    ipAddress: meta.ipAddress,
    createdAt: now,
  });

  return { sessionId, refreshToken };
}

async function buildAuthTokensResponse(
  user: UserRow,
  sessionId: string,
  refreshToken: string,
  signAccess: AccessTokenSigner,
): Promise<AuthModel.AuthTokensResponse> {
  const accessToken = await signAccess({
    sub: user.id,
    email: user.email,
    role: user.role,
    sv: user.sessionVersion,
    sid: sessionId,
  });

  return {
    accessToken,
    refreshToken,
    tokenType: 'Bearer',
    expiresIn: env.JWT_ACCESS_TTL,
    user: toPublicUser(user),
  };
}

async function issueTokens(
  user: UserRow,
  signAccess: AccessTokenSigner,
  meta: ClientMeta,
): Promise<AuthModel.AuthTokensResponse> {
  const { sessionId, refreshToken } = await createSessionRecord(user, meta, getServices().authRepo);
  return buildAuthTokensResponse(user, sessionId, refreshToken, signAccess);
}

const EMAIL_BUILDERS = {
  verify_email: buildVerificationEmail,
  change_email: buildChangeEmailVerificationEmail,
  reset_password: buildPasswordResetEmail,
} as const;

async function assertCurrentPassword(userId: string, password: string): Promise<string> {
  const passwordHash = await getServices().authRepo.findCredentialPasswordByUserId(userId);
  if (!passwordHash) {
    throw new UnauthorizedError('Authentication required');
  }
  if (!(await verifyPassword(password, passwordHash))) {
    throw new UnauthorizedError('Current password is incorrect');
  }
  return passwordHash;
}

/** 作废旧记录并原子创建链接 Token 与 6 位 OTP 双凭证（遇全局唯一碰撞自动重试） */
async function sendDualVerification(
  user: UserRow,
  identifier: VerificationPurpose,
  ttlSeconds: number,
  targetEmail?: string,
): Promise<void> {
  const { authRepo, dispatchEmail } = getServices();
  const recipient = targetEmail ?? user.email;
  const target = identifier === 'change_email' ? recipient : null;

  const insertPair = async (
    attempt: number,
  ): Promise<{ rawToken: string; otp: string; tokenRecordId: string; otpRecordId: string } | null> => {
    const now = new Date();
    const rawToken = generateOpaqueToken();
    const otp = generateOtpCode();
    const tokenRecordId = generateUuidV7();
    const otpRecordId = generateUuidV7();

    try {
      const inserted = await authRepo.withTransaction(async (txRepo) => {
        const lockedUser = await txRepo.lockUserById(user.id);
        if (!lockedUser || lockedUser.status !== 'active') {
          return false;
        }
        await txRepo.invalidateUserVerifications(user.id, [identifier], now);
        await txRepo.createVerifications([
          {
            id: tokenRecordId,
            userId: user.id,
            identifier,
            value: sha256Hex(rawToken),
            target,
            expiresAt: addSeconds(now, ttlSeconds, { in: utc }),
            createdAt: now,
          },
          {
            id: otpRecordId,
            userId: user.id,
            identifier,
            value: hashOtp(identifier, recipient, otp),
            target,
            expiresAt: addSeconds(now, AUTH_TOKEN.OTP_TTL_SECONDS, { in: utc }),
            createdAt: now,
          },
        ]);
        return true;
      });
      return inserted ? { rawToken, otp, tokenRecordId, otpRecordId } : null;
    } catch (error) {
      if (attempt < OTP_INSERT_MAX_RETRIES && isPgUniqueViolation(error)) {
        return insertPair(attempt + 1);
      }
      throw error;
    }
  };

  const pair = await insertPair(1);
  if (!pair) {
    return;
  }

  const message = await EMAIL_BUILDERS[identifier]({
    to: recipient,
    name: user.name,
    token: pair.rawToken,
    otp: pair.otp,
  });

  const tokenRecordIds = [pair.tokenRecordId, pair.otpRecordId];
  try {
    await dispatchEmail(message, { tokenRecordIds });
  } catch (error) {
    await cleanupVerificationTokens(tokenRecordIds);
    throw error;
  }
}

export async function signUpEmail(
  input: AuthModel.SignUpEmailPost['Body'],
  signAccess: AccessTokenSigner,
  meta: ClientMeta,
): Promise<AuthModel.AuthTokensResponse> {
  const { authRepo } = getServices();
  const email = normalizeEmail(input.email);
  const existing = await authRepo.findUserByEmail(email);
  if (existing) {
    throw new ConflictError('An account with this email already exists');
  }

  const passwordHash = await hashPassword(input.password);
  const user = await authRepo.createUserWithCredential(
    {
      id: generateUuidV7(),
      email,
      name: input.name.trim(),
      ...(input.image !== undefined ? { image: input.image } : {}),
      role: 'user',
    },
    passwordHash,
  );

  // 注册已落库：邮件派发异常不应导致 5xx 后重试触发 409，记录告警并允许用户重发验证邮件
  try {
    await sendDualVerification(user, 'verify_email', AUTH_TOKEN.VERIFY_TOKEN_TTL_SECONDS);
  } catch (error) {
    log.warn('Failed to dispatch initial verification email after signup', { err: error, userId: user.id });
  }

  return issueTokens(user, signAccess, meta);
}

export async function signInEmail(
  input: AuthModel.SignInEmailPost['Body'],
  signAccess: AccessTokenSigner,
  meta: ClientMeta,
  requireAdmin = false,
): Promise<AuthModel.AuthTokensResponse> {
  const email = normalizeEmail(input.email);
  const found = await getServices().authRepo.findUserWithCredentialByEmail(email);
  if (!found) {
    // 恒定时间假校验，降低邮箱枚举计时侧信道差异
    await verifyPassword(input.password, await getDummyPasswordHash());
    throw new UnauthorizedError('Invalid email or password');
  }
  const { user, passwordHash } = found;
  const valid = await verifyPassword(input.password, passwordHash);
  if (!valid) {
    throw new UnauthorizedError('Invalid email or password');
  }
  if (user.status !== 'active') {
    throw new ForbiddenError('Account is disabled');
  }
  if (requireAdmin && !isAdminRole(user.role)) {
    throw new ForbiddenError('Administrator privileges required');
  }

  return issueTokens(user, signAccess, meta);
}

export async function refresh(
  refreshToken: string,
  signAccess: AccessTokenSigner,
  meta: ClientMeta,
  requireAdmin = false,
): Promise<AuthModel.AuthTokensResponse> {
  const tokenHash = sha256Hex(refreshToken);
  const now = new Date();
  const { authRepo } = getServices();

  const initial = await authRepo.findSessionByHash(tokenHash);
  if (!initial) {
    throw new InvalidTokenError('Invalid refresh token');
  }

  // 在单事务内锁定用户行并执行吊销/重放级联吊销/新建会话，避免并发重放或管理员降级后残留新会话
  const outcome = await authRepo.withTransaction(
    async (
      txRepo,
    ): Promise<
      | { ok: true; user: UserRow; sessionId: string; refreshToken: string }
      | { ok: false; error: InvalidTokenError | ForbiddenError }
    > => {
      const lockedUser = await txRepo.lockUserById(initial.userId);
      if (!lockedUser) {
        return { ok: false, error: new InvalidTokenError('Invalid refresh token') };
      }
      const session = await txRepo.findSessionByHash(tokenHash);
      if (!session) {
        return { ok: false, error: new InvalidTokenError('Invalid refresh token') };
      }
      if (session.revokedAt) {
        await txRepo.revokeAllUserSessions(lockedUser.id, now);
        return { ok: false, error: new InvalidTokenError('Refresh token has been revoked') };
      }
      if (!isAfter(session.expiresAt, now)) {
        await txRepo.revokeSessionByHash(tokenHash, now, lockedUser.id);
        return { ok: false, error: new InvalidTokenError('Refresh token has expired') };
      }
      if (lockedUser.status !== 'active') {
        await txRepo.revokeAllUserSessions(lockedUser.id, now);
        return { ok: false, error: new InvalidTokenError('Account is no longer active') };
      }
      if (requireAdmin && !isAdminRole(lockedUser.role)) {
        // 避免误传普通用户 refresh token 到管理端接口时清空其客户端会话
        return { ok: false, error: new ForbiddenError('Administrator privileges required') };
      }

      const claimed = await txRepo.revokeSessionByHash(tokenHash, now, lockedUser.id);
      if (!claimed) {
        await txRepo.revokeAllUserSessions(lockedUser.id, now);
        return { ok: false, error: new InvalidTokenError('Refresh token has been revoked') };
      }

      const issued = await createSessionRecord(lockedUser, meta, txRepo);
      return { ok: true, user: lockedUser, sessionId: issued.sessionId, refreshToken: issued.refreshToken };
    },
  );

  if (!outcome.ok) {
    throw outcome.error;
  }

  return buildAuthTokensResponse(outcome.user, outcome.sessionId, outcome.refreshToken, signAccess);
}

export async function signOut(userId: string, currentSessionId: string, refreshToken?: string): Promise<void> {
  const { authRepo } = getServices();
  const now = new Date();
  if (refreshToken) {
    await authRepo.revokeSessionByHash(sha256Hex(refreshToken), now, userId);
    return;
  }
  await authRepo.revokeSessionById(currentSessionId, userId, now);
}

export async function listSessions(userId: string, currentSessionId: string): Promise<AuthModel.SessionItem[]> {
  const rows = await getServices().authRepo.listActiveSessions(userId, new Date());
  return rows.map((row) => toSessionItem(row, currentSessionId));
}

export async function revokeSession(userId: string, sessionId: string): Promise<void> {
  const revoked = await getServices().authRepo.revokeSessionById(sessionId, userId, new Date());
  if (!revoked) {
    throw new NotFoundError('Session not found');
  }
}

export async function revokeAllSessions(userId: string): Promise<void> {
  await getServices().authRepo.revokeAllUserSessions(userId, new Date());
}

export async function revokeOtherSessions(userId: string, currentSessionId: string): Promise<void> {
  await getServices().authRepo.revokeAllUserSessions(userId, new Date(), currentSessionId);
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
  const passwordHash = await assertCurrentPassword(userId, currentPassword);
  await setUserPasswordAndRevoke(userId, newPassword, passwordHash);
}

export async function changeEmail(userId: string, newEmailInput: string): Promise<void> {
  const { authRepo, otpGuard } = getServices();
  const newEmail = normalizeEmail(newEmailInput);
  const user = await authRepo.findUserById(userId);
  if (!user || user.status !== 'active') {
    throw new NotFoundError('User not found');
  }
  if (newEmail === user.email) {
    throw new BadRequestError('Email is the same as the current address');
  }
  // 防枚举：新邮箱已被他人占用或处于冷却期内均静默返回 204
  const existing = await authRepo.findUserByEmail(newEmail);
  if (existing) {
    return;
  }
  if (!(await otpGuard.allowSend('change_email', newEmail))) {
    return;
  }
  await sendDualVerification(user, 'change_email', AUTH_TOKEN.VERIFY_TOKEN_TTL_SECONDS, newEmail);
}

async function handleOtpFailure(
  scope: VerificationPurpose,
  email: string,
  userId: string | null,
  invalidatePurposes: readonly VerificationPurpose[],
): Promise<void> {
  const { authRepo, otpGuard } = getServices();
  const lockedOut = await otpGuard.recordFailure(scope, email);
  if (!lockedOut) {
    return;
  }
  const targetUserId = userId ?? (await authRepo.findUserByEmail(email))?.id ?? null;
  if (targetUserId) {
    await authRepo.withTransaction(async (txRepo) => {
      await txRepo.lockUserById(targetUserId);
      await txRepo.invalidateUserVerifications(targetUserId, invalidatePurposes, new Date());
    });
    return;
  }
  // 换邮待确认新邮箱存储在 verification.target，未命中 user.email 时按 target 反查并作废
  if (scope === 'verify_email') {
    await authRepo.invalidateActiveVerificationsByTarget('change_email', email, new Date());
  }
}

async function consumeVerificationWithLockout(params: {
  scope: VerificationPurpose;
  lookups: readonly VerificationLookup[];
  emailInput?: string;
  invalidatePurposes: readonly VerificationPurpose[];
  errorMessage: string;
  now: Date;
  onConsumed: (txRepo: AuthRepository, record: VerificationRow) => Promise<void>;
}): Promise<void> {
  const { authRepo, otpGuard } = getServices();
  const normalizedEmail = params.emailInput !== undefined ? normalizeEmail(params.emailInput) : undefined;
  const ownerUserId = await authRepo.findUserIdByAnyVerification(params.lookups);
  if (!ownerUserId) {
    if (normalizedEmail !== undefined) {
      await handleOtpFailure(params.scope, normalizedEmail, null, params.invalidatePurposes);
    }
    throw new InvalidTokenError(params.errorMessage);
  }

  const result = await authRepo.withTransaction(async (txRepo): Promise<'ok' | 'invalid_user' | 'invalid_token'> => {
    const lockedUser = await txRepo.lockUserById(ownerUserId);
    if (!lockedUser || lockedUser.status !== 'active') {
      return 'invalid_user';
    }
    const record = await txRepo.consumeAnyVerification(params.lookups, params.now);
    if (!record) {
      return 'invalid_token';
    }
    await params.onConsumed(txRepo, record);
    return 'ok';
  });

  if (result === 'invalid_token') {
    if (normalizedEmail !== undefined) {
      await handleOtpFailure(params.scope, normalizedEmail, ownerUserId, params.invalidatePurposes);
    }
    throw new InvalidTokenError(params.errorMessage);
  }
  if (result === 'invalid_user') {
    throw new InvalidTokenError(params.errorMessage);
  }
  if (normalizedEmail !== undefined) {
    await otpGuard.clearFailures(params.scope, normalizedEmail);
  }
}

export async function verifyEmail(input: AuthModel.VerifyEmailPost['Body']): Promise<void> {
  const now = new Date();
  const lookups: VerificationLookup[] =
    'token' in input
      ? (() => {
          const tokenHash = sha256Hex(input.token);
          return [
            { value: tokenHash, identifier: 'verify_email' },
            { value: tokenHash, identifier: 'change_email' },
          ];
        })()
      : [
          { value: hashVerificationInput('verify_email', input), identifier: 'verify_email' },
          { value: hashVerificationInput('change_email', input), identifier: 'change_email' },
        ];

  await consumeVerificationWithLockout({
    scope: 'verify_email',
    lookups,
    emailInput: 'email' in input ? input.email : undefined,
    invalidatePurposes: ['verify_email', 'change_email'],
    errorMessage: 'Invalid or expired verification credential',
    now,
    async onConsumed(txRepo, record) {
      if (record.identifier === 'verify_email') {
        await txRepo.invalidateUserVerifications(record.userId, ['verify_email'], now);
        await txRepo.updateUser(record.userId, { emailVerifiedAt: now }, { requireActive: true });
        return;
      }

      if (!record.target) {
        throw new InvalidTokenError('Invalid or expired verification credential');
      }
      await txRepo.invalidateUserVerifications(record.userId, ALL_VERIFICATION_PURPOSES, now);
      const updated = await txRepo.updateUser(
        record.userId,
        {
          email: record.target,
          emailVerifiedAt: now,
          bumpSessionVersion: true,
        },
        { requireActive: true },
      );
      if (!updated) {
        throw new NotFoundError('User not found');
      }
      await txRepo.revokeAllUserSessions(record.userId, now);
    },
  });
}

export async function sendVerificationEmail(emailInput: string): Promise<void> {
  const { authRepo, otpGuard } = getServices();
  const email = normalizeEmail(emailInput);
  const user = await authRepo.findUserByEmail(email);
  if (!user || user.status !== 'active' || user.emailVerifiedAt) {
    return;
  }
  if (!(await otpGuard.allowSend('verify_email', email))) {
    return;
  }
  await sendDualVerification(user, 'verify_email', AUTH_TOKEN.VERIFY_TOKEN_TTL_SECONDS);
}

export async function requestPasswordReset(emailInput: string): Promise<void> {
  const { authRepo, otpGuard } = getServices();
  const email = normalizeEmail(emailInput);
  const user = await authRepo.findUserByEmail(email);
  if (!user || user.status !== 'active') {
    return;
  }
  if (!(await otpGuard.allowSend('reset_password', email))) {
    return;
  }
  await sendDualVerification(user, 'reset_password', AUTH_TOKEN.RESET_TOKEN_TTL_SECONDS);
}

export async function resetPassword(input: AuthModel.ResetPasswordPost['Body']): Promise<void> {
  const value = hashVerificationInput('reset_password', input);
  const now = new Date();
  const passwordHash = await hashPassword(input.newPassword);

  await consumeVerificationWithLockout({
    scope: 'reset_password',
    lookups: [{ value, identifier: 'reset_password' }],
    emailInput: 'email' in input ? input.email : undefined,
    invalidatePurposes: ['reset_password'],
    errorMessage: 'Invalid or expired reset credential',
    now,
    async onConsumed(txRepo, record) {
      await applyPasswordResetInTx(txRepo, record.userId, passwordHash, now, { requireActive: true });
    },
  });
}

export async function deleteUser(userId: string, password: string): Promise<void> {
  await assertCurrentPassword(userId, password);

  await getServices().authRepo.withTransaction(async (txRepo) => {
    const lockedUser = await txRepo.lockUserById(userId);
    if (!lockedUser || lockedUser.status !== 'active') {
      throw new NotFoundError('User not found');
    }
    if (lockedUser.role === 'superadmin') {
      throw new ForbiddenError('Superadmin accounts cannot be self-deleted');
    }
    const deleted = await txRepo.deleteUser(userId);
    if (!deleted) {
      throw new NotFoundError('User not found');
    }
  });
}
