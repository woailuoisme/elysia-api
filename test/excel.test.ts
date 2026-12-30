import { describe, expect, it } from 'bun:test';
import { buildExcelDownloadHeaders, exportObjectsToExcelBuffer, neutralizeFormulaInjection } from '@/lib/excel';

interface DemoRow {
  name: string;
  email: string;
  score: number;
}

describe('excel helpers', () => {
  it('exports xlsx buffer with non-empty payload', async () => {
    const buffer = await exportObjectsToExcelBuffer<DemoRow>(
      [
        { name: 'Ada', email: 'ada@example.com', score: 98 },
        { name: 'Grace', email: 'grace@example.com', score: 100 },
      ],
      [
        { header: 'Name', type: String, value: (row) => row.name },
        { header: 'Email', type: String, value: (row) => row.email },
        { header: 'Score', type: Number, value: (row) => row.score },
      ],
    );

    expect(buffer.byteLength).toBeGreaterThan(0);
  });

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
});
