import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-orm/typebox';
import { t, type UnwrapModels, type UnwrapSchema } from 'elysia';
import { type PublicUserRow, users } from '@/db/schema/users';

const refineEmail = (schema: Parameters<typeof t.String>[0]) =>
  t.String({ ...schema, format: 'email', maxLength: 255 });
const refineName = (schema: Parameters<typeof t.String>[0]) =>
  t.String({ ...schema, minLength: 1, maxLength: 100, pattern: '\\S' });
const refineBio = (schema: Parameters<typeof t.String>[0]) => t.String({ ...schema, maxLength: 500 });
const isoDateTime = () => t.String({ format: 'date-time' });

export const PasswordSchema = t.String({ minLength: 8, maxLength: 128, pattern: '\\S' });

export const userSelectSchema = createSelectSchema(users, {
  email: refineEmail,
  name: refineName,
  bio: refineBio,
  emailVerifiedAt: isoDateTime,
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});

export const userInsertSchema = createInsertSchema(users, {
  email: refineEmail,
  name: refineName,
  bio: refineBio,
});

export const userUpdateSchema = createUpdateSchema(users, {
  email: refineEmail,
  name: refineName,
  bio: refineBio,
});

export const UserIdParams = t.Pick(userSelectSchema, ['id']);

export const PublicUserSchema = t.Pick(userSelectSchema, [
  'id',
  'email',
  'name',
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
  Body: t.Pick(userUpdateSchema, ['name', 'bio'], { additionalProperties: false }),
  Response: PublicUserSchema,
};
export type MePatch = UnwrapModels<typeof MePatch>;
