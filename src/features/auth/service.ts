import { randomBytes, randomInt } from 'node:crypto';
import { utc } from '@date-fns/utc';
import { addDays, addSeconds, isAfter } from 'date-fns';
import { env } from '@/config/env';
import { AUTH_TOKEN } from '@/constants';
import type { VerificationPurpose } from '@/db/schema/auth';
import type { UserRow } from '@/db/schema/users';
import { isAdminRole } from '@/lib/authz';
import { generateUuidV7, sha256Hex } from '@/lib/crypto';
import { ConflictError, ForbiddenError, InvalidTokenError, NotFoundError, UnauthorizedError } from '@/lib/errors';
import { type Mailer, buildPasswordResetEmail, buildVerificationEmail, dispatchEmail } from '@/lib/mailer';
import { hashPassword, verifyPassword } from '@/lib/password';
import * as AuthModel from './model';
import type { AuthRepository } from './repository';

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

export class AuthService {
  private readonly repo: AuthRepository;
  private readonly mailer: Mailer;
  private readonly refreshTokenTtlDays: number;
  private readonly accessTokenTtlLabel: string;

  constructor(deps: {
    repo: AuthRepository;
    mailer: Mailer;
    refreshTokenTtlDays?: number;
    accessTokenTtlLabel?: string;
  }) {
    this.repo = deps.repo;
    this.mailer = deps.mailer;
    this.refreshTokenTtlDays = deps.refreshTokenTtlDays ?? env.REFRESH_TOKEN_TTL_DAYS;
    this.accessTokenTtlLabel = deps.accessTokenTtlLabel ?? env.JWT_ACCESS_TTL;
  }

