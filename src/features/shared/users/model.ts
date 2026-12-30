import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-orm/typebox';
import { t, type UnwrapModels, type UnwrapSchema } from 'elysia';
import { EMAIL_REGEX } from '@/constants';
import { type PublicUserRow, USER_ROLES, USER_STATUSES, users } from '@/db/schema/users';

const ROLE_ENUM_DESCRIPTIONS = {
  user: '普通用户',
  admin: '管理员',
  superadmin: '超级管理员',
} as const;

const STATUS_ENUM_DESCRIPTIONS = {
  active: '正常可用',
  disabled: '已禁用',
} as const;

const refineId = (schema: Parameters<typeof t.String>[0]) =>
  t.String({
    ...schema,
    description: '用户主键（UUIDv7）。',
    examples: ['019572d4-a6c8-78b1-8cf0-281b94c032a1'],
  });
const refineEmail = (schema: Parameters<typeof t.String>[0]) =>
  t.String({
    ...schema,
    format: 'email',
    pattern: EMAIL_REGEX.source,
    maxLength: 255,
    description: '电子邮箱地址（唯一，服务端统一规范为小写）。',
    examples: ['ada@example.com'],
  });
const refineName = (schema: Parameters<typeof t.String>[0]) =>
  t.String({
    ...schema,
    minLength: 1,
    maxLength: 100,
    pattern: '\\S',
    description: '显示名称（1–100 个字符，不能仅包含空白字符）。',
    examples: ['林徽因'],
  });
const refineImage = (schema: Parameters<typeof t.String>[0]) =>
  t.String({
    ...schema,
    minLength: 1,
    maxLength: 2048,
    format: 'uri',
    pattern: '^https?://\\S+$',
    description: '头像地址（仅支持 http/https URL，可传 null 置空）。',
    examples: ['https://cdn.example.com/avatars/ada.png'],
  });
const refineBio = (schema: Parameters<typeof t.String>[0]) =>
  t.String({
    ...schema,
    maxLength: 500,
    description: '个人简介（最多 500 个字符，可传 null 置空）。',
    examples: ['全栈工程师，专注于分布式系统与 API 设计。'],
  });
const refineRole = () =>
  t.UnionEnum(USER_ROLES, {
    description: '账号角色。',
    examples: ['user'],
    'x-enumDescriptions': ROLE_ENUM_DESCRIPTIONS,
  });
const refineStatus = () =>
  t.UnionEnum(USER_STATUSES, {
    description: '账号状态。',
    examples: ['active'],
    'x-enumDescriptions': STATUS_ENUM_DESCRIPTIONS,
  });
const refineVerifiedAt = () =>
  t.String({
    format: 'date-time',
    description: '邮箱验证完成时间（UTC ISO 8601，未验证为 null）。',
    examples: ['2026-12-30T06:00:00.000Z'],
  });
const refineCreatedAt = () =>
  t.String({
    format: 'date-time',
    description: '创建时间（UTC ISO 8601）。',
    examples: ['2026-12-30T05:30:00.000Z'],
  });
const refineUpdatedAt = () =>
  t.String({
    format: 'date-time',
    description: '最近更新时间（UTC ISO 8601）。',
    examples: ['2026-12-30T06:00:00.000Z'],
  });

export const EmailSchema = t.String({
  format: 'email',
  pattern: EMAIL_REGEX.source,
  maxLength: 255,
  description: '电子邮箱地址（服务端统一规范为小写）。',
  examples: ['ada@example.com'],
});

export const CurrentPasswordSchema = t.String({
  minLength: 1,
  maxLength: 128,
  description: '当前账号登录密码。',
  examples: ['StrongPass!2026'],
});

export const PasswordSchema = t.String({
  minLength: 8,
  maxLength: 128,
  pattern: '\\S',
  description: '登录密码（8–128 个字符，不能仅包含空白字符）。',
  examples: ['StrongPass!2026'],
});

export const userSelectSchema = createSelectSchema(users, {
  id: refineId,
  email: refineEmail,
  name: refineName,
  image: refineImage,
  bio: refineBio,
  role: refineRole,
  status: refineStatus,
  emailVerifiedAt: refineVerifiedAt,
  createdAt: refineCreatedAt,
  updatedAt: refineUpdatedAt,
});

export const userInsertSchema = createInsertSchema(users, {
  email: refineEmail,
  name: refineName,
  image: refineImage,
  bio: refineBio,
  role: refineRole,
  status: refineStatus,
});

export const userUpdateSchema = createUpdateSchema(users, {
  email: refineEmail,
  name: refineName,
  image: refineImage,
  bio: refineBio,
  role: refineRole,
  status: refineStatus,
});

export const UserIdParams = t.Pick(userSelectSchema, ['id']);

export const PublicUserSchema = t.Pick(userSelectSchema, [
  'id',
  'name',
  'email',
  'image',
  'bio',
  'role',
  'status',
  'emailVerifiedAt',
  'createdAt',
  'updatedAt',
]);
export type PublicUser = UnwrapSchema<typeof PublicUserSchema>;

export function toPublicUser(row: PublicUserRow): PublicUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    image: row.image,
    bio: row.bio,
    role: row.role,
    status: row.status,
    emailVerifiedAt: row.emailVerifiedAt ? row.emailVerifiedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const MeGet = {
  Response: PublicUserSchema,
};
export type MeGet = UnwrapModels<typeof MeGet>;

// PATCH 三态语义：缺省=保持原值、null=显式置空、非空值=覆盖更新
export const MePatch = {
  Body: t.Pick(userUpdateSchema, ['name', 'image', 'bio'], { additionalProperties: false }),
  Response: PublicUserSchema,
};
export type MePatch = UnwrapModels<typeof MePatch>;
