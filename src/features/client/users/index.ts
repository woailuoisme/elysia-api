import { Elysia } from 'elysia';
import * as UsersModel from '@/features/shared/users/model';
import * as UsersService from '@/features/shared/users/service';
import { authPlugin } from '@/plugins/auth';

export const clientUsers = new Elysia({ name: 'client-users-routes', prefix: '/v1/users', tags: ['用户'] })
  .use(authPlugin)
  .get(
    '/me',
    {
      requireAuth: true,
      response: UsersModel.MeGet.Response,
      detail: {
        summary: '获取个人资料',
        description: '返回当前登录用户的公开资料信息。',
        responses: {
          200: { description: '获取成功' },
        },
      },
    },
    ({ authUser }) => UsersService.findActivePublicUser(authUser.id),
  )
  .patch(
    '/me',
    {
      requireAuth: true,
      body: UsersModel.MePatch.Body,
      response: UsersModel.MePatch.Response,
      detail: {
        summary: '更新个人资料',
        description: '支持三态语义：字段缺省保持原值、显式传 `null` 置空、传具体值覆盖更新。',
        responses: {
          200: { description: '更新成功' },
        },
      },
    },
    ({ authUser, body }) => UsersService.updateMe(authUser.id, body),
  );
