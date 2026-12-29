import { t, type UnwrapModels, type UnwrapSchema } from 'elysia';
import { USER_ROLES, USER_STATUSES, type UserRow } from '@/db/schema/users';

export const PublicUserSchema = t.Object({
  id: t.String(),
  email: t.String({ format: 'email' }),
  name: t.String(),
  bio: t.Nullable(t.String()),
  role: t.UnionEnum(USER_ROLES),
  status: t.UnionEnum(USER_STATUSES),
  emailVerifiedAt: t.Nullable(t.String({ format: 'date-time' })),
  createdAt: t.String({ format: 'date-time' }),
  updatedAt: t.String({ format: 'date-time' }),
});
export type PublicUser = UnwrapSchema<typeof PublicUserSchema>;

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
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
  Body: t.Object(
    {
      name: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
      bio: t.Optional(t.Nullable(t.String({ maxLength: 500 }))),
    },
    { additionalProperties: false },
  ),
  Response: PublicUserSchema,
};
export type MePatch = UnwrapModels<typeof MePatch>;
