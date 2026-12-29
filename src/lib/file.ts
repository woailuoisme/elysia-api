import { Buffer } from 'node:buffer';
import { fileTypeFromBuffer } from 'file-type';
import { FILE } from '@/constants';

export type BinaryInput = File | Blob | ArrayBuffer | Uint8Array | ReadableStream | string;

export interface FileSizeLimits {
  minBytes?: number;
  maxBytes: number;
}

export type FileSizeFailure =
  | { reason: 'tooSmall'; actual: number; limit: number }
  | { reason: 'tooLarge'; actual: number; limit: number };

export interface DeclaredFileTypeResult {
  extension: string;
  mimeType: string;
}

interface DeclaredFileTypeCheck extends DeclaredFileTypeResult {
  extensionAllowed: boolean;
  mimeTypeAllowed: boolean;
}

const textEncoder = new TextEncoder();

export function sanitizeFileName(fileName: string): string {
  if (!fileName || typeof fileName !== 'string') {
    return FILE.DEFAULT_NAME;
  }
  const baseName = fileName.replace(/^.*[\\/]/u, '').trim();
  const clean = baseName.replace(/[^a-zA-Z0-9.\-_]/gu, '_').replace(/_{2,}/gu, '_');
  const truncated = clean.length > FILE.MAX_FILENAME_LENGTH ? clean.slice(-FILE.MAX_FILENAME_LENGTH) : clean;
  return !truncated || /^\.+$/u.test(truncated) ? FILE.DEFAULT_NAME : truncated;
}

export function getFileExtension(fileName: string): string {
  const clean = sanitizeFileName(fileName);
  const dotIndex = clean.lastIndexOf('.');
  return dotIndex > 0 && dotIndex < clean.length - 1 ? clean.slice(dotIndex + 1).toLowerCase() : '';
}

export function getFileSizeViolation(size: number, limits: FileSizeLimits): FileSizeFailure | null {
  if (size > limits.maxBytes) {
    return { reason: 'tooLarge', actual: size, limit: limits.maxBytes };
  }
  const minBytes = limits.minBytes ?? 0;
  if (size < minBytes) {
    return { reason: 'tooSmall', actual: size, limit: minBytes };
  }
  return null;
}

export type ReadBinaryResult =
  | { ok: true; bytes: Uint8Array; size: number }
  | { ok: false; size: number; failure: FileSizeFailure };

function toChunkBytes(value: unknown): Uint8Array {
  if (typeof value === 'string') {
    return textEncoder.encode(value);
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(value as ArrayBuffer);
}

function validateAndWrapBytes(bytes: Uint8Array, limits: FileSizeLimits): ReadBinaryResult {
  const failure = getFileSizeViolation(bytes.byteLength, limits);
  return failure ? { ok: false, size: bytes.byteLength, failure } : { ok: true, bytes, size: bytes.byteLength };
}

export function concatBytes(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array<ArrayBuffer> {
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function readStreamWithLimit(stream: ReadableStream, limits: FileSizeLimits): Promise<ReadBinaryResult> {
  const chunks: Uint8Array[] = [];
  let size = 0;

  for await (const value of stream) {
    const chunk = toChunkBytes(value);
    size += chunk.byteLength;
    if (size > limits.maxBytes) {
      return { ok: false, size, failure: { reason: 'tooLarge', actual: size, limit: limits.maxBytes } };
    }
    chunks.push(chunk);
  }

  const failure = getFileSizeViolation(size, limits);
  if (failure) {
    return { ok: false, size, failure };
  }

  const bytes = concatBytes(chunks, size);
  return { ok: true, bytes, size };
}

export async function readBinaryWithLimit(input: BinaryInput, limits: FileSizeLimits): Promise<ReadBinaryResult> {
  if (input instanceof Blob) {
    const failure = getFileSizeViolation(input.size, limits);
    if (failure) {
      return { ok: false, size: input.size, failure };
    }
    return { ok: true, bytes: new Uint8Array(await input.arrayBuffer()), size: input.size };
  }

  if (input instanceof ArrayBuffer || input instanceof Uint8Array) {
    return validateAndWrapBytes(input instanceof Uint8Array ? input : new Uint8Array(input), limits);
  }

  if (typeof input === 'string') {
    const byteLength = Buffer.byteLength(input, 'utf8');
    if (byteLength > limits.maxBytes) {
      return {
        ok: false,
        size: byteLength,
        failure: { reason: 'tooLarge', actual: byteLength, limit: limits.maxBytes },
      };
    }
    return validateAndWrapBytes(textEncoder.encode(input), limits);
  }

  return readStreamWithLimit(input, limits);
}

/** 基于 file-type 魔数校验；未识别或不在允许列表时返回 null（fail-closed） */
export async function verifyFileSignature(
  buffer: Uint8Array,
  allowedMimeTypes: ReadonlySet<string>,
): Promise<string | null> {
  const detected = await fileTypeFromBuffer(buffer);
  if (!detected || !allowedMimeTypes.has(detected.mime)) {
    return null;
  }
  return detected.mime;
}

export function checkDeclaredFileType(
  fileName: string,
  rawMimeType: string | undefined,
  options: { allowedExtensions: readonly string[]; allowedMimeTypes: ReadonlySet<string> },
  expectedMimeByExtension?: Readonly<Record<string, string>>,
): DeclaredFileTypeCheck {
  const extension = getFileExtension(fileName);
  const mimeType = (rawMimeType || FILE.DEFAULT_MIME_TYPE).toLowerCase().trim();
  const extensionAllowed = Boolean(extension && options.allowedExtensions.includes(extension));
  const expectedMime =
    expectedMimeByExtension && Object.hasOwn(expectedMimeByExtension, extension)
      ? expectedMimeByExtension[extension]
      : undefined;
  const mimeTypeAllowed = options.allowedMimeTypes.has(mimeType) && (!expectedMime || expectedMime === mimeType);
  return { extension, mimeType, extensionAllowed, mimeTypeAllowed };
}
