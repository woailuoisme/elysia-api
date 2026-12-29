import { t, type UnwrapModels, type UnwrapSchema } from 'elysia';
import { z } from 'zod';
import { PublicUserSchema, type PublicUser, toPublicUser } from '@/features/users/model';

export { PublicUserSchema, type PublicUser, toPublicUser };

export const AuthTokensResponseSchema = t.Object({
  accessToken: t.String(),
  refreshToken: t.String(),
  tokenType: t.Literal('Bearer'),
  expiresIn: t.String(),
  user: PublicUserSchema,
});
export type AuthTokensResponse = UnwrapSchema<typeof AuthTokensResponseSchema>;

// 登录密码不施加历史长度策略，避免未来修改最短密码规则时锁定存量用户
const SignInBody = t.Object(
  {
    email: t.String({ format: 'email', maxLength: 255 }),
    password: t.String({ minLength: 1, maxLength: 128 }),
  },
  { additionalProperties: false },
);

const RefreshBody = t.Object(
  {
    refreshToken: t.String({ minLength: 20, maxLength: 256 }),
  },
  { additionalProperties: false },
);

const SignOutBody = t.Optional(
  t.Object(
    {
      refreshToken: t.Optional(t.String({ minLength: 20, maxLength: 256 })),
    },
    { additionalProperties: false },
  ),
);

const EmailOnlyBody = t.Object(
  {
    email: t.String({ format: 'email', maxLength: 255 }),
  },
  { additionalProperties: false },
);

const NewPasswordSchema = z
  .string()
  .min(8)
  .max(128)
  .refine((value) => value.trim().length > 0, {
    error: 'Password cannot be only whitespace',
  });

// 跨字段校验场景使用 Zod 4 strictObject + refine({ error })
const ChangePasswordBody = z
  .strictObject({
    currentPassword: z.string().min(1).max(128),
    newPassword: NewPasswordSchema,
  })
  .refine((value) => value.currentPassword !== value.newPassword, {
    path: ['newPassword'],
    error: 'New password must differ from current password',
  });

export const SignUpEmailPost = {
  Body: t.Object(
    {
      email: t.String({ format: 'email', maxLength: 255 }),
      password: t.String({ minLength: 8, maxLength: 128 }),
      name: t.String({ minLength: 1, maxLength: 100 }),
    },
    { additionalProperties: false },
  ),
  Response: AuthTokensResponseSchema,
};
export type SignUpEmailPost = UnwrapModels<typeof SignUpEmailPost>;

export const SignInEmailPost = {
  Body: SignInBody,
  Response: AuthTokensResponseSchema,
};
export type SignInEmailPost = UnwrapModels<typeof SignInEmailPost>;

export const SessionGet = {
  Response: t.Object({ user: PublicUserSchema }),
};
export type SessionGet = UnwrapModels<typeof SessionGet>;

export const RefreshPost = {
  Body: RefreshBody,
  Response: AuthTokensResponseSchema,
};
export type RefreshPost = UnwrapModels<typeof RefreshPost>;

export const SignOutPost = {
  Body: SignOutBody,
};
export type SignOutPost = UnwrapModels<typeof SignOutPost>;

export const ChangePasswordPost = {
  Body: ChangePasswordBody,
};
export type ChangePasswordPost = UnwrapModels<typeof ChangePasswordPost>;

// 支持链接 token 或 email + 6 位 OTP 双模式验证邮箱
export const VerifyEmailPost = {
  Body: z.union([
    z.strictObject({
      token: z.string().min(20).max(256),
    }),
    z.strictObject({
      email: z.email().max(255),
      otp: z.string().regex(/^\d{6}$/, { error: 'OTP must be a 6-digit code' }),
    }),
  ]),
};
export type VerifyEmailPost = UnwrapModels<typeof VerifyEmailPost>;

export const ResendVerificationPost = {
  Body: EmailOnlyBody,
};
export type ResendVerificationPost = UnwrapModels<typeof ResendVerificationPost>;

export const ForgotPasswordPost = {
  Body: EmailOnlyBody,
};
export type ForgotPasswordPost = UnwrapModels<typeof ForgotPasswordPost>;

// 支持链接 token 或 email + 6 位 OTP 双模式重置密码
export const ResetPasswordPost = {
  Body: z.union([
    z.strictObject({
      token: z.string().min(20).max(256),
      newPassword: NewPasswordSchema,
    }),
    z.strictObject({
      email: z.email().max(255),
      otp: z.string().regex(/^\d{6}$/, { error: 'OTP must be a 6-digit code' }),
      newPassword: NewPasswordSchema,
    }),
  ]),
};
export type ResetPasswordPost = UnwrapModels<typeof ResetPasswordPost>;

export const AdminMeGet = {
  Response: PublicUserSchema,
};
export type AdminMeGet = UnwrapModels<typeof AdminMeGet>;

export const AdminPasswordPatch = {
  Body: ChangePasswordBody,
};
export type AdminPasswordPatch = UnwrapModels<typeof AdminPasswordPatch>;
