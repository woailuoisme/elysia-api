import { Elysia } from 'elysia';
import { PERMISSIONS } from '@/lib/authz';
import { BadRequestError } from '@/lib/errors';
import { buildExcelDownloadHeaders } from '@/lib/excel';
import type { createAuthPlugin } from '@/plugins/auth';
import * as AdminModel from './model';
import type { AdminUsersService } from './service';

function parsePositiveInt(raw: string | null, name: string): number | undefined {
  if (raw === null || raw.trim() === '') {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new BadRequestError(`Query parameter "${name}" must be a positive integer`);
  }
  return parsed;
}

function parsePaginationParams(url: string): { page?: number; pageSize?: number } {
  const { searchParams } = new URL(url);
  return {
    page: parsePositiveInt(searchParams.get('page'), 'page'),
    pageSize: parsePositiveInt(searchParams.get('pageSize'), 'pageSize'),
  };
}

export function createAdminRoutes(deps: {
  authPlugin: ReturnType<typeof createAuthPlugin>;
  adminUsersService: AdminUsersService;
}) {
  const { authPlugin, adminUsersService } = deps;

  return new Elysia({ name: 'admin-routes', prefix: '/v1/admin', tags: ['Admin'] })
    .use(authPlugin)
    .get(
      '/users',
      {
        requirePermission: PERMISSIONS.USERS_LIST,
        response: AdminModel.UsersGet.Response,
        detail: {
          summary: 'List users with pagination, filtering, sorting, and sparse fields',
          security: [{ bearerAuth: [] }],
        },
      },
      ({ request }) => adminUsersService.listUsers(request.url, parsePaginationParams(request.url)),
    )
    .post(
      '/users',
      {
        requirePermission: PERMISSIONS.USERS_CREATE,
        body: AdminModel.UsersPost.Body,
        response: { 201: AdminModel.UsersPost.Response },
        detail: {
          summary: 'Create user as administrator',
          security: [{ bearerAuth: [] }],
        },
      },
      async ({ adminUser, body, status }) => {
        const created = await adminUsersService.createUser(adminUser.role, body);
        return status(201, created);
      },
    )
    .get(
      '/users/export',
      {
        requirePermission: PERMISSIONS.USERS_EXPORT,
        detail: {
          summary: 'Export users list as Excel (.xlsx) with formula injection neutralization',
          security: [{ bearerAuth: [] }],
          responses: {
            200: {
              description: 'Excel workbook (.xlsx). Sets x-export-truncated: true if capped at 1000 rows.',
              content: {
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
                  schema: { type: 'string', format: 'binary' },
                },
              },
            },
          },
        },
      },
      async ({ request }) => {
        const { buffer, truncated } = await adminUsersService.exportUsersExcel(request.url);
        const headers = buildExcelDownloadHeaders('users.xlsx');
        if (truncated) {
          headers['x-export-truncated'] = 'true';
        }
        return new Response(new Uint8Array(buffer), {
          status: 200,
          headers,
        });
      },
    )
    .get(
      '/users/:id',
      {
        requirePermission: PERMISSIONS.USERS_READ,
        params: AdminModel.UserByIdGet.Params,
        response: AdminModel.UserByIdGet.Response,
        detail: { summary: 'Get user detail by ID', security: [{ bearerAuth: [] }] },
      },
      ({ params }) => adminUsersService.getUser(params.id),
    )
    .patch(
      '/users/:id',
      {
        requirePermission: PERMISSIONS.USERS_UPDATE,
        params: AdminModel.UserByIdPatch.Params,
        body: AdminModel.UserByIdPatch.Body,
        response: AdminModel.UserByIdPatch.Response,
        detail: {
          summary: 'Update user (email/status/role change revokes active sessions)',
          security: [{ bearerAuth: [] }],
        },
      },
      ({ adminUser, params, body }) => adminUsersService.updateUser(adminUser.role, params.id, body),
    )
    .patch(
      '/users/:id/password',
      {
        requirePermission: PERMISSIONS.USERS_UPDATE,
        params: AdminModel.UserPasswordPatch.Params,
        body: AdminModel.UserPasswordPatch.Body,
        detail: {
          summary: 'Reset user password and revoke all active sessions',
          security: [{ bearerAuth: [] }],
        },
      },
      async ({ adminUser, params, body, status }) => {
        await adminUsersService.resetUserPassword(adminUser.role, params.id, body.newPassword);
        return status(204);
      },
    )
    .delete(
      '/users/:id',
      {
        requirePermission: PERMISSIONS.USERS_DELETE,
        params: AdminModel.UserByIdDelete.Params,
        detail: { summary: 'Delete user (superadmin only)', security: [{ bearerAuth: [] }] },
      },
      async ({ adminUser, params, status }) => {
        await adminUsersService.deleteUser(adminUser.id, params.id);
        return status(204);
      },
    );
}
