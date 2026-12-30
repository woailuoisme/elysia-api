import { utc } from '@date-fns/utc';
import { isValid, parseISO } from 'date-fns';
import { and, asc, desc, eq, gt, gte, ilike, inArray, lt, lte, ne, or, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { uniq } from 'es-toolkit';
import { UUID_REGEX } from '@/constants';
import { BadRequestError } from '@/lib/errors';

function getOwn<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export type FilterFieldType = 'text' | 'enum' | 'boolean' | 'uuid' | 'date';

export interface FilterFieldConfig {
  type: FilterFieldType;
  column: PgColumn;
  enumValues?: readonly string[];
}

export interface QueryBuilderConfig<
  TFilters extends Record<string, FilterFieldConfig> = Record<string, FilterFieldConfig>,
  TSorts extends Record<string, PgColumn> = Record<string, PgColumn>,
  TFields extends Record<string, PgColumn> = Record<string, PgColumn>,
> {
  resource?: string;
  filters?: TFilters;
  sorts?: TSorts;
  defaultSort: readonly ((Extract<keyof TSorts, string> & string) | `-${Extract<keyof TSorts, string> & string}`)[];
  searchable?: readonly PgColumn[];
  fields?: TFields;
}

export interface ParsedFilterEntry {
  field: string;
  operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'like';
  values: string[];
}

export interface ParsedSortEntry {
  field: string;
  direction: 'asc' | 'desc';
}

export interface ParsedQuerySpec {
  filters: ParsedFilterEntry[];
  sorts: ParsedSortEntry[];
  search?: string;
  fields?: string[];
}

const MAX_FILTER_COUNT = 20;
const MAX_CSV_VALUES = 50;
const MAX_SEARCH_LENGTH = 100;
const MAX_SORT_FIELDS = 5;
const MAX_SPARSE_FIELDS = 30;
const PAGINATION_PARAM_KEYS = new Set(['page', 'pageSize']);

const DATE_OPERATORS = ['>=', '<=', '<>', '>', '<'] as const;
const DATE_OPERATOR_MAP = {
  '>=': 'gte',
  '<=': 'lte',
  '<>': 'neq',
  '>': 'gt',
  '<': 'lt',
} as const satisfies Record<(typeof DATE_OPERATORS)[number], ParsedFilterEntry['operator']>;

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseBooleanValue(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') {
    return true;
  }
  if (normalized === '0' || normalized === 'false') {
    return false;
  }
  throw new BadRequestError(`Invalid boolean filter value: "${raw}"`);
}

const STRICT_ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/u;

function parseDateValue(raw: string): Date {
  if (!STRICT_ISO_DATE_RE.test(raw)) {
    throw new BadRequestError(`Invalid date filter value: "${raw}"`);
  }
  const normalized = raw.endsWith('z') ? `${raw.slice(0, -1)}Z` : raw;
  const parsed = parseISO(normalized, { in: utc });
  if (!isValid(parsed)) {
    throw new BadRequestError(`Invalid date filter value: "${raw}"`);
  }
  return parsed;
}

function parseFilterOperator(
  field: string,
  fieldType: FilterFieldType,
  rawValue: string,
): { operator: ParsedFilterEntry['operator']; value: string } {
  if (fieldType === 'date') {
    for (const op of DATE_OPERATORS) {
      if (rawValue.startsWith(op)) {
        const rest = rawValue.slice(op.length).trim();
        if (!rest) {
          throw new BadRequestError(`Filter "${field}" operator "${op}" requires a value`);
        }
        return { operator: DATE_OPERATOR_MAP[op], value: rest };
      }
    }
    return { operator: 'eq', value: rawValue };
  }

  if (rawValue.startsWith('<>')) {
    const rest = rawValue.slice(2).trim();
    if (!rest) {
      throw new BadRequestError(`Filter "${field}" operator "<>" requires a value`);
    }
    return { operator: 'neq', value: rest };
  }

  if (fieldType === 'text') {
    return { operator: 'like', value: rawValue };
  }

  return { operator: 'eq', value: rawValue };
}

