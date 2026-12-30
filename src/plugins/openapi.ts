import { toOpenAPISchema } from '@elysia/openapi';
import { Elysia } from 'elysia';
import type { AnyElysia } from 'elysia/base';
import { escape as escapeHtml } from 'es-toolkit';
import { z } from 'zod';
import { env } from '@/config/env';
import { API_VERSION } from '@/constants';
import { NotFoundError } from '@/lib/errors';
import { DEFAULT_RESPONSE_DESCRIPTIONS, OPENAPI_TAG_GROUPS, OPENAPI_TAGS } from '@/lib/openapi';
import { version as APP_VERSION } from '../../package.json';

const OPENAPI_VERSION = '3.1.2' as const;
const DOCS_PATH = '/docs';
const SPEC_PATH = '/openapi.json';
const REDOC_CDN_URL = 'https://cdn.redoc.ly/redoc/v3.x/bundles/redoc.standalone.js';

const ENV_LABELS: Readonly<Record<string, string>> = {
  development: '开发环境',
  test: '测试环境',
  production: '生产环境',
};

const API_OVERVIEW_MARKDOWN = `统一 RESTful JSON API（版本 \`${API_VERSION}\`）。

## 鉴权
受保护接口须在请求头携带 \`Authorization: Bearer <accessToken>\`（仅限请求头）；客户端通过 \`POST /v1/auth/sign-in/email\`、管理端通过 \`POST /v1/admin/auth/sign-in/email\` 获取令牌。

## 约定
- **格式**：统一 \`application/json\`（\`UTF-8\`），导出接口返回 \`.xlsx\` 二进制流。
- **时间与 ID**：UTC ISO 8601（\`Z\` 结尾）；主键为 UUIDv7。
- **PATCH**：缺省保持原值，\`null\` 置空，具体值覆盖更新。

## 响应
- 分页返回 \`{ items, meta }\`，单资源直接返回对象，无内容操作返回 \`204\`。
- 错误统一返回 \`{ code, message }\`；\`422\` 附带字段级 \`errors\`。

## 查询
分页列表支持 \`page\` 与 \`pageSize\`；\`/v1/admin/users\` 另支持 \`filter[field]\`、\`sort\`、\`search\` 与 \`fields[users]\`。
业务写操作可选携带 UUID \`Idempotency-Key\`（认证接口除外）；受限流接口返回 \`X-RateLimit-*\`，超限 \`429\` 附带 \`Retry-After\`。`;

