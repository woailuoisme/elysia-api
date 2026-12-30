import { t, type UnwrapModels } from 'elysia';
import {
  PasswordSchema,
  PublicUserSchema,
  type PublicUser,
  UserIdParams,
  toPublicUser,
  userInsertSchema,
  userUpdateSchema,
} from '@/features/users/model';
import { createPaginatedResponseSchema } from '@/lib/pagination';

export { PublicUserSchema, type PublicUser, toPublicUser };

const adminCreateFields = t.Pick(userInsertSchema, ['email', 'name', 'bio', 'role', 'status']);

export const UsersGet = {
  Response: createPaginatedResponseSchema(t.Partial(PublicUserSchema)),
};
export type UsersGet = UnwrapModels<typeof UsersGet>;

export const UsersPost = {
  Body: t.Object(
    {
      ...adminCreateFields.properties,
      password: PasswordSchema,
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
  Body: t.Pick(userUpdateSchema, ['name', 'bio', 'email', 'role', 'status'], { additionalProperties: false }),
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
