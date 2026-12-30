import { Elysia } from 'elysia';
import * as AuthModel from '@/features/shared/auth/model';
import * as AuthService from '@/features/shared/auth/service';
import * as UsersService from '@/features/shared/users/service';
import { authPlugin } from '@/plugins/auth';

export const clientAuth = new Elysia({ name: 'client-auth-routes', prefix: '/v1/auth', tags: ['认证'] })
  .use(authPlugin)
  .post(
    '/sign-up/email',
    {
      body: AuthModel.SignUpEmailPost.Body,
      response: { 201: AuthModel.SignUpEmailPost.Response },
      detail: {
        summary: '邮箱注册',
        description: '原子创建用户与密码凭证，发送邮箱验证链接与 6 位 OTP，并签发初始令牌对。',
        responses: {
          201: { description: '注册成功并签发令牌' },
        },
      },
    },
    async ({ body, accessJwt, request, server, status }) => {
      const result = await AuthService.signUpEmail(
        body,
        (payload) => accessJwt.sign(payload),
        AuthService.extractClientMeta(request, server),
      );
      return status(201, result);
    },
  )
  .post(
    '/sign-in/email',
    {
      body: AuthModel.SignInEmailPost.Body,
      response: AuthModel.SignInEmailPost.Response,
      detail: {
        summary: '邮箱登录',
        description: '校验邮箱与密码，创建设备会话并签发 JWT（含 `sid` 会话 ID）与刷新令牌。',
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
        false,
      ),
  )
  .get(
    '/get-session',
    {
      requireAuth: true,
      response: AuthModel.SessionGet.Response,
      detail: {
        summary: '获取当前会话',
        description: '返回当前访问令牌对应的公开用户资料。',
        responses: {
          200: { description: '会话有效' },
        },
      },
    },
    async ({ authUser }) => ({
      user: await UsersService.findActivePublicUser(authUser.id),
    }),
  )
  .post(
    '/refresh-token',
    {
      body: AuthModel.RefreshTokenPost.Body,
      response: AuthModel.RefreshTokenPost.Response,
      detail: {
        summary: '轮换刷新令牌',
        description: '原子消费旧刷新令牌并签发新令牌对；检测到重放攻击时将级联吊销该用户全部活跃会话。',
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
      ),
  )
  .post(
    '/sign-out',
    {
      requireAuth: true,
      body: AuthModel.SignOutPost.Body,
      detail: {
        summary: '退出登录',
        description: '传入 `refreshToken` 时吊销指定会话；省略时仅吊销当前 `sid` 会话，不影响其他设备。',
        responses: {
          204: { description: '已登出' },
        },
      },
    },
    async ({ authUser, body, status }) => {
      await AuthService.signOut(authUser.id, authUser.sessionId, body?.refreshToken);
      return status(204);
    },
  )
  .get(
    '/list-sessions',
    {
      requireAuth: true,
      response: AuthModel.ListSessionsGet.Response,
      detail: {
        summary: '会话列表',
        description: '返回当前用户的全部活跃设备会话，标记 `isCurrent`，不泄露令牌哈希。',
        responses: {
          200: { description: '获取成功' },
        },
      },
    },
    ({ authUser }) => AuthService.listSessions(authUser.id, authUser.sessionId),
  )
  .post(
    '/revoke-session',
    {
      requireAuth: true,
      body: AuthModel.RevokeSessionPost.Body,
      detail: {
        summary: '吊销指定会话',
        description: '按会话 ID 吊销当前用户所属的单条活跃会话。',
        responses: {
          204: { description: '已吊销' },
        },
      },
    },
    async ({ authUser, body, status }) => {
      await AuthService.revokeSession(authUser.id, body.id);
      return status(204);
    },
  )
  .post(
    '/revoke-sessions',
    {
      requireAuth: true,
      detail: {
        summary: '吊销全部会话',
        description: '吊销当前用户的全部活跃设备会话（含当前会话）。',
        responses: {
          204: { description: '全部会话已吊销' },
        },
      },
    },
    async ({ authUser, status }) => {
      await AuthService.revokeAllSessions(authUser.id);
      return status(204);
    },
  )
  .post(
    '/revoke-other-sessions',
    {
      requireAuth: true,
      detail: {
        summary: '吊销其他会话',
        description: '保留当前 `sid` 会话，吊销其余全部活跃设备会话。',
        responses: {
          204: { description: '其他会话已吊销' },
        },
      },
    },
    async ({ authUser, status }) => {
      await AuthService.revokeOtherSessions(authUser.id, authUser.sessionId);
      return status(204);
    },
  )
  .post(
    '/update-user',
    {
      requireAuth: true,
      body: AuthModel.UpdateUserPost.Body,
      response: AuthModel.UpdateUserPost.Response,
      detail: {
        summary: '更新当前用户资料',
        description: '遵循 PATCH 三态语义：字段缺省保持原值、显式传 `null` 置空、传具体值覆盖更新。',
        responses: {
          200: { description: '更新成功' },
        },
      },
    },
    ({ authUser, body }) => UsersService.updateMe(authUser.id, body),
  )
  .post(
    '/change-email',
    {
      requireAuth: true,
      body: AuthModel.ChangeEmailPost.Body,
      detail: {
        summary: '申请更换邮箱',
        description:
          '向新邮箱发送验证链接与 6 位 OTP；与当前邮箱相同返回 400，若新邮箱已被占用则防枚举静默返回 204。确认换邮请调用 `POST /v1/auth/verify-email`。',
        responses: {
          204: { description: '已受理（防枚举）' },
        },
      },
    },
    async ({ authUser, body, status }) => {
      await AuthService.changeEmail(authUser.id, body.newEmail);
      return status(204);
    },
  )
  .post(
    '/change-password',
    {
      requireAuth: true,
      body: AuthModel.ChangePasswordPost.Body,
      detail: {
        summary: '修改密码',
        description: '校验原密码后更新凭证，同时递增 `sessionVersion` 并吊销全部活跃会话。',
        responses: {
          204: { description: '密码已更新，需重新登录' },
        },
      },
    },
    async ({ authUser, body, status }) => {
      await AuthService.changePassword(authUser.id, body.currentPassword, body.newPassword);
      return status(204);
    },
  )
  .post(
    '/delete-user',
    {
      requireAuth: true,
      body: AuthModel.DeleteUserPost.Body,
      detail: {
        summary: '注销当前账号',
        description: '校验当前密码后永久删除账号，并级联清理账户凭证、会话与验证记录。',
        responses: {
          204: { description: '账号已删除' },
        },
      },
    },
    async ({ authUser, body, status }) => {
      await AuthService.deleteUser(authUser.id, body.password);
      return status(204);
    },
  )
  .post(
    '/verify-email',
    {
      body: AuthModel.VerifyEmailPost.Body,
      detail: {
        summary: '验证邮箱或确认换邮',
        description:
          '支持 `token` 或 `email + otp` 双模式凭证，一次性核销并作废同批次兄弟凭证。换邮场景会原子更新邮箱、递增 `sessionVersion` 并吊销全部会话。',
        responses: {
          204: { description: '验证成功' },
        },
      },
    },
    async ({ body, status }) => {
      await AuthService.verifyEmail(body);
      return status(204);
    },
  )
  .post(
    '/send-verification-email',
    {
      body: AuthModel.SendVerificationEmailPost.Body,
      detail: {
        summary: '重发验证邮件',
        description: '仅对未验证邮箱发送新的验证链接与 6 位 OTP；未知或已验证邮箱均防枚举静默返回 204。',
        responses: {
          204: { description: '已受理（防枚举）' },
        },
      },
    },
    async ({ body, status }) => {
      await AuthService.sendVerificationEmail(body.email);
      return status(204);
    },
  )
  .post(
    '/request-password-reset',
    {
      body: AuthModel.RequestPasswordResetPost.Body,
      detail: {
        summary: '申请密码重置',
        description: '向正常状态账号发送重置链接与 6 位 OTP；账号不存在或禁用时防枚举静默返回 204。',
        responses: {
          204: { description: '已受理（防枚举）' },
        },
      },
    },
    async ({ body, status }) => {
      await AuthService.requestPasswordReset(body.email);
      return status(204);
    },
  )
  .post(
    '/reset-password',
    {
      body: AuthModel.ResetPasswordPost.Body,
      detail: {
        summary: '重置密码',
        description:
          '通过 `token` 或 `email + otp` 设置新密码，同时作废同用途凭证、递增 `sessionVersion` 并吊销全部会话。',
        responses: {
          204: { description: '密码已重置' },
        },
      },
    },
    async ({ body, status }) => {
      await AuthService.resetPassword(body);
      return status(204);
    },
  );
