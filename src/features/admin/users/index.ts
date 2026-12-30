import { Elysia, t } from 'elysia';
import { EXCEL } from '@/constants';
import { PERMISSIONS } from '@/lib/authz';
import { buildExcelDownloadHeaders } from '@/lib/excel';
import { type OpenApiParameterDoc } from '@/lib/openapi';
import { PaginationQuerySchema } from '@/lib/pagination';
import { authPlugin } from '@/plugins/auth';
import * as AdminModel from './model';
import * as AdminService from './service';

const USERS_FILTER_PARAMS: OpenApiParameterDoc[] = [
  {
    name: 'filter[email]',
    in: 'query',
    description: '按邮箱模糊过滤（不区分大小写，多值以英文逗号分隔）。',
    schema: { type: 'string', examples: ['ada@example.com'] },
  },
  {
    name: 'filter[name]',
    in: 'query',
    description: '按显示名称模糊过滤。',
    schema: { type: 'string', examples: ['林徽因'] },
  },
  {
    name: 'filter[role]',
    in: 'query',
    description: '按角色精确过滤（`user` / `admin` / `superadmin`，支持逗号多值）。',
    schema: { type: 'string', examples: ['user,admin'] },
  },
  {
    name: 'filter[status]',
    in: 'query',
    description: '按状态精确过滤（`active` / `disabled`）。',
    schema: { type: 'string', examples: ['active'] },
  },
  {
    name: 'filter[createdAt]',
    in: 'query',
    description: '按创建时间比较过滤（支持 `>`、`>=`、`<`、`<=`、`<>` 前缀）。',
    schema: { type: 'string', examples: ['>=2026-01-01'] },
  },
  {
    name: 'sort',
    in: 'query',
    description: '排序字段（默认 `-createdAt`，可选 `createdAt`、`updatedAt`、`email`、`name`，`-` 前缀表示降序）。',
    schema: { type: 'string', examples: ['-createdAt'] },
  },
  {
    name: 'search',
    in: 'query',
    description: '关键字检索（匹配 `email` 与 `name`）。',
    schema: { type: 'string', examples: ['ada'] },
  },
  {
    name: 'fields[users]',
    in: 'query',
    description: '稀疏字段集，按逗号分隔仅返回指定字段。',
    schema: { type: 'string', examples: ['id,email,name'] },
  },
];

// filter[*] / fields[users] / sort / search 由 parseQueryString 严格白名单解析，此处开放未知键以交由 Elysia 原生校验 page/pageSize（422）
const AdminUsersQuerySchema = t.Object(
  {
    page: PaginationQuerySchema.properties.page,
    pageSize: PaginationQuerySchema.properties.pageSize,
  },
  { additionalProperties: true },
);

export const adminUsers = new Elysia({ name: 'admin-users-routes', prefix: '/v1/admin', tags: ['用户管理'] })
  .use(authPlugin)
  .get(
    '/users',
    {
      requirePermission: PERMISSIONS.USERS_LIST,
      query: AdminUsersQuerySchema,
      response: AdminModel.UsersGet.Response,
      detail: {
        summary: '用户列表',
        description: '支持偏移分页、条件过滤、复合排序、关键字检索与稀疏字段集（禁止传入 `include`）。',
        parameters: USERS_FILTER_PARAMS,
        responses: {
          200: { description: '获取成功' },
        },
      },
    },
    ({ request, query }) => AdminService.listUsers(request.url, { page: query.page, pageSize: query.pageSize }),
  )
  .post(
    '/users',
    {
      requirePermission: PERMISSIONS.USERS_CREATE,
      body: AdminModel.UsersPost.Body,
      response: { 201: AdminModel.UsersPost.Response },
      detail: {
        summary: '创建用户',
        description: '由管理员直接创建用户与密码凭证；仅 `superadmin` 可创建 `superadmin` 账号。',
        responses: {
          201: { description: '创建成功' },
        },
      },
    },
    async ({ adminUser, body, status }) => {
      const created = await AdminService.createUser(adminUser.role, body);
      return status(201, created);
    },
  )
  .get(
    '/users/export',
    {
      requirePermission: PERMISSIONS.USERS_EXPORT,
      detail: {
        summary: '导出用户 Excel',
        description:
          '按筛选条件导出 `.xlsx` 工作簿（内建公式注入中和，上限 1000 行；超限时会设置 `x-export-truncated: true`）。',
        parameters: USERS_FILTER_PARAMS,
        responses: {
          200: {
            description: 'Excel 工作簿二进制流（`.xlsx`）',
            content: {
              [EXCEL.XLSX_MIME_TYPE]: {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
        },
      },
    },
    async ({ request }) => {
      const { buffer, truncated } = await AdminService.exportUsersExcel(request.url);
      const headers = buildExcelDownloadHeaders('users.xlsx');
      if (truncated) {
        headers['x-export-truncated'] = 'true';
      }
      return new Response(buffer, {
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
      detail: {
        summary: '用户详情',
        description: '按用户 ID 获取公开资料详情。',
        responses: {
          200: { description: '获取成功' },
        },
      },
    },
    ({ params }) => AdminService.getUser(params.id),
  )
  .patch(
    '/users/:id',
    {
      requirePermission: PERMISSIONS.USERS_UPDATE,
      params: AdminModel.UserByIdPatch.Params,
      body: AdminModel.UserByIdPatch.Body,
      response: AdminModel.UserByIdPatch.Response,
      detail: {
        summary: '更新用户',
        description: '遵循 PATCH 三态语义；变更邮箱、角色或禁用账号时将原子递增 `sessionVersion` 并吊销全部活跃会话。',
        responses: {
          200: { description: '更新成功' },
        },
      },
    },
    ({ adminUser, params, body }) => AdminService.updateUser(adminUser.role, params.id, body),
  )
  .patch(
    '/users/:id/password',
    {
      requirePermission: PERMISSIONS.USERS_UPDATE,
      params: AdminModel.UserPasswordPatch.Params,
      body: AdminModel.UserPasswordPatch.Body,
      detail: {
        summary: '重置用户密码',
        description: '强制重置目标用户密码并立即吊销其全部活跃会话；仅 `superadmin` 可操作 `superadmin` 账号。',
        responses: {
          204: { description: '密码已重置' },
        },
      },
    },
    async ({ adminUser, params, body, status }) => {
      await AdminService.resetUserPassword(adminUser.role, params.id, body.newPassword);
      return status(204);
    },
  )
  .delete(
    '/users/:id',
    {
      requirePermission: PERMISSIONS.USERS_DELETE,
      params: AdminModel.UserByIdDelete.Params,
      detail: {
        summary: '删除用户',
        description: '仅 `superadmin` 可调用，且禁止删除本人账号；级联清理凭证、会话与验证记录。',
        responses: {
          204: { description: '已删除' },
        },
      },
    },
    async ({ adminUser, params, status }) => {
      await AdminService.deleteUser(adminUser.id, adminUser.role, params.id);
      return status(204);
    },
  );
