import { t, type UnwrapModels } from 'elysia';
import { USER_ROLES, USER_STATUSES } from '@/db/schema/users';
import { PublicUserSchema, type PublicUser, toPublicUser } from '@/features/users/model';
import { createPaginatedResponseSchema } from '@/lib/pagination';

export { PublicUserSchema, type PublicUser, toPublicUser };

const UserIdParams = t.Object({
  id: t.String({ format: 'uuid' }),
});

export const UsersGet = {
  Response: createPaginatedResponseSchema(t.Partial(PublicUserSchema)),
};
export type UsersGet = UnwrapModels<typeof UsersGet>;

export const UsersPost = {
  Body: t.Object(
    {
      email: t.String({ format: 'email', maxLength: 255 }),
      password: t.String({ minLength: 8, maxLength: 128, pattern: '\\S' }),
      name: t.String({ minLength: 1, maxLength: 100 }),
      bio: t.Optional(t.Nullable(t.String({ maxLength: 500 }))),
      role: t.Optional(t.UnionEnum(USER_ROLES)),
      status: t.Optional(t.UnionEnum(USER_STATUSES)),
      emailVerified: t.Optional(t.Boolean()),
    },
    { additionalProperties: false },
  ),
  Response: PublicUserSchema,
};
export type UsersPost = UnwrapModels<typeof UsersPost>;

export const UserByIdGet = {
  Params: UserIdParams,
  Response: PublicUserSchema,
};
export type UserByIdGet = UnwrapModels<typeof UserByIdGet>;

export const UserByIdPatch = {
  Params: UserIdParams,
  Body: t.Object(
    {
      name: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
      bio: t.Optional(t.Nullable(t.String({ maxLength: 500 }))),
      email: t.Optional(t.String({ format: 'email', maxLength: 255 })),
      role: t.Optional(t.UnionEnum(USER_ROLES)),
      status: t.Optional(t.UnionEnum(USER_STATUSES)),
    },
    { additionalProperties: false },
  ),
  Response: PublicUserSchema,
};
export type UserByIdPatch = UnwrapModels<typeof UserByIdPatch>;

export const UserPasswordPatch = {
  Params: UserIdParams,
  Body: t.Object(
    {
      newPassword: t.String({ minLength: 8, maxLength: 128, pattern: '\\S' }),
    },
    { additionalProperties: false },
  ),
};
export type UserPasswordPatch = UnwrapModels<typeof UserPasswordPatch>;

export const UserByIdDelete = {
  Params: UserIdParams,
};
export type UserByIdDelete = UnwrapModels<typeof UserByIdDelete>;