function renderRedocHtml(title: string, specUrl: string): string {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <style>
      body { margin: 0; padding: 0; }
      .menu-content a[href="https://redocly.com/redoc/"],
      .menu-content :has(> a[href="https://redocly.com/redoc/"]) {
        display: none;
      }
    </style>
  </head>
  <body>
    <redoc
      spec-url="${escapeHtml(specUrl)}"
      hide-schema-pattern
      hide-properties-prefix
      sort-required-props-first
      json-samples-expand-level="2"
      max-displayed-enum-values="5"
      sanitize
    ></redoc>
    <script type="module" src="${REDOC_CDN_URL}"></script>
  </body>
</html>`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 补齐 drizzle-orm/typebox 生成的字符串 enum 缺失的 type: "string"，避免 Redoc 渲染为 any */
function normalizeEnumTypes(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      normalizeEnumTypes(item);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  if (
    Array.isArray(node.enum) &&
    node.enum.length > 0 &&
    node.type === undefined &&
    node.enum.every((item) => typeof item === 'string')
  ) {
    node.type = 'string';
  }
  for (const value of Object.values(node)) {
    normalizeEnumTypes(value);
  }
}

function trimRequestContentTypes(operation: Record<string, unknown>): void {
  const requestBody = operation.requestBody;
  if (!isRecord(requestBody) || !isRecord(requestBody.content)) {
    return;
  }
  const content = requestBody.content;
  if (content['application/json'] !== undefined) {
    requestBody.content = { 'application/json': content['application/json'] };
  }
}

function promoteParameterDescriptions(operation: Record<string, unknown>): void {
  const params = operation.parameters;
  if (!Array.isArray(params)) {
    return;
  }
  for (const param of params) {
    if (!isRecord(param) || param.description !== undefined || !isRecord(param.schema)) {
      continue;
    }
    if (typeof param.schema.description === 'string') {
      param.description = param.schema.description;
    }
  }
}

function mergeRouteDetailResponses(operation: Record<string, unknown>, detailResponses: unknown): void {
  const opResponses: Record<string, unknown> = isRecord(operation.responses) ? { ...operation.responses } : {};
  if (isRecord(detailResponses)) {
    for (const [status, rawDoc] of Object.entries(detailResponses)) {
      if (!isRecord(rawDoc)) {
        continue;
      }
      const existing = opResponses[status];
      if (isRecord(existing)) {
        opResponses[status] = {
          ...existing,
          ...(typeof rawDoc.description === 'string' ? { description: rawDoc.description } : {}),
          ...(existing.content === undefined && rawDoc.content !== undefined ? { content: rawDoc.content } : {}),
        };
      } else {
        opResponses[status] = { ...rawDoc };
      }
    }
  }

  const successResponses: Record<string, unknown> = {};
  for (const [status, rawResp] of Object.entries(opResponses)) {
    // OpenAPI 文档仅展示 2xx 成功响应；错误模型统一在首页总览说明
    if (!/^2\d{2}$/u.test(status) || !isRecord(rawResp)) {
      continue;
    }
    // 拷贝后再改写 description，避免原地污染 route.hooks.detail.responses
    const nextResp = { ...rawResp };
    if (
      typeof nextResp.description === 'string' &&
      nextResp.description.startsWith('Response for status ') &&
      DEFAULT_RESPONSE_DESCRIPTIONS[status]
    ) {
      nextResp.description = DEFAULT_RESPONSE_DESCRIPTIONS[status];
    }
    successResponses[status] = nextResp;
  }

  operation.responses = successResponses;
}

function mergeRouteDetailParameters(operation: Record<string, unknown>, detailParameters: unknown): void {
  if (!Array.isArray(detailParameters) || detailParameters.length === 0) {
    return;
  }
  const existing: unknown[] = Array.isArray(operation.parameters) ? [...(operation.parameters as unknown[])] : [];
  for (const rawDoc of detailParameters) {
    if (!isRecord(rawDoc) || typeof rawDoc.name !== 'string' || typeof rawDoc.in !== 'string') {
      continue;
    }
    const matchIndex = existing.findIndex(
      (item) => isRecord(item) && item.name === rawDoc.name && item.in === rawDoc.in,
    );
    if (matchIndex >= 0 && isRecord(existing[matchIndex])) {
      const current = existing[matchIndex];
      existing[matchIndex] = {
        ...current,
        ...(typeof rawDoc.description === 'string' ? { description: rawDoc.description } : {}),
        ...(isRecord(current.schema) && isRecord(rawDoc.schema)
          ? { schema: { ...current.schema, ...rawDoc.schema } }
          : {}),
      };
    } else {
      existing.push(rawDoc);
    }
  }
  operation.parameters = existing;
}

/** 回填被 @elysia/openapi 覆盖的 detail.responses / detail.parameters，并统一收敛 Content-Type 与枚举类型 */
function postProcessOpenApiDocument(
  host: AnyElysia,
  paths: Record<string, unknown>,
  schemas: Record<string, unknown>,
): void {
  const detailByRoute = new Map<string, Record<string, unknown>>();
  for (const route of host.routes) {
    const hooks: unknown = route.hooks;
    const detail: unknown = isRecord(hooks) ? hooks.detail : undefined;
    if (!isRecord(detail) || detail.hide) {
      continue;
    }
    const openapiPath = route.path.replaceAll(/:([^/]+)/gu, '{$1}');
    detailByRoute.set(`${route.method.toLowerCase()} ${openapiPath}`, detail);
  }

  for (const [pathKey, pathItem] of Object.entries(paths)) {
    if (!isRecord(pathItem)) {
      continue;
    }
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!isRecord(operation)) {
        continue;
      }
      const detail = detailByRoute.get(`${method} ${pathKey}`);
      trimRequestContentTypes(operation);
      mergeRouteDetailResponses(operation, detail?.responses);
      mergeRouteDetailParameters(operation, detail?.parameters);
      promoteParameterDescriptions(operation);
    }
  }

  normalizeEnumTypes(paths);
  normalizeEnumTypes(schemas);
}

export const openApiPlugin = (() => {
  const mapJsonSchema = {
    zod: z.toJSONSchema,
  };
  const documentation = {
    info: {
      title: 'API',
      version: APP_VERSION,
      description: API_OVERVIEW_MARKDOWN,
    },
    servers: [
      {
        url: env.APP_URL,
        description: ENV_LABELS[env.NODE_ENV] ?? env.NODE_ENV,
      },
    ],
    tags: [...OPENAPI_TAGS],
    'x-tagGroups': OPENAPI_TAG_GROUPS.map((group) => ({ name: group.name, tags: [...group.tags] })),
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http' as const,
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: '在请求头携带 `Authorization: Bearer <accessToken>`；管理端每次请求实时校验账号状态与会话版本。',
        },
      },
    },
  };

  let cachedKey = '';
  let cachedSchema: Record<string, unknown> | undefined;

  return (host: AnyElysia) => {
    // 始终注册路由以确保 Elysia AOT 构建期预编译，运行期通过环境变量开关控制返回 200 或 404
    const plugin = new Elysia({
      name: 'openapi-redoc',
    });

    plugin.get(DOCS_PATH, { detail: { hide: true } }, () => {
      if (!env.OPENAPI_ENABLED || !env.OPENAPI_DOCS_ENABLED) {
        throw new NotFoundError('Resource not found');
      }
      return new Response(renderRedocHtml('API', SPEC_PATH), {
        headers: { 'content-type': 'text/html; charset=utf8' },
      });
    });

    plugin.get(SPEC_PATH, { detail: { hide: true } }, function openAPISchema() {
      if (!env.OPENAPI_ENABLED) {
        throw new NotFoundError('Resource not found');
      }
      const routeKey = host.routes.map((r) => `${r.method}:${r.path}`).join('|');
      if (routeKey === cachedKey && cachedSchema) {
        return cachedSchema;
      }
      cachedKey = routeKey;
      const { paths, components } = toOpenAPISchema(host, undefined, undefined, mapJsonSchema, OPENAPI_VERSION);
      const mergedSchemas = components.schemas as Record<string, unknown>;
      postProcessOpenApiDocument(host, paths, mergedSchemas);

      cachedSchema = {
        ...documentation,
        openapi: OPENAPI_VERSION,
        paths,
        components: {
          ...documentation.components,
          schemas: mergedSchemas,
        },
      };
      return cachedSchema;
    });

    return host.use(plugin);
  };
})();
