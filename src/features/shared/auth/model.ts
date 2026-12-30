import { t, type UnwrapModels, type UnwrapSchema } from 'elysia';
import { z } from 'zod';
import {
  CurrentPasswordSchema,
  EmailSchema,
  MePatch,
  PasswordSchema,
  PublicUserSchema,
  userInsertSchema,
} from '@/features/shared/users/model';

export const AuthTokensResponseSchema = t.Object({
  accessToken: t.String({
    description: 'JWT 访问令牌（有效期见 expiresIn）。',
    examples: ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...'],
  }),
  refreshToken: t.String({
    description: '用于轮换新令牌的刷新令牌（单次有效，重放将触发全会话吊销）。',
    examples: ['rt_9f8a7c6b5d4e3f2a1b0c9d8e7f6a5b4c'],
  }),
  tokenType: t.Literal('Bearer', { description: '令牌类型，固定为 Bearer。' }),
  expiresIn: t.String({ description: '访问令牌有效期。', examples: ['15m'] }),
  user: PublicUserSchema,
});
export type AuthTokensResponse = UnwrapSchema<typeof AuthTokensResponseSchema>;

export const SessionItemSchema = t.Object({
  id: t.String({
    format: 'uuid',
    description: '会话主键（UUIDv7）。',
    examples: ['019572d4-a6c8-78b1-8cf0-281b94c032a2'],
  }),
  userAgent: t.Nullable(
    t.String({
      description: '登录时的客户端 User-Agent。',
      examples: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7)'],
    }),
  ),
  ipAddress: t.Nullable(
    t.String({
      description: '登录时的客户端 IP 地址。',
      examples: ['203.0.113.10'],
    }),
  ),
  createdAt: t.String({
    format: 'date-time',
    description: '会话创建时间（UTC ISO 8601）。',
    examples: ['2026-12-30T05:30:00.000Z'],
  }),
  updatedAt: t.String({
    format: 'date-time',
    description: '会话最近更新时间（UTC ISO 8601）。',
    examples: ['2026-12-30T05:45:00.000Z'],
  }),
  expiresAt: t.String({
    format: 'date-time',
    description: '会话过期时间（UTC ISO 8601）。',
    examples: ['2027-01-29T05:30:00.000Z'],
  }),
  isCurrent: t.Boolean({
    description: '是否为当前请求所属会话。',
    examples: [true],
  }),
});
export type SessionItem = UnwrapSchema<typeof SessionItemSchema>;

// 登录密码不施加历史长度策略，避免未来修改最短密码规则时锁定存量用户
const SignInBody = t.Object(
  {
    email: EmailSchema,
    password: CurrentPasswordSchema,
  },
  { additionalProperties: false },
);

const RefreshTokenBody = t.Object(
  {
    refreshToken: t.String({
      minLength: 20,
      maxLength: 256,
      description: '待轮换的刷新令牌。',
      examples: ['rt_9f8a7c6b5d4e3f2a1b0c9d8e7f6a5b4c'],
    }),
  },
  { additionalProperties: false },
);

const SignOutBody = t.Optional(
  t.Object(
    {
      refreshToken: t.Optional(
        t.String({
          minLength: 20,
          maxLength: 256,
          description: '可选；指定待吊销的刷新令牌。省略时仅吊销当前访问令牌所属会话。',
          examples: ['rt_9f8a7c6b5d4e3f2a1b0c9d8e7f6a5b4c'],
        }),
      ),
    },
    { additionalProperties: false },
  ),
);

const EmailOnlyBody = t.Object(
  {
    email: EmailSchema,
  },
  { additionalProperties: false },
);

const NewPasswordSchema = z
  .string()
  .min(8)
  .max(128)
  .refine((value) => value.trim().length > 0, {
    error: 'Password cannot be only whitespace',
  })
  .describe('新密码（8–128 个字符，不能仅包含空白字符）。')
  .meta({ examples: ['NewStrongPass!2026'] });

