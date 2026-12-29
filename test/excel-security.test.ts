import { describe, expect, it } from 'bun:test';
import {
  buildExcelDownloadHeaders,
  exportObjectsToExcelBuffer,
  neutralizeFormulaInjection,
  readExcelObjects,
  validateAndUnpackXlsxForRead,
} from '@/lib/excel';

describe('excel security guards', () => {
  it('neutralizes formula injection prefixes', () => {
    expect(neutralizeFormulaInjection('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(neutralizeFormulaInjection('+cmd')).toBe("'+cmd");
    expect(neutralizeFormulaInjection('-1+1')).toBe("'-1+1");
    expect(neutralizeFormulaInjection('@evil')).toBe("'@evil");
    expect(neutralizeFormulaInjection('  =1+1')).toBe("'  =1+1");
    expect(neutralizeFormulaInjection('safe text')).toBe('safe text');
  });

  it('builds safe RFC 5987 download headers stripping CR/LF/quotes', () => {
    const headers = buildExcelDownloadHeaders('../用户"导出\r\n.xlsx');
    expect(headers['content-disposition']).toContain('attachment; filename=');
    expect(headers['content-disposition']).toContain("filename*=UTF-8''");
    expect(headers['content-disposition']).not.toContain('\r');
    expect(headers['content-disposition']).not.toContain('\n');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['cache-control']).toBe('no-store');
  });

  it('rejects non-xlsx spoofed bytes and empty buffers', async () => {
    await expect(validateAndUnpackXlsxForRead(new Uint8Array(0))).rejects.toThrow(/empty/iu);
    await expect(validateAndUnpackXlsxForRead(Buffer.from('not an xlsx file'))).rejects.toThrow(/Invalid/iu);
  });

  it('validates and unpacks a real generated xlsx buffer', async () => {
    const buffer = await exportObjectsToExcelBuffer(
      [{ name: 'Ada' }],
      [{ header: 'Name', type: String, value: (row) => row.name }],
    );
    const parsed = await readExcelObjects<{ name: string }>(buffer, {
      name: { column: 'Name', type: String, required: true },
    });
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([{ name: 'Ada' }]);
  });
});
