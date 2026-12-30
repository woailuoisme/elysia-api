import writeXlsxFile, { type Column } from 'write-excel-file/node';
import { EXCEL } from '@/constants';

export type ExcelColumn<T> = Column<T>;

const FORMULA_INJECTION_REGEX = /^[\s\uFEFF]*[=+\-@\t\r]/u;

/** 中和 Excel 公式注入前缀（= + - @ 制表符 回车） */
export function neutralizeFormulaInjection(value: string): string {
  return FORMULA_INJECTION_REGEX.test(value) ? `'${value}` : value;
}

function stripUnsafeFilenameChars(value: string): string {
  return Array.from(value)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code > 0x1f && code !== 0x7f && ch !== '"';
    })
    .join('');
}

/** 清理文件名并生成符合 RFC 5987 的 `.xlsx` 下载响应头，防御响应头注入 */
export function buildExcelDownloadHeaders(filename: string): Record<string, string> {
  const base = stripUnsafeFilenameChars(filename.replace(/^.*[\\/]/u, '')).trim() || 'export.xlsx';
  const asciiFallback = base.replaceAll(/[^\x20-\x7e]|[\\;]/gu, '_') || 'export.xlsx';
  const encoded = encodeURIComponent(base).replaceAll(
    /['()*]/gu,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return {
    'content-type': EXCEL.XLSX_MIME_TYPE,
    'content-disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  };
}

export async function exportObjectsToExcelBuffer<T>(rows: T[], columns: ExcelColumn<T>[]): Promise<Buffer> {
  return writeXlsxFile(rows, { columns }).toBuffer();
}
