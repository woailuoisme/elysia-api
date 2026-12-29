import { EXCEL } from '@/constants';
import { ValidationFailedError } from '@/lib/errors';
import { readBinaryWithLimit, verifyFileSignature } from '@/lib/file';

export type ExcelBinaryInput = File | Blob | ArrayBuffer | Uint8Array;

const FORMULA_INJECTION_REGEX = /^[\s\uFEFF]*[=+\-@\t\r]/u;
const XLSX_MIME_TYPES = new Set<string>([EXCEL.XLSX_MIME_TYPE]);
const MAX_ZIP_ENTRIES = 1_000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_COMPRESSION_RATIO = 100;
const RATIO_CHECK_MIN_BYTES = 64 * 1024;
const EOCD_SIGNATURE = 0x06054b50;
const CD_ENTRY_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;
const ZIP_UTF8_FLAG = 0x0800;
const ZIP_NAME_DECODER = new TextDecoder('utf-8');

interface StoreZipEntry {
  nameBytes: Uint8Array;
  utf8Flag: number;
  crc32: number;
  data: Uint8Array;
}

interface ParsedZipEntry {
  utf8Flag: number;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  dataStart: number;
  dataEnd: number;
  nameBytes: Uint8Array;
  keepForParser: boolean;
}

function isXmlArchiveEntry(name: string): boolean {
  return name.endsWith('.xml') || name.endsWith('.xml.rels');
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array<ArrayBuffer> {
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function buildStoreZipArchive(entries: readonly StoreZipEntry[]): Uint8Array<ArrayBuffer> {
  let localSectionSize = 0;
  let cdSectionSize = 0;
  for (const entry of entries) {
    localSectionSize += 30 + entry.nameBytes.byteLength + entry.data.byteLength;
    cdSectionSize += 46 + entry.nameBytes.byteLength;
  }
  const archive = new Uint8Array(localSectionSize + cdSectionSize + 22);
  const view = new DataView(archive.buffer);

  let localOffset = 0;
  let cdOffset = localSectionSize;
  for (const entry of entries) {
    const entryLocalOffset = localOffset;
    const nameLen = entry.nameBytes.byteLength;
    const dataLen = entry.data.byteLength;

    view.setUint32(localOffset, LFH_SIGNATURE, true);
    view.setUint16(localOffset + 4, 20, true);
    view.setUint16(localOffset + 6, entry.utf8Flag, true);
    view.setUint16(localOffset + 8, 0, true);
    view.setUint32(localOffset + 14, entry.crc32, true);
    view.setUint32(localOffset + 18, dataLen, true);
    view.setUint32(localOffset + 22, dataLen, true);
    view.setUint16(localOffset + 26, nameLen, true);
    view.setUint16(localOffset + 28, 0, true);
    archive.set(entry.nameBytes, localOffset + 30);
    archive.set(entry.data, localOffset + 30 + nameLen);
    localOffset += 30 + nameLen + dataLen;

    view.setUint32(cdOffset, CD_ENTRY_SIGNATURE, true);
    view.setUint16(cdOffset + 4, 20, true);
    view.setUint16(cdOffset + 6, 20, true);
    view.setUint16(cdOffset + 8, entry.utf8Flag, true);
    view.setUint16(cdOffset + 10, 0, true);
    view.setUint32(cdOffset + 16, entry.crc32, true);
    view.setUint32(cdOffset + 20, dataLen, true);
    view.setUint32(cdOffset + 24, dataLen, true);
    view.setUint16(cdOffset + 28, nameLen, true);
    view.setUint32(cdOffset + 42, entryLocalOffset, true);
    archive.set(entry.nameBytes, cdOffset + 46);
    cdOffset += 46 + nameLen;
  }

  view.setUint32(cdOffset, EOCD_SIGNATURE, true);
  view.setUint16(cdOffset + 8, entries.length, true);
  view.setUint16(cdOffset + 10, entries.length, true);
  view.setUint32(cdOffset + 12, cdSectionSize, true);
  view.setUint32(cdOffset + 16, localSectionSize, true);
  return archive;
}

function throwInvalidZip(reason: string): never {
  throw new ValidationFailedError({ file: [reason] }, 'Invalid or unsupported Excel (.xlsx) file');
}

function throwZipBombLimit(): never {
  throw new ValidationFailedError(
    { file: ['Expanded spreadsheet size or compression ratio exceeds allowed limit'] },
    'Spreadsheet archive exceeds safe decompression limits',
  );
}

async function inflateEntryWithLimit(
  compressedSlice: Uint8Array,
  maxBytes: number,
  collect: boolean,
): Promise<{ size: number; data?: Uint8Array<ArrayBuffer> }> {
  const normalized =
    compressedSlice.buffer instanceof ArrayBuffer
      ? (compressedSlice as Uint8Array<ArrayBuffer>)
      : new Uint8Array(compressedSlice);
  const stream = new Blob([normalized]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const value = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      total += value.byteLength;
      if (total > maxBytes) {
        throwZipBombLimit();
      }
      if (collect) {
        chunks.push(value);
      }
    }
    return collect ? { size: total, data: concatChunks(chunks, total) } : { size: total };
  } catch (err) {
    if (err instanceof ValidationFailedError) {
      throw err;
    }
    return throwInvalidZip('Corrupted compressed spreadsheet entry');
  }
}

function toOwnedUint8Array(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(bytes);
}

function findEocdOffset(view: DataView, byteLength: number): number {
  const minEocdOffset = Math.max(0, byteLength - 22 - 0xffff);
  for (let offset = byteLength - 22; offset >= minEocdOffset; offset -= 1) {
    if (view.getUint32(offset, true) !== EOCD_SIGNATURE) {
      continue;
    }
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength === byteLength) {
      return offset;
    }
  }
  return throwInvalidZip('Missing valid ZIP end-of-central-directory record');
}

