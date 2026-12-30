import { utc } from '@date-fns/utc';
import { format } from 'date-fns';
import { FILE } from '@/constants';
import type { MediaRow } from '@/db/schema/media';
import type { UserRole } from '@/db/schema/users';
import { PERMISSIONS, type Permission, hasPermission } from '@/lib/authz';
import { generateUuidV7 } from '@/lib/crypto';
import { ForbiddenError, NotFoundError, ValidationFailedError } from '@/lib/errors';
import { checkDeclaredFileType, sanitizeFileName } from '@/lib/file';
import { getAppLogger } from '@/lib/logger';
import { type PaginatedResponse, buildPaginatedResponse, normalizePagination } from '@/lib/pagination';
import { getServices } from '@/services';
import * as MediaModel from './model';

const log = getAppLogger('media');

function todayKeyPrefix(): string {
  return format(new Date(), 'yyyy/MM/dd', { in: utc });
}

function assertDeclaredFileType(
  filename: string,
  rawMimeType: string,
  options: {
    allowedExtensions: readonly string[];
    allowedMimeTypes: ReadonlySet<string>;
    extensionMimeMap: Readonly<Record<string, string>>;
    mimeErrorMessage: string;
    topLevelMessage: string;
  },
): { extension: string; mimeType: string } {
  const check = checkDeclaredFileType(
    filename,
    rawMimeType,
    {
      allowedExtensions: options.allowedExtensions,
      allowedMimeTypes: options.allowedMimeTypes,
    },
    options.extensionMimeMap,
  );
  if (!check.extensionAllowed || !check.mimeTypeAllowed) {
    throw new ValidationFailedError(
      {
        ...(check.extensionAllowed
          ? {}
          : { filename: [`Allowed extensions: ${options.allowedExtensions.join(', ')}`] }),
        ...(check.mimeTypeAllowed ? {} : { contentType: [options.mimeErrorMessage] }),
      },
      options.topLevelMessage,
    );
  }
  return { extension: check.extension, mimeType: check.mimeType };
}

async function getOwnedOrPermitted(
  actor: { id: string; role: UserRole },
  id: string,
  permission: Permission,
): Promise<MediaRow> {
  const row = await getServices().mediaRepo.findById(id);
  if (!row) {
    throw new NotFoundError('Media not found');
  }
  if (row.ownerId !== actor.id && !(await hasPermission(actor.role, permission))) {
    throw new ForbiddenError('Forbidden');
  }
  return row;
}

export function createPresignedUpload(ownerId: string, input: MediaModel.PresignedUrlsPost['Body']) {
  const folder = input.folder?.trim() || 'images';
  if (!MediaModel.SAFE_FOLDER_REGEX.test(folder)) {
    throw new ValidationFailedError({ folder: ['Invalid folder path'] }, 'Invalid folder path');
  }

  const { extension, mimeType } = assertDeclaredFileType(input.filename, input.contentType, {
    allowedExtensions: MediaModel.ALLOWED_IMAGE_EXTENSIONS,
    allowedMimeTypes: MediaModel.ALLOWED_IMAGE_MIME_TYPES,
    extensionMimeMap: MediaModel.IMAGE_EXTENSION_MIME_MAP,
    mimeErrorMessage: `Allowed MIME types matching extension: ${[...MediaModel.ALLOWED_IMAGE_MIME_TYPES].join(', ')}`,
    topLevelMessage: 'Only allowed image extensions and matching MIME types are permitted',
  });

  const { storage } = getServices();
  const key = `media/${folder}/${ownerId}/${todayKeyPrefix()}/${generateUuidV7()}.${extension}`;
  const expiresIn = input.expiresIn ?? 300;
  const uploadUrl = storage.presignPutUrl(key, mimeType, expiresIn);

  return {
    uploadUrl,
    key,
    method: 'PUT' as const,
    expiresIn,
    headers: {
      'content-type': mimeType,
    },
    publicUrl: storage.getPublicUrl(key),
  };
}

export async function upload(ownerId: string, file: File): Promise<MediaModel.MediaResource> {
  const safeName = sanitizeFileName(file.name);
  const { extension, mimeType } = assertDeclaredFileType(safeName, file.type || FILE.DEFAULT_MIME_TYPE, {
    allowedExtensions: MediaModel.ALLOWED_MEDIA_EXTENSIONS,
    allowedMimeTypes: MediaModel.ALLOWED_MEDIA_MIME_SET,
    extensionMimeMap: MediaModel.MEDIA_EXTENSION_MIME_MAP,
    mimeErrorMessage: 'Declared MIME type does not match file extension',
    topLevelMessage: 'File extension and MIME type mismatch',
  });

  const { mediaRepo, storage } = getServices();
  const id = generateUuidV7();
  const key = `media/${todayKeyPrefix()}/${id}${extension ? `.${extension}` : ''}`;

  await storage.putObject({
    key,
    body: await file.arrayBuffer(),
    contentType: mimeType,
  });

  try {
    const row = await mediaRepo.create({
      id,
      ownerId,
      key,
      bucket: storage.bucket,
      filename: safeName,
      mimeType,
      size: file.size,
      createdAt: new Date(),
    });
    return MediaModel.toMediaResource(row, storage.presignGetUrl(row.key));
  } catch (error) {
    await storage.deleteObject(key).catch(() => undefined);
    throw error;
  }
}

export async function list(
  actor: { id: string; role: UserRole },
  paginationInput?: { page?: number; pageSize?: number },
): Promise<PaginatedResponse<MediaModel.MediaResource>> {
  const { mediaRepo, storage } = getServices();
  const { page, pageSize, limit, offset } = normalizePagination(paginationInput);
  const canReadAny = await hasPermission(actor.role, PERMISSIONS.MEDIA_READ_ANY);
  const { rows, total } = await mediaRepo.list({
    ...(canReadAny ? {} : { ownerId: actor.id }),
    limit,
    offset,
  });

  return buildPaginatedResponse(
    rows.map((row) => MediaModel.toMediaResource(row, storage.presignGetUrl(row.key))),
    page,
    pageSize,
    total,
  );
}

export async function getById(actor: { id: string; role: UserRole }, id: string): Promise<MediaModel.MediaResource> {
  const row = await getOwnedOrPermitted(actor, id, PERMISSIONS.MEDIA_READ_ANY);
  return MediaModel.toMediaResource(row, getServices().storage.presignGetUrl(row.key));
}

export async function remove(actor: { id: string; role: UserRole }, id: string): Promise<void> {
  const { mediaRepo, storage } = getServices();
  const row = await getOwnedOrPermitted(actor, id, PERMISSIONS.MEDIA_DELETE_ANY);
  // 先删数据库记录再删对象存储，避免并发删除返回 404 时误删或产生悬空元数据
  const deleted = await mediaRepo.delete(id);
  if (!deleted) {
    throw new NotFoundError('Media not found');
  }
  try {
    await storage.deleteObject(row.key);
  } catch (error) {
    // 数据库记录已删除，记录孤儿对象告警供后续清理，不向客户端返回易引起重复重试的 502
    log.warn('Failed to delete object from storage after DB removal', { err: error, mediaId: id, key: row.key });
  }
}
