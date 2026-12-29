import { t, type UnwrapModels, type UnwrapSchema } from 'elysia';
import { env } from '@/config/env';
import type { MediaRow } from '@/db/schema/media';
import { createPaginatedResponseSchema, PaginationQuerySchema } from '@/lib/pagination';

export const IMAGE_EXTENSION_MIME_MAP = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
} as const;

export const MEDIA_EXTENSION_MIME_MAP = {
  ...IMAGE_EXTENSION_MIME_MAP,
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
} as const;

export const SAFE_FOLDER_REGEX = /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/u;

export const ALLOWED_MEDIA_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
] as const;

export const ALLOWED_MEDIA_EXTENSIONS = Object.keys(MEDIA_EXTENSION_MIME_MAP);
export const ALLOWED_MEDIA_MIME_SET = new Set<string>(ALLOWED_MEDIA_MIME_TYPES);
export const ALLOWED_IMAGE_EXTENSIONS = Object.keys(IMAGE_EXTENSION_MIME_MAP);
export const ALLOWED_IMAGE_MIME_TYPES = new Set<string>(Object.values(IMAGE_EXTENSION_MIME_MAP));

export const MediaResourceSchema = t.Object({
  id: t.String(),
  ownerId: t.String(),
  key: t.String(),
  bucket: t.String(),
  filename: t.String(),
  mimeType: t.String(),
  size: t.Integer(),
  url: t.String(),
  createdAt: t.String({ format: 'date-time' }),
});
export type MediaResource = UnwrapSchema<typeof MediaResourceSchema>;

export function toMediaResource(row: MediaRow, url: string): MediaResource {
  return {
    id: row.id,
    ownerId: row.ownerId,
    key: row.key,
    bucket: row.bucket,
    filename: row.filename,
    mimeType: row.mimeType,
    size: row.size,
    url,
    createdAt: row.createdAt.toISOString(),
  };
}

const MediaIdParams = t.Object({
  id: t.String({ format: 'uuid' }),
});

export function createMediaUploadBodySchema(maxBytes = env.MEDIA_MAX_FILE_SIZE) {
  return t.Object({
    file: t.File({
      maxSize: maxBytes,
      type: [...ALLOWED_MEDIA_MIME_TYPES],
    }),
  });
}

export const UploadPost = {
  Body: createMediaUploadBodySchema(),
  Response: MediaResourceSchema,
};
export type UploadPost = UnwrapModels<typeof UploadPost>;

export const PresignedUrlsPost = {
  Body: t.Object(
    {
      filename: t.String({ minLength: 1, maxLength: 200 }),
      contentType: t.String({ minLength: 3, maxLength: 120 }),
      folder: t.Optional(t.String({ minLength: 1, maxLength: 100 })),
      expiresIn: t.Optional(t.Integer({ minimum: 60, maximum: 3600 })),
    },
    { additionalProperties: false },
  ),
  Response: t.Object({
    uploadUrl: t.String(),
    key: t.String(),
    method: t.Literal('PUT'),
    expiresIn: t.Integer(),
    headers: t.Object({
      'content-type': t.String(),
    }),
    publicUrl: t.String(),
  }),
};
export type PresignedUrlsPost = UnwrapModels<typeof PresignedUrlsPost>;

export const ListGet = {
  Query: PaginationQuerySchema,
  Response: createPaginatedResponseSchema(MediaResourceSchema),
};
export type ListGet = UnwrapModels<typeof ListGet>;

export const ByIdGet = {
  Params: MediaIdParams,
  Response: MediaResourceSchema,
};
export type ByIdGet = UnwrapModels<typeof ByIdGet>;

export const ByIdDelete = {
  Params: MediaIdParams,
};
export type ByIdDelete = UnwrapModels<typeof ByIdDelete>;
