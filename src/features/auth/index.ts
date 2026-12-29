import { Elysia } from 'elysia';
import { env } from '@/config/env';
import { getClientIp } from '@/lib/request';
import { authPlugin } from '@/plugins/auth';
import * as AuthModel from './model';
import * as AuthService from './service';

function extractClientMeta(
  request: Request,
  server: { requestIP?: (req: Request) => { address?: string } | null } | null | undefined,
): AuthService.ClientMeta {
  return {
    userAgent: request.headers.get('user-agent'),
    ip: getClientIp(request, server, env.TRUST_PROXY),
  };
}

const userAuth = new Elysia({ name: 'auth-routes', prefix: '/v1/auth', tags: ['Auth'] })
  .use(authPlugin)
  .post(
    '/sign-up/email',
    {
      body: AuthModel.SignUpEmailPost.Body,
      response: { 201: AuthModel.SignUpEmailPost.Response },
      detail: { summary: 'Register with email and password (sends OTP + verification link)' },
    },
    async ({ body, accessJwt, request, server, status }) => {
      const result = await AuthService.signUpEmail(
        body,
        (payload) => accessJwt.sign(payload),
        extractClientMeta(request, server),
      );
      return status(201, result);
    },
  )
  .post(
    '/sign-in/email',
    {
      body: AuthModel.SignInEmailPost.Body,
      response: AuthModel.SignInEmailPost.Response,
      detail: { summary: 'Sign in with email and password' },
    },
    ({ body, accessJwt, request, server }) =>
      AuthService.signInEmail(body, (payload) => accessJwt.sign(payload), extractClientMeta(request, server), false),
  )
  .get(
    '/get-session',
    {
      requireAuth: true,
      response: AuthModel.SessionGet.Response,
      detail: { summary: 'Get current authenticated session user', security: [{ bearerAuth: [] }] },
    },
    async ({ authUser }) => ({
      user: await AuthService.getSessionUser(authUser.id),
    }),
  )
  .post(
    '/refresh',
    {
      body: AuthModel.RefreshPost.Body,
      response: AuthModel.RefreshPost.Response,
      detail: { summary: 'Rotate refresh token and issue new access token' },
    },
    ({ body, accessJwt, request, server }) =>
      AuthService.refresh(body.refreshToken, (payload) => accessJwt.sign(payload), extractClientMeta(request, server)),
  )
  .post(
    '/sign-out',
    {
      requireAuth: true,
      body: AuthModel.SignOutPost.Body,
      detail: { summary: 'Sign out and revoke session', security: [{ bearerAuth: [] }] },
    },
    async ({ authUser, body, status }) => {
      await AuthService.signOut(authUser.id, body?.refreshToken);
      return status(204);
    },
  )
  .post(
    '/change-password',
    {
      requireAuth: true,
      body: AuthModel.ChangePasswordPost.Body,
      detail: { summary: 'Change password and revoke existing sessions', security: [{ bearerAuth: [] }] },
    },
    async ({ authUser, body, status }) => {
      await AuthService.changePassword(authUser.id, body.currentPassword, body.newPassword);
      return status(204);
    },
  )
  .post(
    '/verify-email',
    {
      body: AuthModel.VerifyEmailPost.Body,
      detail: { summary: 'Verify email address using link token or 6-digit OTP' },
    },
    async ({ body, status }) => {
      await AuthService.verifyEmail(body);
      return status(204);
    },
  )
  .post(
    '/resend-verification',
    {
      body: AuthModel.ResendVerificationPost.Body,
      detail: { summary: 'Resend verification OTP + link email (non-enumerating)' },
    },
    async ({ body, status }) => {
      await AuthService.resendVerification(body.email);
      return status(204);
    },
  )
  .post(
    '/forgot-password',
    {
      body: AuthModel.ForgotPasswordPost.Body,
      detail: { summary: 'Request password reset OTP + link email (non-enumerating)' },
    },
    async ({ body, status }) => {
      await AuthService.forgotPassword(body.email);
      return status(204);
    },
  )
  .post(
    '/reset-password',
    {
      body: AuthModel.ResetPasswordPost.Body,
      detail: { summary: 'Reset password using link token or 6-digit OTP' },
    },
    async ({ body, status }) => {
      await AuthService.resetPassword(body);
      return status(204);
    },
  );

const adminAuth = new Elysia({ name: 'admin-auth-routes', prefix: '/v1/admin/auth', tags: ['Auth'] })
  .use(authPlugin)
  .post(
    '/sign-in/email',
    {
      body: AuthModel.SignInEmailPost.Body,
      response: AuthModel.SignInEmailPost.Response,
      detail: { summary: 'Sign in as administrator' },
    },
    ({ body, accessJwt, request, server }) =>
      AuthService.signInEmail(body, (payload) => accessJwt.sign(payload), extractClientMeta(request, server), true),
  )
  .post(
    '/refresh-token',
    {
      body: AuthModel.RefreshPost.Body,
      response: AuthModel.RefreshPost.Response,
      detail: { summary: 'Rotate administrator refresh token' },
    },
    ({ body, accessJwt, request, server }) =>
      AuthService.refresh(
        body.refreshToken,
        (payload) => accessJwt.sign(payload),
        extractClientMeta(request, server),
        true,
      ),
  )
  .get(
    '/me',
    {
      requireAdmin: true,
      response: AuthModel.AdminMeGet.Response,
      detail: { summary: 'Get current administrator profile', security: [{ bearerAuth: [] }] },
    },
    ({ adminUser }) => AuthService.getSessionUser(adminUser.id),
  )
  .patch(
    '/password',
    {
      requireAdmin: true,
      body: AuthModel.AdminPasswordPatch.Body,
      detail: { summary: 'Change current administrator password', security: [{ bearerAuth: [] }] },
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
      detail: { summary: 'Sign out administrator session', security: [{ bearerAuth: [] }] },
    },
    async ({ adminUser, body, status }) => {
      await AuthService.signOut(adminUser.id, body?.refreshToken);
      return status(204);
    },
  );

export const auth = new Elysia({ name: 'auth-module' }).use(userAuth).use(adminAuth);
