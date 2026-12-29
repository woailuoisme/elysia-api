import { describe, expect, it } from 'bun:test';
import { exportObjectsToExcelBuffer, readExcelObjects } from '@/lib/excel';

interface DemoRow {
  name: string;
  email: string;
  score: number;
}

describe('excel helpers', () => {
  it('exports and reads back xlsx buffer with schema validation', async () => {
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

    const parsed = await readExcelObjects<DemoRow>(buffer, {
      name: { column: 'Name', type: String, required: true },
      email: { column: 'Email', type: String, required: true },
      score: { column: 'Score', type: Number, required: true },
    });

    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      { name: 'Ada', email: 'ada@example.com', score: 98 },
      { name: 'Grace', email: 'grace@example.com', score: 100 },
    ]);
  });
});
