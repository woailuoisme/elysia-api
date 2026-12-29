import { Elysia } from 'elysia';
import { authPlugin } from '@/plugins/auth';
import * as MediaModel from './model';
import * as MediaService from './service';

export const media = new Elysia({ name: 'media-routes', prefix: '/v1/media', tags: ['Media'] })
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
      const resource = await MediaService.upload(authUser.id, body.file);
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
    ({ authUser, body }) => MediaService.createPresignedUpload(authUser.id, body),
  )
  .get(
    '/',
    {
      requireAuth: true,
      query: MediaModel.ListGet.Query,
      response: MediaModel.ListGet.Response,
      detail: { summary: 'List media files', security: [{ bearerAuth: [] }] },
    },
    ({ authUser, query }) => MediaService.list(authUser, query),
  )
  .get(
    '/:id',
    {
      requireAuth: true,
      params: MediaModel.ByIdGet.Params,
      response: MediaModel.ByIdGet.Response,
      detail: { summary: 'Get media metadata and presigned URL', security: [{ bearerAuth: [] }] },
    },
    ({ authUser, params }) => MediaService.getById(authUser, params.id),
  )
  .delete(
    '/:id',
    {
      requireAuth: true,
      params: MediaModel.ByIdDelete.Params,
      detail: { summary: 'Delete media file', security: [{ bearerAuth: [] }] },
    },
    async ({ authUser, params, status }) => {
      await MediaService.remove(authUser, params.id);
      return status(204);
    },
  );
