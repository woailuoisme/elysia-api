import { Elysia } from 'elysia';
import * as AuthModel from '@/features/shared/auth/model';
import * as AuthService from '@/features/shared/auth/service';
import * as UsersService from '@/features/shared/users/service';
import { authPlugin } from '@/plugins/auth';
import * as AdminAuthModel from './model';

export const adminAuth = new Elysia({ name: 'admin-auth-routes', prefix: '/v1/admin/auth', tags: ['管理认证'] })
  .use(authPlugin)
  .post(
    '/sign-in/email',
    {
      body: AuthModel.SignInEmailPost.Body,
      response: AuthModel.SignInEmailPost.Response,
      detail: {
        summary: '管理员登录',
        description: '仅允许 `admin` 或 `superadmin` 角色登录管理端，签发 JWT 与刷新令牌。',
        responses: {
          200: { description: '登录成功' },
        },
      },
    },
    ({ body, accessJwt, request, server }) =>
      AuthService.signInEmail(
        body,
        (payload) => accessJwt.sign(payload),
        AuthService.extractClientMeta(request, server),
        true,
      ),
  )
  .post(
    '/refresh-token',
    {
      body: AuthModel.RefreshTokenPost.Body,
      response: AuthModel.RefreshTokenPost.Response,
      detail: {
        summary: '轮换管理员令牌',
        description: '校验管理端角色并原子轮换刷新令牌；若账号被降级或禁用将吊销全部会话。',
        responses: {
          200: { description: '轮换成功' },
        },
      },
    },
    ({ body, accessJwt, request, server }) =>
      AuthService.refresh(
        body.refreshToken,
        (payload) => accessJwt.sign(payload),
        AuthService.extractClientMeta(request, server),
        true,
      ),
  )
  .get(
    '/me',
    {
      requireAdmin: true,
      response: AdminAuthModel.MeGet.Response,
      detail: {
        summary: '当前管理员资料',
        description: '实时校验管理员账号状态与会话版本后返回公开资料。',
        responses: {
          200: { description: '获取成功' },
        },
      },
    },
    ({ adminUser }) => UsersService.findActivePublicUser(adminUser.id),
  )
  .patch(
    '/password',
    {
      requireAdmin: true,
      body: AdminAuthModel.PasswordPatch.Body,
      detail: {
        summary: '修改管理员密码',
        description: '校验当前密码后更新凭证，递增 `sessionVersion` 并吊销全部活跃会话。',
        responses: {
          204: { description: '密码已更新，需重新登录' },
        },
      },
    },
    async ({ adminUser, body, status }) => {
      await AuthService.changePassword(adminUser.id, body.currentPassword, body.newPassword);
      return status(204);
    },
  )
  .post(
    '/sign-out',
    {
      requireAdmin: true,
      body: AuthModel.SignOutPost.Body,
      detail: {
        summary: '管理员登出',
        description: '传入 `refreshToken` 时吊销指定会话；省略时仅吊销当前 `sid` 会话。',
        responses: {
          204: { description: '已登出' },
        },
      },
    },
    async ({ adminUser, body, status }) => {
      await AuthService.signOut(adminUser.id, adminUser.sessionId, body?.refreshToken);
      return status(204);
    },
  );
