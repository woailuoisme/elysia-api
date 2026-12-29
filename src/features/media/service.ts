import type { UserRole } from '@/db/schema/users';
import { PERMISSIONS, hasPermission } from '@/lib/authz';
import { generateUuidV7 } from '@/lib/crypto';
import { ForbiddenError, NotFoundError, ValidationFailedError } from '@/lib/errors';
import { checkDeclaredFileType, getFileExtension, sanitizeFileName } from '@/lib/file';
import { type PaginatedResponse, buildPaginatedResponse, normalizePagination } from '@/lib/pagination';
import type { StorageService } from '@/lib/storage';
import * as MediaModel from './model';
import type { MediaRepository } from './repository';

export class MediaService {
  private readonly repo: MediaRepository;
  private readonly storage: StorageService;

  constructor(deps: { repo: MediaRepository; storage: StorageService }) {
    this.repo = deps.repo;
    this.storage = deps.storage;
  }

  private validateImageFileType(
    filename: string,
    rawMimeType: string,
    mimeErrorMessage: string,
    topLevelMessage: string,
  ): { extension: string; mimeType: string } {
    const check = checkDeclaredFileType(
      filename,
      rawMimeType,
      {
        allowedExtensions: MediaModel.ALLOWED_IMAGE_EXTENSIONS,
        allowedMimeTypes: MediaModel.ALLOWED_IMAGE_MIME_TYPES,
      },
      MediaModel.IMAGE_EXTENSION_MIME_MAP,
    );
    if (!check.extensionAllowed || !check.mimeTypeAllowed) {
      throw new ValidationFailedError(
        {
          ...(check.extensionAllowed
            ? {}
            : { filename: [`Allowed extensions: ${MediaModel.ALLOWED_IMAGE_EXTENSIONS.join(', ')}`] }),
          ...(check.mimeTypeAllowed ? {} : { contentType: [mimeErrorMessage] }),
        },
        topLevelMessage,
      );
    }
    return { extension: check.extension, mimeType: check.mimeType };
  }

  private assertStrictExtensionMime(filename: string, rawMimeType: string): { extension: string; mimeType: string } {
    const ext = getFileExtension(filename);
    if (
      Object.hasOwn(MediaModel.IMAGE_EXTENSION_MIME_MAP, ext) ||
      MediaModel.ALLOWED_IMAGE_MIME_TYPES.has(rawMimeType.toLowerCase().trim())
    ) {
      return this.validateImageFileType(
        filename,
        rawMimeType,
        'Declared MIME type does not match file extension',
        'File extension and MIME type mismatch',
      );
    }
    return { extension: ext, mimeType: rawMimeType.toLowerCase().trim() || 'application/octet-stream' };
  }

  createPresignedUpload(ownerId: string, input: MediaModel.PresignedUrlsPost['Body']) {
    const folder = input.folder?.trim() || 'images';
    if (!MediaModel.SAFE_FOLDER_REGEX.test(folder)) {
      throw new ValidationFailedError({ folder: ['Invalid folder path'] }, 'Invalid folder path');
    }

    const { extension, mimeType } = this.validateImageFileType(
      input.filename,
      input.contentType,
      `Allowed MIME types matching extension: ${[...MediaModel.ALLOWED_IMAGE_MIME_TYPES].join(', ')}`,
      'Only allowed image extensions and matching MIME types are permitted',
    );

    const datePrefix = new Date().toISOString().slice(0, 10).replaceAll('-', '/');
    const key = `media/${folder}/${ownerId}/${datePrefix}/${generateUuidV7()}.${extension}`;
    const expiresIn = input.expiresIn ?? 300;
    const uploadUrl = this.storage.presignPutUrl(key, mimeType, expiresIn);

    return {
      uploadUrl,
      key,
      method: 'PUT' as const,
      expiresIn,
      headers: {
        'content-type': mimeType,
      },
      publicUrl: this.storage.getPublicUrl(key),
    };
  }

  async upload(ownerId: string, file: File): Promise<MediaModel.MediaResource> {
    const safeName = sanitizeFileName(file.name);
    const { extension, mimeType } = this.assertStrictExtensionMime(safeName, file.type || 'application/octet-stream');
    const id = generateUuidV7();
    const datePrefix = new Date().toISOString().slice(0, 10).replaceAll('-', '/');
    const key = `media/${datePrefix}/${id}${extension ? `.${extension}` : ''}`;

    await this.storage.putObject({
      key,
      body: await file.arrayBuffer(),
      contentType: mimeType,
    });

    const row = await this.repo.create({
      id,
      ownerId,
      key,
      bucket: this.storage.bucket,
      filename: safeName,
      mimeType,
      size: file.size,
      createdAt: new Date(),
    });

    return MediaModel.toMediaResource(row, this.storage.presignGetUrl(row.key));
  }

  async list(
    actor: { id: string; role: UserRole },
    paginationInput?: { page?: number; pageSize?: number },
  ): Promise<PaginatedResponse<MediaModel.MediaResource>> {
    const { page, pageSize, limit, offset } = normalizePagination(paginationInput);
    const canReadAny = await hasPermission(actor.role, PERMISSIONS.MEDIA_READ_ANY);
    const { rows, total } = await this.repo.list({
      ...(canReadAny ? {} : { ownerId: actor.id }),
      limit,
      offset,
    });

    return buildPaginatedResponse(
      rows.map((row) => MediaModel.toMediaResource(row, this.storage.presignGetUrl(row.key))),
      page,
      pageSize,
      total,
    );
  }

  async getById(actor: { id: string; role: UserRole }, id: string): Promise<MediaModel.MediaResource> {
    const row = await this.repo.findById(id);
    if (!row) {
      throw new NotFoundError('Media not found');
    }
    if (row.ownerId !== actor.id && !(await hasPermission(actor.role, PERMISSIONS.MEDIA_READ_ANY))) {
      throw new ForbiddenError('Forbidden');
    }
    return MediaModel.toMediaResource(row, this.storage.presignGetUrl(row.key));
  }

  async remove(actor: { id: string; role: UserRole }, id: string): Promise<void> {
    const row = await this.repo.findById(id);
    if (!row) {
      throw new NotFoundError('Media not found');
    }
    if (row.ownerId !== actor.id && !(await hasPermission(actor.role, PERMISSIONS.MEDIA_DELETE_ANY))) {
      throw new ForbiddenError('Forbidden');
    }
    await this.storage.deleteObject(row.key);
    await this.repo.delete(id);
  }
}
