import type { AuthRepository } from '@/features/auth/repository';
import { NotFoundError } from '@/lib/errors';
import * as UsersModel from './model';

export class UsersService {
  private readonly repo: AuthRepository;

  constructor(repo: AuthRepository) {
    this.repo = repo;
  }

  async getMe(userId: string): Promise<UsersModel.MeGet['Response']> {
    const user = await this.repo.findUserById(userId);
    if (!user || user.status !== 'active') {
      throw new NotFoundError('User not found');
    }
    return UsersModel.toPublicUser(user);
  }

  async updateMe(userId: string, input: UsersModel.MePatch['Body']): Promise<UsersModel.MePatch['Response']> {
    const existing = await this.repo.findUserById(userId);
    if (!existing || existing.status !== 'active') {
      throw new NotFoundError('User not found');
    }
    const updated = await this.repo.updateUser(userId, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.bio !== undefined ? { bio: input.bio } : {}),
    });
    if (!updated) {
      throw new NotFoundError('User not found');
    }
    return UsersModel.toPublicUser(updated);
  }
}
