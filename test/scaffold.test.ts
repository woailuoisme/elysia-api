import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crudScaffold } from '../cli/scaffold';
import { parseFieldSpecs } from '../cli/scaffold/fields';

describe('crud:scaffold CLI', () => {
  it('parses field specs accurately', () => {
    const parsed = parseFieldSpecs("title:text!,slug:text!:unique,published:boolean=false,note:text=it's");
    expect(parsed).toHaveLength(4);
    expect(parsed[0]).toMatchObject({ name: 'title', columnName: 'title', required: true, unique: false });
    expect(parsed[1]).toMatchObject({ name: 'slug', unique: true, required: true });
    expect(parsed[2]).toMatchObject({
      name: 'published',
      kind: 'boolean',
      defaultValue: 'false',
      required: true,
      typeboxCreate: 't.Optional(t.Boolean())',
      typeboxResource: 't.Boolean()',
    });
    expect(parsed[3]?.drizzleDef).toContain("default('it\\'s')");

    const tsSpec = parseFieldSpecs('publishedAt:timestamp=2026-01-01T00:00:00Z:unique');
    expect(tsSpec[0]).toMatchObject({
      name: 'publishedAt',
      kind: 'timestamp',
      defaultValue: '2026-01-01T00:00:00Z',
      unique: true,
    });
    expect(() => parseFieldSpecs('count:int=abc')).toThrow();
  });

  it('generates and deletes scaffolded Elysia feature files in a temp directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'elysia-scaffold-'));
    try {
      await crudScaffold('articles', {
        rootDir: root,
        fields: 'title:text!,summary:text?,published:boolean=false',
        label: 'Articles',
      });

      expect(existsSync(join(root, 'src/db/schema/articles.ts'))).toBe(true);
      expect(existsSync(join(root, 'src/features/articles/index.ts'))).toBe(true);
      expect(existsSync(join(root, 'src/features/articles/model.ts'))).toBe(true);
      expect(existsSync(join(root, 'src/features/articles/service.ts'))).toBe(true);
      expect(existsSync(join(root, 'test/articles.test.ts'))).toBe(true);
      expect(readFileSync(join(root, 'src/features/articles/index.ts'), 'utf8')).toContain("prefix: '/v1/articles'");
      expect(readFileSync(join(root, 'src/features/articles/index.ts'), 'utf8')).toContain('export const articles =');
      expect(readFileSync(join(root, 'src/features/articles/service.ts'), 'utf8')).toContain(
        'export async function list(',
      );
      expect(readFileSync(join(root, 'src/features/articles/index.ts'), 'utf8')).toContain('export const articles =');
      expect(readFileSync(join(root, 'src/features/articles/service.ts'), 'utf8')).toContain(
        'export async function list(',
      );
      expect(readFileSync(join(root, 'src/features/articles/model.ts'), 'utf8')).toContain('UnwrapModels');

      await crudScaffold('articles', { rootDir: root, delete: true, withSchema: true });
      expect(existsSync(join(root, 'src/features/articles'))).toBe(false);
      expect(existsSync(join(root, 'src/db/schema/articles.ts'))).toBe(false);
      expect(existsSync(join(root, 'test/articles.test.ts'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
