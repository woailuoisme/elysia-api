import { randomBytes, randomInt } from 'node:crypto';
import { utc } from '@date-fns/utc';
import { addDays, addSeconds, isAfter } from 'date-fns';
import { env } from '@/config/env';
import { AUTH_TOKEN } from '@/constants';
import type { VerificationPurpose } from '@/db/schema/auth';
import type { UserRow } from '@/db/schema/users';
import { findActivePublicUser } from '@/features/users/service';
import { isAdminRole } from '@/lib/authz';
import { generateUuidV7, sha256Hex } from '@/lib/crypto';
import { ConflictError, ForbiddenError, InvalidTokenError, NotFoundError, UnauthorizedError } from '@/lib/errors';
import { buildPasswordResetEmail, buildVerificationEmail } from '@/lib/mailer';
import { hashPassword, verifyPassword } from '@/lib/password';
import { getServices } from '@/services';
import * as AuthModel from './model';
import type { AuthRepository } from './repository';

export async function cleanupVerificationTokens(
  tokenRecordIds: readonly string[],
  authRepo: Pick<AuthRepository, 'deleteVerificationTokensByIds'> = getServices().authRepo,
): Promise<number> {
  if (tokenRecordIds.length === 0) {
    return 0;
  }
  try {
    await authRepo.deleteVerificationTokensByIds(tokenRecordIds);
    return 0;
  } catch {
    return tokenRecordIds.length;
  }
}

/** 原子更新密码、递增 sessionVersion 并吊销全部刷新会话 */
export async function setUserPasswordAndRevoke(userId: string, newPassword: string): Promise<void> {
  const passwordHash = await hashPassword(newPassword);
  await getServices().authRepo.withTransaction(async (txRepo) => {
    const updated = await txRepo.updateUser(userId, {
      passwordHash,
      bumpSessionVersion: true,
    });
    if (!updated) {
      throw new NotFoundError('User not found');
    }
    await txRepo.revokeAllUserSessions(userId, new Date());
  });
}

export type AccessTokenSigner = (payload: {
  sub: string;
  email: string;
  role: UserRow['role'];
  sv: number;
}) => Promise<string>;

export interface ClientMeta {
  userAgent: string | null;
  ip: string | null;
}

function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

function generateOtpCode(): string {
  return String(randomInt(0, 10 ** AUTH_TOKEN.OTP_LENGTH)).padStart(AUTH_TOKEN.OTP_LENGTH, '0');
}

