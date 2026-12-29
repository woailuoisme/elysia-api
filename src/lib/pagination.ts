import { t } from 'elysia';
import { clamp } from 'es-toolkit';
import type { TSchema } from 'typebox';
import { PAGINATION_DEFAULTS } from '@/constants';

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResponse<T> {
  items: T[];
  meta: PaginationMeta;
}

export const PaginationQuerySchema = t.Object({
  page: t.Optional(
    t.Numeric({
      minimum: 1,
      maximum: PAGINATION_DEFAULTS.maxPage,
      default: PAGINATION_DEFAULTS.page,
    }),
  ),
  pageSize: t.Optional(
    t.Numeric({
      minimum: 1,
      maximum: PAGINATION_DEFAULTS.maxPageSize,
      default: PAGINATION_DEFAULTS.pageSize,
    }),
  ),
});

export const PaginationMetaSchema = t.Object({
  page: t.Integer({ minimum: 1 }),
  pageSize: t.Integer({ minimum: 1 }),
  total: t.Integer({ minimum: 0 }),
  totalPages: t.Integer({ minimum: 0 }),
});

export function createPaginatedResponseSchema<T extends TSchema>(itemSchema: T) {
  return t.Object({
    items: t.Array(itemSchema),
    meta: PaginationMetaSchema,
  });
}

export function normalizePagination(input?: { page?: number; pageSize?: number }): {
  page: number;
  pageSize: number;
  limit: number;
  offset: number;
} {
  const rawPage = input?.page ?? PAGINATION_DEFAULTS.page;
  const rawPageSize = input?.pageSize ?? PAGINATION_DEFAULTS.pageSize;
  const page = clamp(Math.trunc(rawPage), 1, PAGINATION_DEFAULTS.maxPage);
  const pageSize = clamp(Math.trunc(rawPageSize), 1, PAGINATION_DEFAULTS.maxPageSize);

  return {
    page,
    pageSize,
    limit: pageSize,
    offset: (page - 1) * pageSize,
  };
}

export function buildPaginationMeta(page: number, pageSize: number, total: number): PaginationMeta {
  const safeTotal = Math.max(0, Math.trunc(total));
  return {
    page,
    pageSize,
    total: safeTotal,
    totalPages: safeTotal === 0 ? 0 : Math.ceil(safeTotal / pageSize),
  };
}

export function buildPaginatedResponse<T>(
  items: T[],
  page: number,
  pageSize: number,
  total: number,
): PaginatedResponse<T> {
  return {
    items,
    meta: buildPaginationMeta(page, pageSize, total),
  };
}