// 跨字段校验场景使用 Zod 4 strictObject + refine({ error })
export const ChangePasswordBody = z
  .strictObject({
    currentPassword: z
      .string()
      .min(1)
      .max(128)
      .describe('当前登录密码。')
      .meta({ examples: ['StrongPass!2026'] }),
    newPassword: NewPasswordSchema,
  })
  .refine((value) => value.currentPassword !== value.newPassword, {
    path: ['newPassword'],
    error: 'New password must differ from current password',
  });

export const SignUpEmailPost = {
  Body: t.Object(
    {
      ...t.Pick(userInsertSchema, ['email', 'name', 'image']).properties,
      password: PasswordSchema,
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

export const RefreshTokenPost = {
  Body: RefreshTokenBody,
  Response: AuthTokensResponseSchema,
};
export type RefreshTokenPost = UnwrapModels<typeof RefreshTokenPost>;

export const SignOutPost = {
  Body: SignOutBody,
};
export type SignOutPost = UnwrapModels<typeof SignOutPost>;

export const ListSessionsGet = {
  Response: t.Array(SessionItemSchema, { description: '当前用户的全部活跃会话（按创建时间倒序）。' }),
};
export type ListSessionsGet = UnwrapModels<typeof ListSessionsGet>;

export const RevokeSessionPost = {
  Body: t.Object(
    {
      id: t.String({
        format: 'uuid',
        description: '待吊销的会话 ID（仅限当前用户所属会话）。',
        examples: ['019572d4-a6c8-78b1-8cf0-281b94c032a2'],
      }),
    },
    { additionalProperties: false },
  ),
};
export type RevokeSessionPost = UnwrapModels<typeof RevokeSessionPost>;

export const ChangePasswordPost = {
  Body: ChangePasswordBody,
};
export type ChangePasswordPost = UnwrapModels<typeof ChangePasswordPost>;

export const ChangeEmailPost = {
  Body: t.Object(
    {
      newEmail: EmailSchema,
    },
    { additionalProperties: false },
  ),
};
export type ChangeEmailPost = UnwrapModels<typeof ChangeEmailPost>;

export const UpdateUserPost = {
  Body: MePatch.Body,
  Response: MePatch.Response,
};
export type UpdateUserPost = UnwrapModels<typeof UpdateUserPost>;

export const DeleteUserPost = {
  Body: t.Object(
    {
      password: CurrentPasswordSchema,
    },
    { additionalProperties: false },
  ),
};
export type DeleteUserPost = UnwrapModels<typeof DeleteUserPost>;

const TokenCredentialSchema = z.strictObject({
  token: z
    .string()
    .min(20)
    .max(256)
    .describe('邮件链接携带的一次性验证令牌。')
    .meta({ examples: ['vt_0123456789abcdef0123456789abcdef'] }),
});

const OtpCredentialSchema = z.strictObject({
  email: z
    .email()
    .max(255)
    .describe('接收验证码的邮箱地址（换邮场景填写新邮箱）。')
    .meta({ examples: ['ada@example.com'] }),
  otp: z
    .string()
    .regex(/^\d{6}$/, { error: 'OTP must be a 6-digit code' })
    .describe('邮件中的 6 位数字验证码。')
    .meta({ examples: ['482910'] }),
});

// 支持链接 token 或 email + 6 位 OTP 双模式验证邮箱（涵盖注册验证与 change-email）
export const VerifyEmailPost = {
  Body: z.union([TokenCredentialSchema, OtpCredentialSchema]),
};
export type VerifyEmailPost = UnwrapModels<typeof VerifyEmailPost>;

export const SendVerificationEmailPost = {
  Body: EmailOnlyBody,
};
export type SendVerificationEmailPost = UnwrapModels<typeof SendVerificationEmailPost>;

export const RequestPasswordResetPost = {
  Body: EmailOnlyBody,
};
export type RequestPasswordResetPost = UnwrapModels<typeof RequestPasswordResetPost>;

// 支持链接 token 或 email + 6 位 OTP 双模式重置密码
export const ResetPasswordPost = {
  Body: z.union([
    TokenCredentialSchema.extend({ newPassword: NewPasswordSchema }),
    OtpCredentialSchema.extend({ newPassword: NewPasswordSchema }),
  ]),
};
export type ResetPasswordPost = UnwrapModels<typeof ResetPasswordPost>;