function parseSortToken(raw: string): ParsedSortEntry {
  const direction = raw.startsWith('-') ? 'desc' : 'asc';
  const field = direction === 'desc' ? raw.slice(1) : raw;
  return { field, direction };
}

/**
 * 解析 spatie/laravel-query-builder v7 风格的原始查询字符串：
 * - filter[field]=v1,v2（支持 > >= < <= <> 运算符）
 * - sort=-field1,field2
 * - search=keyword
 * - include=...（一律拒绝 400）
 * - fields[resource]=col1,col2
 */
function extractRawSearch(urlOrQuery: string): string {
  const queryIndex = urlOrQuery.indexOf('?');
  if (queryIndex >= 0) {
    return urlOrQuery.slice(queryIndex + 1);
  }
  if (/^https?:\/\//i.test(urlOrQuery) || urlOrQuery.startsWith('/')) {
    return '';
  }
  return urlOrQuery;
}

export function parseQueryString(urlOrQuery: string, config: QueryBuilderConfig): ParsedQuerySpec {
  const rawSearch = extractRawSearch(urlOrQuery);
  const searchParams = new URLSearchParams(rawSearch);

  if (searchParams.has('include')) {
    throw new BadRequestError('include parameter is not supported');
  }

  const allowedFilters = config.filters ?? {};
  const allowedSorts = config.sorts ?? {};
  const allowedFields = config.fields ?? {};

  const filters: ParsedFilterEntry[] = [];
  let sorts: ParsedSortEntry[] = [];
  let search: string | undefined;
  let fields: string[] | undefined;

  for (const [key, rawValue] of searchParams.entries()) {
    if (PAGINATION_PARAM_KEYS.has(key)) {
      continue;
    }

    if (key.startsWith('filter[') && key.endsWith(']')) {
      const field = key.slice(7, -1);
      const fieldConfig = getOwn(allowedFilters, field);
      if (!fieldConfig) {
        throw new BadRequestError(`Filter field "${field}" is not allowed`);
      }
      if (filters.length >= MAX_FILTER_COUNT) {
        throw new BadRequestError(`Too many filter parameters (max ${MAX_FILTER_COUNT})`);
      }

      const trimmed = rawValue.trim();
      if (!trimmed) {
        continue;
      }

      const { operator, value } = parseFilterOperator(field, fieldConfig.type, trimmed);
      const values = splitCsv(value);
      if (values.length === 0) {
        continue;
      }
      if (values.length > MAX_CSV_VALUES) {
        throw new BadRequestError(`Filter "${field}" exceeds maximum values (${MAX_CSV_VALUES})`);
      }

      if (fieldConfig.type === 'enum' && fieldConfig.enumValues) {
        for (const item of values) {
          if (!fieldConfig.enumValues.includes(item)) {
            throw new BadRequestError(`Invalid enum filter value "${item}" for "${field}"`);
          }
        }
      }
      if (fieldConfig.type === 'uuid') {
        for (const item of values) {
          if (!UUID_REGEX.test(item)) {
            throw new BadRequestError(`Invalid uuid filter value "${item}" for "${field}"`);
          }
        }
      }

      filters.push({ field, operator, values });
      continue;
    }

    if (key === 'sort') {
      const items = splitCsv(rawValue);
      if (items.length > MAX_SORT_FIELDS) {
        throw new BadRequestError(`Too many sort fields (max ${MAX_SORT_FIELDS})`);
      }

      sorts = items.map((item) => {
        const entry = parseSortToken(item);
        if (!getOwn(allowedSorts, entry.field)) {
          throw new BadRequestError(`Sort field "${entry.field}" is not allowed`);
        }
        return entry;
      });
      continue;
    }

    if (key === 'search') {
      const trimmed = rawValue.trim();
      if (trimmed.length > MAX_SEARCH_LENGTH) {
        throw new BadRequestError(`Search query exceeds maximum length (${MAX_SEARCH_LENGTH})`);
      }
      if (trimmed) {
        search = trimmed;
      }
      continue;
    }

    if (key.startsWith('fields[') && key.endsWith(']')) {
      const resourceName = key.slice(7, -1);
      if (!config.resource || resourceName !== config.resource) {
        throw new BadRequestError(`Sparse fields for resource "${resourceName}" are not allowed`);
      }
      const requested = splitCsv(rawValue);
      if (requested.length > MAX_SPARSE_FIELDS) {
        throw new BadRequestError(`Too many sparse fields (max ${MAX_SPARSE_FIELDS})`);
      }
      for (const fieldName of requested) {
        if (!getOwn(allowedFields, fieldName)) {
          throw new BadRequestError(`Field "${fieldName}" is not allowed for resource "${resourceName}"`);
        }
      }
      if (requested.length > 0) {
        fields = uniq(requested);
      }
      continue;
    }

    throw new BadRequestError(`Query parameter "${key}" is not allowed`);
  }

  if (sorts.length === 0) {
    sorts = config.defaultSort.map(parseSortToken);
  }

  return {
    filters,
    sorts,
    ...(search ? { search } : {}),
    ...(fields ? { fields } : {}),
  };
}

