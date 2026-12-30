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
  private readonly options: BunS3Options;
  private readonly publicBaseUrl: string;
  private clientInstance: Bun.S3Client | undefined;

  constructor(options: BunS3Options) {
    this.options = options;
    this.publicBaseUrl = (
      options.publicBaseUrl || `${options.endpoint.replace(/\/+$/u, '')}/${options.bucket}`
    ).replace(/\/+$/u, '');
  }

  get bucket(): string {
    return this.options.bucket;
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

  private wrapSync<T>(message: string, fn: () => T): T {
    try {
      return fn();
    } catch (error) {
      throw new BadGatewayError(message, { cause: error });
    }
  }

  private async wrapAsync<T>(message: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw new BadGatewayError(message, { cause: error });
    }
  }

  putObject(input: UploadObjectInput): Promise<void> {
    return this.wrapAsync('Failed to upload object to storage', async () => {
      await this.getClient().file(input.key).write(input.body, { type: input.contentType });
    });
  }

  deleteObject(key: string): Promise<void> {
    return this.wrapAsync('Failed to delete object from storage', () => this.getClient().file(key).delete());
  }

  presignGetUrl(key: string, expiresInSeconds = 900): string {
    return this.wrapSync('Failed to create presigned URL', () =>
      this.getClient().presign(key, {
        method: 'GET',
        expiresIn: expiresInSeconds,
      }),
    );
  }

  presignPutUrl(key: string, contentType: string, expiresInSeconds = 300): string {
    return this.wrapSync('Failed to create presigned upload URL', () =>
      this.getClient().presign(key, {
        method: 'PUT',
        type: contentType,
        expiresIn: expiresInSeconds,
      }),
    );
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
    publicBaseUrl: env.S3_PUBLIC_BASE_URL,
  });
}