function parseCentralDirectory(
  bytes: Uint8Array,
  view: DataView,
  eocdOffset: number,
  buildStoreArchive: boolean,
): { parsedEntries: ParsedZipEntry[]; sawDeflateOrFilteredEntry: boolean } {
  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntries = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throwInvalidZip('Multi-volume ZIP archives are not supported');
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throwInvalidZip(`ZIP entry count (${totalEntries}) exceeds limit (${MAX_ZIP_ENTRIES})`);
  }
  if (cdOffset > eocdOffset || cdOffset + cdSize > eocdOffset) {
    throwInvalidZip('ZIP central directory bounds are invalid');
  }

  let cursor = cdOffset;
  let sawDeflateOrFilteredEntry = false;
  const parsedEntries: ParsedZipEntry[] = [];
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > eocdOffset || view.getUint32(cursor, true) !== CD_ENTRY_SIGNATURE) {
      throwInvalidZip('Corrupted ZIP central directory');
    }
    const generalPurposeFlags = view.getUint16(cursor + 8, true);
    const compressionMethod = view.getUint16(cursor + 10, true);
    const crc32 = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const declaredUncompressed = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (compressedSize === 0xffffffff || declaredUncompressed === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throwInvalidZip('ZIP64 archives are not supported');
    }
    const nextCursor = cursor + 46 + nameLength + extraLength + commentLength;
    if (nextCursor > eocdOffset || localHeaderOffset + 30 > cdOffset) {
      throwInvalidZip('ZIP entry offsets are out of bounds');
    }
    if (view.getUint32(localHeaderOffset, true) !== LFH_SIGNATURE) {
      throwInvalidZip('Corrupted ZIP local file header');
    }

    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throwInvalidZip('ZIP entry payload exceeds archive bounds');
    }
    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throwInvalidZip(`Unsupported ZIP compression method: ${compressionMethod}`);
    }

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const keepForParser = buildStoreArchive && isXmlArchiveEntry(ZIP_NAME_DECODER.decode(nameBytes));
    if (compressionMethod === 8 || (buildStoreArchive && !keepForParser)) {
      sawDeflateOrFilteredEntry = true;
    }

    parsedEntries.push({
      utf8Flag: generalPurposeFlags & ZIP_UTF8_FLAG,
      compressionMethod,
      crc32,
      compressedSize,
      dataStart,
      dataEnd,
      nameBytes,
      keepForParser,
    });
    cursor = nextCursor;
  }

  return { parsedEntries, sawDeflateOrFilteredEntry };
}

