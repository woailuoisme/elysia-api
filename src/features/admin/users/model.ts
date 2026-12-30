import { t, type UnwrapModels } from 'elysia';
import {
  PasswordSchema,
  PublicUserSchema,
  UserIdParams,
  userInsertSchema,
  userUpdateSchema,
} from '@/features/shared/users/model';
import { createPaginatedResponseSchema } from '@/lib/pagination';

const adminCreateFields = t.Pick(userInsertSchema, ['email', 'name', 'image', 'bio', 'role', 'status']);

export const UsersGet = {
  Response: createPaginatedResponseSchema(t.Partial(PublicUserSchema)),
};
export type UsersGet = UnwrapModels<typeof UsersGet>;

export const UsersPost = {
  Body: t.Object(
    {
      ...adminCreateFields.properties,
      password: PasswordSchema,
      emailVerified: t.Optional(
        t.Boolean({
          description: '是否直接将邮箱标记为已验证（默认 false）。',
          examples: [true],
        }),
      ),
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
  Body: t.Pick(userUpdateSchema, ['name', 'image', 'bio', 'email', 'role', 'status'], { additionalProperties: false }),
  Response: PublicUserSchema,
};
export type UserByIdPatch = UnwrapModels<typeof UserByIdPatch>;

export const UserPasswordPatch = {
  Params: UserIdParams,
  Body: t.Object(
    {
      newPassword: PasswordSchema,
    },
    { additionalProperties: false },
  ),
};
export type UserPasswordPatch = UnwrapModels<typeof UserPasswordPatch>;

export const UserByIdDelete = {
  Params: UserIdParams,
};
export type UserByIdDelete = UnwrapModels<typeof UserByIdDelete>;
