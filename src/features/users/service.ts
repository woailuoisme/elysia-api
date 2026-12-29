import { NotFoundError } from '@/lib/errors';
import { getServices } from '@/services';
import * as UsersModel from './model';

export async function getMe(userId: string): Promise<UsersModel.MeGet['Response']> {
  const user = await getServices().authRepo.findUserById(userId);
  if (!user || user.status !== 'active') {
    throw new NotFoundError('User not found');
  }
  return UsersModel.toPublicUser(user);
}

export async function updateMe(
  userId: string,
  input: UsersModel.MePatch['Body'],
): Promise<UsersModel.MePatch['Response']> {
  const { authRepo } = getServices();
  const existing = await authRepo.findUserById(userId);
  if (!existing || existing.status !== 'active') {
    throw new NotFoundError('User not found');
  }
  const updated = await authRepo.updateUser(userId, {
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.bio !== undefined ? { bio: input.bio } : {}),
  });
  if (!updated) {
    throw new NotFoundError('User not found');
  }
  return UsersModel.toPublicUser(updated);
}
