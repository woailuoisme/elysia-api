import { inAotBuild } from 'elysia';
import { env } from '@/config/env';
import { BadGatewayError } from '@/lib/errors';

export interface UploadObjectInput {
  key: string;
  body: Uint8Array | ArrayBuffer | Blob;
  contentType: string;
}

export interface StorageService {
  readonly bucket: string;
  putObject(input: UploadObjectInput): Promise<void>;
  deleteObject(key: string): Promise<void>;
  presignGetUrl(key: string, expiresInSeconds?: number): string;
  presignPutUrl(key: string, contentType: string, expiresInSeconds?: number): string;
  getPublicUrl(key: string): string;
}

interface BunS3Options {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  virtualHostedStyle: boolean;
  publicBaseUrl?: string;
}

export class BunS3StorageService implements StorageService {
  readonly bucket: string;
  private readonly options: BunS3Options;
  private readonly publicBaseUrl: string;
  private clientInstance: Bun.S3Client | undefined;

  constructor(options: BunS3Options) {
    this.options = options;
    this.bucket = options.bucket;
    this.publicBaseUrl = (
      options.publicBaseUrl || `${options.endpoint.replace(/\/+$/u, '')}/${options.bucket}`
    ).replace(/\/+$/u, '');
  }

  private getClient(): Bun.S3Client {
    if (inAotBuild()) {
      throw new Error('S3 client must not be initialized during AOT build');
    }
    this.clientInstance ??= new Bun.S3Client({
      endpoint: this.options.endpoint,
      region: this.options.region,
      bucket: this.options.bucket,
      accessKeyId: this.options.accessKeyId,
      secretAccessKey: this.options.secretAccessKey,
      virtualHostedStyle: this.options.virtualHostedStyle,
    });
    return this.clientInstance;
  }

  async putObject(input: UploadObjectInput): Promise<void> {
    try {
      await this.getClient().file(input.key).write(input.body, { type: input.contentType });
    } catch (error) {
      throw new BadGatewayError('Failed to upload object to storage', { cause: error });
    }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await this.getClient().file(key).delete();
    } catch (error) {
      throw new BadGatewayError('Failed to delete object from storage', { cause: error });
    }
  }

  presignGetUrl(key: string, expiresInSeconds = 900): string {
    try {
      return this.getClient().presign(key, {
        method: 'GET',
        expiresIn: expiresInSeconds,
      });
    } catch (error) {
      throw new BadGatewayError('Failed to create presigned URL', { cause: error });
    }
  }

  presignPutUrl(key: string, contentType: string, expiresInSeconds = 300): string {
    try {
      return this.getClient().presign(key, {
        method: 'PUT',
        type: contentType,
        expiresIn: expiresInSeconds,
      });
    } catch (error) {
      throw new BadGatewayError('Failed to create presigned upload URL', { cause: error });
    }
  }

  getPublicUrl(key: string): string {
    return `${this.publicBaseUrl}/${key.replace(/^\/+/u, '')}`;
  }
}

export function createStorageService(): StorageService {
  return new BunS3StorageService({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    virtualHostedStyle: env.S3_VIRTUAL_HOSTED_STYLE,
    publicBaseUrl: env.S3_PUBLIC_BASE_URL || undefined,
  });
}
