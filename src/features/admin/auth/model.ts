import type { UnwrapModels } from 'elysia';
import { ChangePasswordBody } from '@/features/shared/auth/model';
import { PublicUserSchema } from '@/features/shared/users/model';

export const MeGet = {
  Response: PublicUserSchema,
};
export type MeGet = UnwrapModels<typeof MeGet>;

export const PasswordPatch = {
  Body: ChangePasswordBody,
};
export type PasswordPatch = UnwrapModels<typeof PasswordPatch>;