  private async issueTokens(
    user: UserRow,
    signAccess: AccessTokenSigner,
    meta: ClientMeta,
  ): Promise<AuthModel.AuthTokensResponse> {
    const refreshToken = generateOpaqueToken();
    const expiresAt = addDays(new Date(), this.refreshTokenTtlDays, { in: utc });

    await this.repo.createRefreshSession({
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
      expiresIn: this.accessTokenTtlLabel,
      user: AuthModel.toPublicUser(user),
    };
  }

  /** 创建链接 Token 与 6 位 OTP 双凭证，并通过后台邮件队列发送（失败时执行补偿删除） */
  private async sendDualVerification(user: UserRow, purpose: VerificationPurpose, ttlSeconds: number): Promise<void> {
    const now = new Date();
    const rawToken = generateOpaqueToken();
    const otp = generateOtpCode();
    const expiresAt = addSeconds(now, ttlSeconds, { in: utc });
    const tokenRecordId = generateUuidV7();
    const otpRecordId = generateUuidV7();

    await this.repo.createVerificationToken({
      id: tokenRecordId,
      userId: user.id,
      purpose,
      tokenHash: sha256Hex(rawToken),
      expiresAt,
    });
    await this.repo.createVerificationToken({
      id: otpRecordId,
      userId: user.id,
      purpose,
      tokenHash: hashOtp(purpose, user.email, otp),
      expiresAt: addSeconds(now, AUTH_TOKEN.OTP_TTL_SECONDS, { in: utc }),
    });

    const message =
      purpose === 'verify_email'
        ? buildVerificationEmail({ to: user.email, name: user.name, token: rawToken, otp })
        : buildPasswordResetEmail({ to: user.email, name: user.name, token: rawToken, otp });

    await dispatchEmail(this.mailer, message, {
      onFailure: async () => {
        await Promise.allSettled([
          this.repo.deleteVerificationTokenById(tokenRecordId),
          this.repo.deleteVerificationTokenById(otpRecordId),
        ]);
      },
    });
  }

  async getSessionUser(userId: string): Promise<AuthModel.PublicUser> {
    const user = await this.repo.findUserById(userId);
    if (!user || user.status !== 'active') {
      throw new NotFoundError('User not found');
    }
    return AuthModel.toPublicUser(user);
  }

  async signUpEmail(
    input: AuthModel.SignUpEmailPost['Body'],
    signAccess: AccessTokenSigner,
    meta: ClientMeta,
  ): Promise<AuthModel.AuthTokensResponse> {
    const email = normalizeEmail(input.email);
    const existing = await this.repo.findUserByEmail(email);
    if (existing) {
      throw new ConflictError('An account with this email already exists');
    }

    const passwordHash = await hashPassword(input.password);
    const now = new Date();
    const user = await this.repo.createUser({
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

    await this.sendDualVerification(user, 'verify_email', AUTH_TOKEN.VERIFY_TOKEN_TTL_SECONDS);
    return this.issueTokens(user, signAccess, meta);
  }

  async signInEmail(
    input: AuthModel.SignInEmailPost['Body'],
    signAccess: AccessTokenSigner,
    meta: ClientMeta,
    requireAdmin = false,
  ): Promise<AuthModel.AuthTokensResponse> {
    const email = normalizeEmail(input.email);
    const user = await this.repo.findUserByEmail(email);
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

    return this.issueTokens(user, signAccess, meta);
  }

  async refresh(
    refreshToken: string,
    signAccess: AccessTokenSigner,
    meta: ClientMeta,
    requireAdmin = false,
  ): Promise<AuthModel.AuthTokensResponse> {
    const tokenHash = sha256Hex(refreshToken);
    const session = await this.repo.findRefreshSessionByHash(tokenHash);
    if (!session) {
      throw new InvalidTokenError('Invalid refresh token');
    }
    const now = new Date();
    if (session.revokedAt) {
      await this.repo.revokeAllUserSessions(session.userId, now);
      throw new InvalidTokenError('Refresh token has been revoked');
    }
    if (!isAfter(session.expiresAt, now)) {
      await this.repo.revokeRefreshSessionByHash(tokenHash, now);
      throw new InvalidTokenError('Refresh token has expired');
    }

    const user = await this.repo.findUserById(session.userId);
    if (!user || user.status !== 'active') {
      await this.repo.revokeAllUserSessions(session.userId, now);
      throw new InvalidTokenError('Account is no longer active');
    }
    if (requireAdmin && !isAdminRole(user.role)) {
      await this.repo.revokeAllUserSessions(session.userId, now);
      throw new ForbiddenError('Administrator privileges required');
    }

    // 原子抢占轮换权，防止并发刷新同时签发两对新令牌
    const claimed = await this.repo.revokeRefreshSessionByHash(tokenHash, now, session.userId);
    if (!claimed) {
      await this.repo.revokeAllUserSessions(session.userId, now);
      throw new InvalidTokenError('Refresh token has been revoked');
    }
    return this.issueTokens(user, signAccess, meta);
  }

  async signOut(userId: string, refreshToken?: string): Promise<void> {
    const now = new Date();
    if (refreshToken) {
      await this.repo.revokeRefreshSessionByHash(sha256Hex(refreshToken), now, userId);
      return;
    }
    await this.repo.revokeAllUserSessions(userId, now);
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const user = await this.repo.findUserById(userId);
    if (!user) {
      throw new UnauthorizedError('Authentication required');
    }
    const ok = await verifyPassword(currentPassword, user.passwordHash);
    if (!ok) {
      throw new UnauthorizedError('Current password is incorrect');
    }
    const passwordHash = await hashPassword(newPassword);
    await this.repo.withTransaction(async (txRepo) => {
      await txRepo.updateUser(userId, {
        passwordHash,
        bumpSessionVersion: true,
      });
      await txRepo.revokeAllUserSessions(userId, new Date());
    });
  }

  async verifyEmail(input: AuthModel.VerifyEmailPost['Body']): Promise<void> {
    const hash = hashVerificationInput('verify_email', input);
    const now = new Date();
    await this.repo.withTransaction(async (txRepo) => {
      const record = await txRepo.consumeVerificationToken(hash, 'verify_email', now);
      if (!record) {
        throw new InvalidTokenError('Invalid or expired verification credential');
      }
      await txRepo.invalidateUserVerificationTokens(record.userId, 'verify_email', now);
      await txRepo.updateUser(record.userId, { emailVerifiedAt: now });
    });
  }

  async resendVerification(emailInput: string): Promise<void> {
    const email = normalizeEmail(emailInput);
    const user = await this.repo.findUserByEmail(email);
    if (!user || user.emailVerifiedAt) {
      return;
    }
    await this.sendDualVerification(user, 'verify_email', AUTH_TOKEN.VERIFY_TOKEN_TTL_SECONDS);
  }

  async forgotPassword(emailInput: string): Promise<void> {
    const email = normalizeEmail(emailInput);
    const user = await this.repo.findUserByEmail(email);
    if (!user || user.status !== 'active') {
      return;
    }
    await this.sendDualVerification(user, 'reset_password', AUTH_TOKEN.RESET_TOKEN_TTL_SECONDS);
  }

  async resetPassword(input: AuthModel.ResetPasswordPost['Body']): Promise<void> {
    const hash = hashVerificationInput('reset_password', input);
    const now = new Date();
    const passwordHash = await hashPassword(input.newPassword);
    await this.repo.withTransaction(async (txRepo) => {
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
}
