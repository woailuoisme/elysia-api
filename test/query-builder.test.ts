import { describe, expect, it } from 'bun:test';
import { boolean, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { BadRequestError } from '@/lib/errors';
import { buildDrizzleOrderBy, buildDrizzleWhere, parseQueryString } from '@/lib/query-builder';

const usersTable = pgTable('users', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  active: boolean('active').notNull(),
  createdAt: timestamp('created_at').notNull(),
});

const config = {
  resource: 'users',
  filters: {
    id: { type: 'uuid' as const, column: usersTable.id },
    name: { type: 'text' as const, column: usersTable.name },
    role: { type: 'enum' as const, column: usersTable.role, enumValues: ['user', 'admin'] as const },
    active: { type: 'boolean' as const, column: usersTable.active },
    createdAt: { type: 'date' as const, column: usersTable.createdAt },
  },
  sorts: {
    createdAt: usersTable.createdAt,
    name: usersTable.name,
  },
  defaultSort: ['-createdAt'] as const,
  searchable: [usersTable.name],
  fields: {
    id: usersTable.id,
    name: usersTable.name,
    role: usersTable.role,
    createdAt: usersTable.createdAt,
  },
};

describe('query-builder', () => {
  it('parses filters, sort, search, and sparse fields', () => {
    const parsed = parseQueryString(
      'https://api.example.com/v1/admin/users?filter[role]=user,admin&filter[name]=ada&filter[active]=1&filter[createdAt]=>=2026-01-01&filter[name]=&sort=-createdAt,name&search=lovelace&fields[users]=id,name',
      config,
    );

    expect(parsed.filters).toEqual([
      { field: 'role', operator: 'eq', values: ['user', 'admin'] },
      { field: 'name', operator: 'like', values: ['ada'] },
      { field: 'active', operator: 'eq', values: ['1'] },
      { field: 'createdAt', operator: 'gte', values: ['2026-01-01'] },
    ]);
    expect(parsed.sorts).toEqual([
      { field: 'createdAt', direction: 'desc' },
      { field: 'name', direction: 'asc' },
    ]);
    expect(parsed.search).toBe('lovelace');
    expect(parsed.fields).toEqual(['id', 'name']);

    expect(buildDrizzleWhere(parsed, config)).toBeDefined();
    expect(buildDrizzleOrderBy(parsed, config)).toHaveLength(2);
  });

  it('applies default deterministic sort when sort is omitted', () => {
    const parsed = parseQueryString('', config);
    expect(parsed.sorts).toEqual([{ field: 'createdAt', direction: 'desc' }]);
    expect(parseQueryString('https://api.example.com/v1/admin/users/export', config).filters).toEqual([]);
  });

  it('rejects include, unknown filter, unknown sort, invalid enum, and unknown field with 400', () => {
    expect(() => parseQueryString('?include=roles', config)).toThrow(BadRequestError);
    expect(() => parseQueryString('?filter[unknown]=1', config)).toThrow(BadRequestError);
    expect(() => parseQueryString('?filter[constructor]=1', config)).toThrow(BadRequestError);
    expect(() => parseQueryString('?filter[role]=owner', config)).toThrow(BadRequestError);
    expect(() => parseQueryString('?sort=password', config)).toThrow(BadRequestError);
    expect(() => parseQueryString('?sort=toString', config)).toThrow(BadRequestError);
    expect(() => parseQueryString('?fields[users]=id,passwordHash', config)).toThrow(BadRequestError);
    expect(() => parseQueryString('?fields[users]=__proto__', config)).toThrow(BadRequestError);
    expect(() => parseQueryString('?unexpected=1', config)).toThrow(BadRequestError);
    expect(() => parseQueryString(`?search=${'a'.repeat(101)}`, config)).toThrow(BadRequestError);
    expect(() =>
      parseQueryString(`?filter[name]=${Array.from({ length: 51 }, (_, i) => `v${i}`).join(',')}`, config),
    ).toThrow(BadRequestError);
  });

  it('rejects invalid date/boolean values and multi-value date ranges when building conditions', () => {
    const badBool = parseQueryString('?filter[active]=notbool', config);
    expect(() => buildDrizzleWhere(badBool, config)).toThrow(BadRequestError);

    const badDate = parseQueryString('?filter[createdAt]=>invalid-date', config);
    expect(() => buildDrizzleWhere(badDate, config)).toThrow(BadRequestError);

    for (const loose of [
      '1',
      'foo 2025',
      '2026-02-30',
      '2025',
      '2026-01',
      '2026-01-01T12:00:00Zfoo',
      '2026-01-01T12:00:00+99:00',
    ]) {
      const parsed = parseQueryString(`?filter[createdAt]=>=${encodeURIComponent(loose)}`, config);
      expect(() => buildDrizzleWhere(parsed, config)).toThrow(BadRequestError);
    }

    const lowerZ = parseQueryString('?filter[createdAt]=>=2026-01-01T12:00:00z', config);
    expect(buildDrizzleWhere(lowerZ, config)).toBeDefined();

    const multiDateRange = parseQueryString('?filter[createdAt]=>=2026-01-01,2026-01-02', config);
    expect(() => buildDrizzleWhere(multiDateRange, config)).toThrow(BadRequestError);

    expect(() => parseQueryString('?filter[id]=not-a-uuid', config)).toThrow(BadRequestError);
    const validUuid = parseQueryString('?filter[id]=019572d4-a6c8-78b1-8cf0-281b94c032a1', config);
    expect(buildDrizzleWhere(validUuid, config)).toBeDefined();
  });
});
