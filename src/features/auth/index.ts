import { Elysia } from 'elysia';
import { env } from '@/config/env';
import { getClientIp } from '@/lib/request';
import type { createAuthPlugin } from '@/plugins/auth';
import * as AuthModel from './model';
import type { AuthService, ClientMeta } from './service';

function extractClientMeta(
  request: Request,
  server: { requestIP?: (req: Request) => { address?: string } | null } | null | undefined,
): ClientMeta {
  return {
    userAgent: request.headers.get('user-agent'),
    ip: getClientIp(request, server, env.TRUST_PROXY),
  };
}

export function createAuthRoutes(deps: { authPlugin: ReturnType<typeof createAuthPlugin>; authService: AuthService }) {
  const { authPlugin, authService } = deps;

  const userAuth = new Elysia({ name: 'auth-routes', prefix: '/v1/auth', tags: ['Auth'] })
    .use(authPlugin)
    .model({
      'auth.signUpEmail': AuthModel.SignUpEmailPost.Body,
      'auth.signInEmail': AuthModel.SignInEmailPost.Body,
      'auth.refresh': AuthModel.RefreshPost.Body,
      'auth.tokens': AuthModel.AuthTokensResponseSchema,
      'auth.user': AuthModel.PublicUserSchema,
    })
    .post(
      '/sign-up/email',
      {
        body: 'auth.signUpEmail',
        response: { 201: 'auth.tokens' },
        detail: { summary: 'Register with email and password (sends OTP + verification link)' },
      },
      async ({ body, accessJwt, request, server, status }) => {
        const result = await authService.signUpEmail(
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
        body: 'auth.signInEmail',
        response: 'auth.tokens',
        detail: { summary: 'Sign in with email and password' },
      },
      ({ body, accessJwt, request, server }) =>
        authService.signInEmail(body, (payload) => accessJwt.sign(payload), extractClientMeta(request, server), false),
    )
    .get(
      '/get-session',
      {
        requireAuth: true,
        response: AuthModel.SessionGet.Response,
        detail: { summary: 'Get current authenticated session user', security: [{ bearerAuth: [] }] },
      },
      async ({ authUser }) => ({
        user: await authService.getSessionUser(authUser.id),
      }),
    )
    .post(
      '/refresh',
      {
        body: 'auth.refresh',
        response: 'auth.tokens',
        detail: { summary: 'Rotate refresh token and issue new access token' },
      },
      ({ body, accessJwt, request, server }) =>
        authService.refresh(
          body.refreshToken,
          (payload) => accessJwt.sign(payload),
          extractClientMeta(request, server),
        ),
    )
    .post(
      '/sign-out',
      {
        requireAuth: true,
        body: AuthModel.SignOutPost.Body,
        detail: { summary: 'Sign out and revoke session', security: [{ bearerAuth: [] }] },
      },
      async ({ authUser, body, status }) => {
        await authService.signOut(authUser.id, body?.refreshToken);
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
        await authService.changePassword(authUser.id, body.currentPassword, body.newPassword);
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
        await authService.verifyEmail(body);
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
        await authService.resendVerification(body.email);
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
        await authService.forgotPassword(body.email);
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
        await authService.resetPassword(body);
        return status(204);
      },
    );

  const adminAuth = new Elysia({ name: 'admin-auth-routes', prefix: '/v1/admin/auth', tags: ['Auth'] })
    .use(authPlugin)
    .post(
      '/sign-in/email',
      {
        body: AuthModel.SignInEmailPost.Body,
        response: AuthModel.AuthTokensResponseSchema,
        detail: { summary: 'Sign in as administrator' },
      },
      ({ body, accessJwt, request, server }) =>
        authService.signInEmail(body, (payload) => accessJwt.sign(payload), extractClientMeta(request, server), true),
    )
    .post(
      '/refresh-token',
      {
        body: AuthModel.RefreshPost.Body,
        response: AuthModel.AuthTokensResponseSchema,
        detail: { summary: 'Rotate administrator refresh token' },
      },
      ({ body, accessJwt, request, server }) =>
        authService.refresh(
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
      ({ adminUser }) => authService.getSessionUser(adminUser.id),
    )
    .patch(
      '/password',
      {
        requireAdmin: true,
        body: AuthModel.AdminPasswordPatch.Body,
        detail: { summary: 'Change current administrator password', security: [{ bearerAuth: [] }] },
      },
      async ({ adminUser, body, status }) => {
        await authService.changePassword(adminUser.id, body.currentPassword, body.newPassword);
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
        await authService.signOut(adminUser.id, body?.refreshToken);
        return status(204);
      },
    );

  return new Elysia({ name: 'auth-module' }).use(userAuth).use(adminAuth);
}
