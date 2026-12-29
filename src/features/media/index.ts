import { Elysia } from 'elysia';
import type { createAuthPlugin } from '@/plugins/auth';
import * as MediaModel from './model';
import type { MediaService } from './service';

export function createMediaRoutes(deps: {
  authPlugin: ReturnType<typeof createAuthPlugin>;
  mediaService: MediaService;
}) {
  const { authPlugin, mediaService } = deps;

  return new Elysia({ name: 'media-routes', prefix: '/v1/media', tags: ['Media'] })
    .use(authPlugin)
    .post(
      '/',
      {
        requireAuth: true,
        body: MediaModel.UploadPost.Body,
        response: { 201: MediaModel.UploadPost.Response },
        detail: { summary: 'Upload a media file', security: [{ bearerAuth: [] }] },
      },
      async ({ authUser, body, status }) => {
        const resource = await mediaService.upload(authUser.id, body.file);
        return status(201, resource);
      },
    )
    .post(
      '/presigned-urls',
      {
        requireAuth: true,
        body: MediaModel.PresignedUrlsPost.Body,
        response: MediaModel.PresignedUrlsPost.Response,
        detail: {
          summary: 'Create a presigned PUT URL for direct client upload',
          security: [{ bearerAuth: [] }],
        },
      },
      ({ authUser, body }) => mediaService.createPresignedUpload(authUser.id, body),
    )
    .get(
      '/',
      {
        requireAuth: true,
        query: MediaModel.ListGet.Query,
        response: MediaModel.ListGet.Response,
        detail: { summary: 'List media files', security: [{ bearerAuth: [] }] },
      },
      ({ authUser, query }) => mediaService.list(authUser, query),
    )
    .get(
      '/:id',
      {
        requireAuth: true,
        params: MediaModel.ByIdGet.Params,
        response: MediaModel.ByIdGet.Response,
        detail: { summary: 'Get media metadata and presigned URL', security: [{ bearerAuth: [] }] },
      },
      ({ authUser, params }) => mediaService.getById(authUser, params.id),
    )
    .delete(
      '/:id',
      {
        requireAuth: true,
        params: MediaModel.ByIdDelete.Params,
        detail: { summary: 'Delete media file', security: [{ bearerAuth: [] }] },
      },
      async ({ authUser, params, status }) => {
        await mediaService.remove(authUser, params.id);
        return status(204);
      },
    );
}
