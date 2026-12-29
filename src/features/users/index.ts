import { Elysia } from 'elysia';
import { authPlugin } from '@/plugins/auth';
import * as UsersModel from './model';
import * as UsersService from './service';

export const users = new Elysia({ name: 'users-routes', prefix: '/v1/users', tags: ['Users'] })
  .use(authPlugin)
  .get(
    '/me',
    {
      requireAuth: true,
      response: UsersModel.MeGet.Response,
      detail: { summary: 'Get authenticated user profile', security: [{ bearerAuth: [] }] },
    },
    ({ authUser }) => UsersService.getMe(authUser.id),
  )
  .patch(
    '/me',
    {
      requireAuth: true,
      body: UsersModel.MePatch.Body,
      response: UsersModel.MePatch.Response,
      detail: { summary: 'Update authenticated user profile (3-state PATCH)', security: [{ bearerAuth: [] }] },
    },
    ({ authUser, body }) => UsersService.updateMe(authUser.id, body),
  );