function escapeLikePattern(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

function buildComparisonCondition(
  column: PgColumn,
  operator: ParsedFilterEntry['operator'],
  values: readonly (string | boolean | Date)[],
): SQL | undefined {
  if (values.length === 0) {
    return undefined;
  }
  if (operator === 'neq') {
    return values.length === 1 ? ne(column, values[0]) : and(...values.map((value) => ne(column, value)));
  }
  return values.length === 1 ? eq(column, values[0]) : inArray(column, values);
}

function buildFilterCondition(entry: ParsedFilterEntry, fieldConfig: FilterFieldConfig): SQL | undefined {
  const { column, type } = fieldConfig;
  const { operator, values } = entry;

  if (type === 'boolean') {
    return buildComparisonCondition(column, operator, values.map(parseBooleanValue));
  }

  if (type === 'date') {
    const parsedDates = values.map(parseDateValue);
    const first = parsedDates[0];
    if (!first) {
      return undefined;
    }
    if (
      (operator === 'gt' || operator === 'gte' || operator === 'lt' || operator === 'lte') &&
      parsedDates.length > 1
    ) {
      throw new BadRequestError(`Filter "${entry.field}" range operator "${operator}" accepts a single date value`);
    }
    switch (operator) {
      case 'gt':
        return gt(column, first);
      case 'gte':
        return gte(column, first);
      case 'lt':
        return lt(column, first);
      case 'lte':
        return lte(column, first);
      default:
        return buildComparisonCondition(column, operator, parsedDates);
    }
  }

  if (type === 'text' && operator === 'like') {
    const patterns = values.map((v) => ilike(column, `%${escapeLikePattern(v)}%`));
    return patterns.length === 1 ? patterns[0] : or(...patterns);
  }

  return buildComparisonCondition(column, operator, values);
}

export function buildDrizzleWhere(parsed: ParsedQuerySpec, config: QueryBuilderConfig): SQL | undefined {
  const conditions: SQL[] = [];
  const allowedFilters = config.filters ?? {};

  for (const filterEntry of parsed.filters) {
    const fieldConfig = getOwn(allowedFilters, filterEntry.field);
    if (!fieldConfig) {
      continue;
    }
    const condition = buildFilterCondition(filterEntry, fieldConfig);
    if (condition) {
      conditions.push(condition);
    }
  }

  if (parsed.search && config.searchable && config.searchable.length > 0) {
    const pattern = `%${escapeLikePattern(parsed.search)}%`;
    const searchClauses = config.searchable.map((column) => ilike(column, pattern));
    const searchCondition = searchClauses.length === 1 ? searchClauses[0] : or(...searchClauses);
    if (searchCondition) {
      conditions.push(searchCondition);
    }
  }

  if (conditions.length === 0) {
    return undefined;
  }
  return conditions.length === 1 ? conditions[0] : and(...conditions);
}

export function buildDrizzleOrderBy(parsed: ParsedQuerySpec, config: QueryBuilderConfig): SQL[] {
  const allowedSorts = config.sorts ?? {};
  const clauses: SQL[] = [];

  for (const entry of parsed.sorts) {
    const column = getOwn(allowedSorts, entry.field);
    if (!column) {
      continue;
    }
    clauses.push(entry.direction === 'desc' ? desc(column) : asc(column));
  }

  return clauses;
}
