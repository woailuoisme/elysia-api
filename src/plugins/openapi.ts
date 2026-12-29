import { toOpenAPISchema } from '@elysia/openapi';
import { Elysia } from 'elysia';
import type { AnyElysia } from 'elysia/base';
import { escape as escapeHtml } from 'es-toolkit';
import { z } from 'zod';
import { env } from '@/config/env';
import { API_VERSION } from '@/constants';
import { version as APP_VERSION } from '../../package.json';

const OPENAPI_VERSION = '3.1.2' as const;
const DOCS_PATH = '/docs';
const SPEC_PATH = '/openapi.json';
const REDOC_CDN_URL = 'https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js';

function renderRedocHtml(title: string, specUrl: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <style>
      body { margin: 0; padding: 0; }
    </style>
  </head>
  <body>
    <redoc spec-url="${escapeHtml(specUrl)}"></redoc>
    <script type="module" src="${REDOC_CDN_URL}"></script>
  </body>
</html>`;
}

export function createOpenApiPlugin() {
  if (!env.OPENAPI_ENABLED) {
    return new Elysia({ name: 'openapi-disabled' });
  }

  const exclude = {
    paths: [DOCS_PATH, `${DOCS_PATH}/*`, SPEC_PATH],
  };
  const mapJsonSchema = {
    zod: z.toJSONSchema,
  };
  const documentation = {
    info: {
      title: env.APP_NAME,
      version: APP_VERSION,
      description: `RESTful JSON API (${API_VERSION}) — built with Elysia v2 & Bun.`,
    },
    servers: [
      {
        url: env.APP_URL,
        description: env.NODE_ENV,
      },
    ],
    tags: [
      { name: 'Health', description: 'Service metadata and liveness/readiness probes' },
      { name: 'Auth', description: 'Authentication and session lifecycle' },
      { name: 'Users', description: 'Authenticated user profile' },
      { name: 'Admin', description: 'Administrative operations' },
      { name: 'Media', description: 'Object storage uploads and management' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http' as const,
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
    },
  };

  let totalRoutes = 0;
  let cachedSchema: Record<string, unknown> | undefined;

  return (host: AnyElysia) => {
    const plugin = new Elysia({
      name: 'openapi-redoc',
    });

    if (env.OPENAPI_DOCS_ENABLED) {
      const redocPage = () =>
        new Response(renderRedocHtml(`${env.APP_NAME} API Docs`, SPEC_PATH), {
          headers: { 'content-type': 'text/html; charset=utf8' },
        });
      plugin.get(DOCS_PATH, { detail: { hide: true } }, redocPage);
    }

    plugin.get(SPEC_PATH, { detail: { hide: true } }, function openAPISchema() {
      if (totalRoutes === host.routes.length && cachedSchema) {
        return cachedSchema;
      }
      totalRoutes = host.routes.length;
      const { paths, components } = toOpenAPISchema(host, exclude, undefined, mapJsonSchema, OPENAPI_VERSION);
      cachedSchema = {
        ...documentation,
        openapi: OPENAPI_VERSION,
        paths,
        components: {
          ...documentation.components,
          schemas: components.schemas as Record<string, unknown>,
        },
      };
      return cachedSchema;
    });

    return host.use(plugin);
  };
}