function hashOtp(purpose: VerificationPurpose, email: string, otp: string): string {
  return sha256Hex(`${purpose}:${email}:${otp}`);
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function hashVerificationInput(
  purpose: VerificationPurpose,
  input: { token: string } | { email: string; otp: string },
): string {
  return 'token' in input ? sha256Hex(input.token) : hashOtp(purpose, normalizeEmail(input.email), input.otp);
}

async function issueTokens(
  user: UserRow,
  signAccess: AccessTokenSigner,
  meta: ClientMeta,
): Promise<AuthModel.AuthTokensResponse> {
  const { authRepo } = getServices();
  const refreshToken = generateOpaqueToken();
  const expiresAt = addDays(new Date(), env.REFRESH_TOKEN_TTL_DAYS, { in: utc });

  await authRepo.createRefreshSession({
    id: generateUuidV7(),
    userId: user.id,
    tokenHash: sha256Hex(refreshToken),
    expiresAt,
    userAgent: meta.userAgent,
    ip: meta.ip,
  });

  const accessToken = await signAccess({
    sub: user.id,
    email: user.email,
    role: user.role,
    sv: user.sessionVersion,
  });

  return {
    accessToken,
    refreshToken,
    tokenType: 'Bearer',
    expiresIn: env.JWT_ACCESS_TTL,
    user: AuthModel.toPublicUser(user),
  };
}

/** 创建链接 Token 与 6 位 OTP 双凭证，通过 services.dispatchEmail 派发（失败时补偿清理） */
async function sendDualVerification(user: UserRow, purpose: VerificationPurpose, ttlSeconds: number): Promise<void> {
  const { authRepo, dispatchEmail } = getServices();
  const now = new Date();
  const rawToken = generateOpaqueToken();
  const otp = generateOtpCode();
  const expiresAt = addSeconds(now, ttlSeconds, { in: utc });
  const tokenRecordId = generateUuidV7();
  const otpRecordId = generateUuidV7();

  await authRepo.createVerificationTokens([
    {
      id: tokenRecordId,
      userId: user.id,
      purpose,
      tokenHash: sha256Hex(rawToken),
      expiresAt,
    },
    {
      id: otpRecordId,
      userId: user.id,
      purpose,
      tokenHash: hashOtp(purpose, user.email, otp),
      expiresAt: addSeconds(now, AUTH_TOKEN.OTP_TTL_SECONDS, { in: utc }),
    },
  ]);

  const message =
    purpose === 'verify_email'
      ? buildVerificationEmail({ to: user.email, name: user.name, token: rawToken, otp })
      : buildPasswordResetEmail({ to: user.email, name: user.name, token: rawToken, otp });

  const tokenRecordIds = [tokenRecordId, otpRecordId];
  try {
    await dispatchEmail(message, { tokenRecordIds });
  } catch (error) {
    await cleanupVerificationTokens(tokenRecordIds, authRepo);
    throw error;
  }
}

export async function getSessionUser(userId: string): Promise<AuthModel.PublicUser> {
  return findActivePublicUser(userId);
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
  const now = new Date();
  const user = await authRepo.createUser({
    id: generateUuidV7(),
    email,
    passwordHash,
    name: input.name.trim(),
    bio: null,
    role: 'user',
    status: 'active',
    emailVerifiedAt: null,
    sessionVersion: 1,
    createdAt: now,
    updatedAt: now,
  });

  await sendDualVerification(user, 'verify_email', AUTH_TOKEN.VERIFY_TOKEN_TTL_SECONDS);
  return issueTokens(user, signAccess, meta);
}

export async function signInEmail(
  input: AuthModel.SignInEmailPost['Body'],
  signAccess: AccessTokenSigner,
  meta: ClientMeta,
  requireAdmin = false,
): Promise<AuthModel.AuthTokensResponse> {
  const email = normalizeEmail(input.email);
  const user = await getServices().authRepo.findUserByEmail(email);
  if (!user) {
    throw new UnauthorizedError('Invalid email or password');
  }
  const valid = await verifyPassword(input.password, user.passwordHash);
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
  const { authRepo } = getServices();
  const tokenHash = sha256Hex(refreshToken);
  const found = await authRepo.findRefreshSessionWithUserByHash(tokenHash);
  if (!found) {
    throw new InvalidTokenError('Invalid refresh token');
  }
  const { session, user } = found;
  const now = new Date();
  if (session.revokedAt) {
    await authRepo.revokeAllUserSessions(session.userId, now);
    throw new InvalidTokenError('Refresh token has been revoked');
  }
  if (!isAfter(session.expiresAt, now)) {
    await authRepo.revokeRefreshSessionByHash(tokenHash, now, session.userId);
    throw new InvalidTokenError('Refresh token has expired');
  }

  if (user.status !== 'active') {
    await authRepo.revokeAllUserSessions(session.userId, now);
    throw new InvalidTokenError('Account is no longer active');
  }
  if (requireAdmin && !isAdminRole(user.role)) {
    await authRepo.revokeAllUserSessions(session.userId, now);
    throw new ForbiddenError('Administrator privileges required');
  }

  // 原子抢占轮换权，防止并发刷新同时签发两对新令牌
  const claimed = await authRepo.revokeRefreshSessionByHash(tokenHash, now, session.userId);
  if (!claimed) {
    await authRepo.revokeAllUserSessions(session.userId, now);
    throw new InvalidTokenError('Refresh token has been revoked');
  }
  return issueTokens(user, signAccess, meta);
}

export async function signOut(userId: string, refreshToken?: string): Promise<void> {
  const { authRepo } = getServices();
  const now = new Date();
  if (refreshToken) {
    await authRepo.revokeRefreshSessionByHash(sha256Hex(refreshToken), now, userId);
    return;
  }
  await authRepo.revokeAllUserSessions(userId, now);
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
  const { authRepo } = getServices();
  const user = await authRepo.findUserById(userId);
  if (!user) {
    throw new UnauthorizedError('Authentication required');
  }
  const ok = await verifyPassword(currentPassword, user.passwordHash);
  if (!ok) {
    throw new UnauthorizedError('Current password is incorrect');
  }
  await setUserPasswordAndRevoke(userId, newPassword);
}

export async function verifyEmail(input: AuthModel.VerifyEmailPost['Body']): Promise<void> {
  const hash = hashVerificationInput('verify_email', input);
  const now = new Date();
  await getServices().authRepo.withTransaction(async (txRepo) => {
    const record = await txRepo.consumeVerificationToken(hash, 'verify_email', now);
    if (!record) {
      throw new InvalidTokenError('Invalid or expired verification credential');
    }
    await txRepo.invalidateUserVerificationTokens(record.userId, 'verify_email', now);
    await txRepo.updateUser(record.userId, { emailVerifiedAt: now });
  });
}

export async function resendVerification(emailInput: string): Promise<void> {
  const email = normalizeEmail(emailInput);
  const user = await getServices().authRepo.findUserByEmail(email);
  if (!user || user.emailVerifiedAt) {
    return;
  }
  await sendDualVerification(user, 'verify_email', AUTH_TOKEN.VERIFY_TOKEN_TTL_SECONDS);
}

export async function forgotPassword(emailInput: string): Promise<void> {
  const email = normalizeEmail(emailInput);
  const user = await getServices().authRepo.findUserByEmail(email);
  if (!user || user.status !== 'active') {
    return;
  }
  await sendDualVerification(user, 'reset_password', AUTH_TOKEN.RESET_TOKEN_TTL_SECONDS);
}

export async function resetPassword(input: AuthModel.ResetPasswordPost['Body']): Promise<void> {
  const hash = hashVerificationInput('reset_password', input);
  const now = new Date();
  const passwordHash = await hashPassword(input.newPassword);
  await getServices().authRepo.withTransaction(async (txRepo) => {
    const record = await txRepo.consumeVerificationToken(hash, 'reset_password', now);
    if (!record) {
      throw new InvalidTokenError('Invalid or expired reset credential');
    }
    await txRepo.invalidateUserVerificationTokens(record.userId, 'reset_password', now);
    await txRepo.updateUser(record.userId, {
      passwordHash,
      bumpSessionVersion: true,
    });
    await txRepo.revokeAllUserSessions(record.userId, now);
  });
}
