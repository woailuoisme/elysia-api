import { Elysia } from 'elysia';
import type { createAuthPlugin } from '@/plugins/auth';
import * as UsersModel from './model';
import type { UsersService } from './service';

export function createUsersRoutes(params: {
  authPlugin: ReturnType<typeof createAuthPlugin>;
  usersService: UsersService;
}) {
  const { authPlugin, usersService } = params;

  return new Elysia({ name: 'users-routes', prefix: '/v1/users', tags: ['Users'] })
    .use(authPlugin)
    .model({
      'users.profile': UsersModel.MeGet.Response,
      'users.updateMe': UsersModel.MePatch.Body,
    })
    .get(
      '/me',
      {
        requireAuth: true,
        response: 'users.profile',
        detail: { summary: 'Get authenticated user profile', security: [{ bearerAuth: [] }] },
      },
      ({ authUser }) => usersService.getMe(authUser.id),
    )
    .patch(
      '/me',
      {
        requireAuth: true,
        body: 'users.updateMe',
        response: 'users.profile',
        detail: { summary: 'Update authenticated user profile (3-state PATCH)', security: [{ bearerAuth: [] }] },
      },
      ({ authUser, body }) => usersService.updateMe(authUser.id, body),
    );
}
