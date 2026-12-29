import type { Stream } from 'node:stream';
import { type Schema, type SheetData, readSheet } from 'read-excel-file/node';
import writeXlsxFile, { type Column } from 'write-excel-file/node';
import { EXCEL } from '@/constants';
import {
  type ExcelBinaryInput,
  buildExcelDownloadHeaders,
  neutralizeFormulaInjection,
  validateAndReadXlsxBytes,
  validateAndUnpackXlsxForRead,
} from './security';

export const XLSX_CONTENT_TYPE = EXCEL.XLSX_MIME_TYPE;

export {
  buildExcelDownloadHeaders,
  neutralizeFormulaInjection,
  validateAndReadXlsxBytes,
  validateAndUnpackXlsxForRead,
};

export type ExcelColumn<T> = Column<T>;
export type ExcelImportSchema<T extends object, TColumnTitle extends string = string> = Schema<T, TColumnTitle>;

export async function exportObjectsToExcelBuffer<T>(rows: T[], columns: ExcelColumn<T>[]): Promise<Buffer> {
  return writeXlsxFile(rows, { columns }).toBuffer();
}

export async function exportObjectsToExcelStream<T>(rows: T[], columns: ExcelColumn<T>[]): Promise<Stream> {
  return writeXlsxFile(rows, { columns }).toStream();
}

async function resolveReadSource(
  input: string | Stream | ExcelBinaryInput,
  maxBytes: number,
): Promise<string | Stream | Buffer> {
  if (typeof input === 'string' || (typeof input === 'object' && 'pipe' in input)) {
    return input;
  }
  const safeBytes = await validateAndUnpackXlsxForRead(input, maxBytes);
  return Buffer.from(safeBytes);
}

export async function readExcelRows(
  input: string | Stream | ExcelBinaryInput,
  maxBytes: number = EXCEL.DEFAULT_MAX_FILE_BYTES,
): Promise<SheetData> {
  return readSheet(await resolveReadSource(input, maxBytes));
}

export async function readExcelObjects<T extends object, TColumnTitle extends string = string>(
  input: string | Stream | ExcelBinaryInput,
  schema: ExcelImportSchema<T, TColumnTitle>,
  maxBytes: number = EXCEL.DEFAULT_MAX_FILE_BYTES,
): Promise<{
  rows: T[];
  errors: Array<{ row: number; column: string; error: string }>;
}> {
  const result = await readSheet(await resolveReadSource(input, maxBytes), { schema });
  if (result.errors) {
    return {
      rows: [],
      errors: result.errors.map((err) => ({
        row: err.row,
        column: err.column,
        error: err.error,
      })),
    };
  }
  return {
    rows: result.objects,
    errors: [],
  };
}
