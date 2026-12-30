import { NotFoundError } from '@/lib/errors';
import { getServices } from '@/services';
import * as UsersModel from './model';

export async function findActivePublicUser(userId: string): Promise<UsersModel.PublicUser> {
  const user = await getServices().authRepo.findPublicUserById(userId);
  if (!user || user.status !== 'active') {
    throw new NotFoundError('User not found');
  }
  return UsersModel.toPublicUser(user);
}

export async function getMe(userId: string): Promise<UsersModel.MeGet['Response']> {
  return findActivePublicUser(userId);
}

export async function updateMe(
  userId: string,
  input: UsersModel.MePatch['Body'],
): Promise<UsersModel.MePatch['Response']> {
  const updated = await getServices().authRepo.updateUser(
    userId,
    {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
    },
    { requireActive: true },
  );
  if (!updated) {
    throw new NotFoundError('User not found');
  }
  return UsersModel.toPublicUser(updated);
}