async function validateZipEntries(
  bytes: Uint8Array,
  parsedEntries: readonly ParsedZipEntry[],
): Promise<StoreZipEntry[]> {
  const storeEntries: StoreZipEntry[] = [];
  let totalActualUncompressed = 0;

  for (const entry of parsedEntries) {
    const remainingBudget = MAX_ZIP_UNCOMPRESSED_BYTES - totalActualUncompressed;
    let actualSize: number;
    let entryData: Uint8Array | undefined;

    if (entry.compressionMethod === 0) {
      actualSize = entry.compressedSize;
      if (actualSize > remainingBudget) {
        throwZipBombLimit();
      }
      if (entry.keepForParser) {
        entryData = bytes.subarray(entry.dataStart, entry.dataEnd);
      }
    } else {
      const compressedSlice = bytes.subarray(entry.dataStart, entry.dataEnd);
      // 串行累加解压预算以防 ZIP 炸弹，不可并发解压
      // oxlint-disable-next-line no-await-in-loop
      const inflated = await inflateEntryWithLimit(compressedSlice, remainingBudget, entry.keepForParser);
      actualSize = inflated.size;
      entryData = inflated.data;
    }

    totalActualUncompressed += actualSize;
    const ratio = entry.compressedSize > 0 ? actualSize / entry.compressedSize : actualSize;
    if (
      totalActualUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES ||
      (actualSize > RATIO_CHECK_MIN_BYTES && ratio > MAX_ZIP_COMPRESSION_RATIO)
    ) {
      throwZipBombLimit();
    }

    if (entry.keepForParser && entryData) {
      storeEntries.push({
        nameBytes: entry.nameBytes,
        utf8Flag: entry.utf8Flag,
        crc32: entry.crc32,
        data: entryData,
      });
    }
  }

  return storeEntries;
}

async function inspectZipArchive(bytes: Uint8Array, buildStoreArchive: boolean): Promise<Uint8Array<ArrayBuffer>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(view, bytes.byteLength);
  const { parsedEntries, sawDeflateOrFilteredEntry } = parseCentralDirectory(
    bytes,
    view,
    eocdOffset,
    buildStoreArchive,
  );
  const storeEntries = await validateZipEntries(bytes, parsedEntries);

  return buildStoreArchive && sawDeflateOrFilteredEntry ? buildStoreZipArchive(storeEntries) : toOwnedUint8Array(bytes);
}

/** 中和 OWASP CSV / Spreadsheet 公式注入 */
export function neutralizeFormulaInjection(value: string): string {
  return FORMULA_INJECTION_REGEX.test(value) ? `'${value}` : value;
}

async function readAndVerifyXlsxSignature(input: ExcelBinaryInput, maxBytes: number): Promise<Uint8Array> {
  const read = await readBinaryWithLimit(input, { minBytes: 1, maxBytes });
  if (!read.ok) {
    if (read.failure.reason === 'tooSmall') {
      throw new ValidationFailedError(
        { file: ['Spreadsheet file cannot be empty'] },
        'Spreadsheet file cannot be empty',
      );
    }
    throw new ValidationFailedError(
      { file: [`File size (${read.size} bytes) exceeds limit (${maxBytes} bytes)`] },
      `Spreadsheet file exceeds maximum size of ${maxBytes} bytes`,
    );
  }

  const detectedMime = await verifyFileSignature(read.bytes, XLSX_MIME_TYPES);
  if (!detectedMime) {
    throw new ValidationFailedError(
      { file: ['Expected a valid .xlsx workbook'] },
      'Invalid or unsupported Excel (.xlsx) file',
    );
  }

  return read.bytes;
}

export async function validateAndReadXlsxBytes(
  input: ExcelBinaryInput,
  maxBytes: number = EXCEL.DEFAULT_MAX_FILE_BYTES,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = await readAndVerifyXlsxSignature(input, maxBytes);
  return inspectZipArchive(bytes, false);
}

export async function validateAndUnpackXlsxForRead(
  input: ExcelBinaryInput,
  maxBytes: number = EXCEL.DEFAULT_MAX_FILE_BYTES,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = await readAndVerifyXlsxSignature(input, maxBytes);
  return inspectZipArchive(bytes, true);
}

function stripUnsafeFilenameChars(value: string): string {
  return Array.from(value)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code > 0x1f && code !== 0x7f && ch !== '"';
    })
    .join('');
}

/** 清理文件名并生成符合 RFC 5987 的下载响应头，防御响应头注入 */
export function buildExcelDownloadHeaders(
  filename: string,
  mimeType: string = EXCEL.XLSX_MIME_TYPE,
): Record<string, string> {
  const defaultName = mimeType === EXCEL.CSV_MIME_TYPE ? 'export.csv' : 'export.xlsx';
  const base = stripUnsafeFilenameChars(filename.replace(/^.*[\\/]/u, '')).trim() || defaultName;
  const asciiFallback = base.replace(/[^\x20-\x7e]|[\\;]/gu, '_') || defaultName;
  const encoded = encodeURIComponent(base).replace(
    /['()*]/gu,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return {
    'content-type': mimeType,
    'content-disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  };
}
