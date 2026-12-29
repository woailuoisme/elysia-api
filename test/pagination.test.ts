import { describe, expect, it } from 'bun:test';
import { buildPaginatedResponse, buildPaginationMeta, normalizePagination } from '@/lib/pagination';

describe('pagination', () => {
  it('normalizes defaults and clamps bounds', () => {
    expect(normalizePagination()).toEqual({ page: 1, pageSize: 20, limit: 20, offset: 0 });
    expect(normalizePagination({ page: 3, pageSize: 25 })).toEqual({ page: 3, pageSize: 25, limit: 25, offset: 50 });
    expect(normalizePagination({ page: 9999, pageSize: 500 })).toEqual({
      page: 1000,
      pageSize: 100,
      limit: 100,
      offset: 99900,
    });
  });

  it('builds API.md empty and non-empty envelopes', () => {
    expect(buildPaginationMeta(1, 20, 0)).toEqual({ page: 1, pageSize: 20, total: 0, totalPages: 0 });
    expect(buildPaginationMeta(1, 20, 41)).toEqual({ page: 1, pageSize: 20, total: 41, totalPages: 3 });
    expect(buildPaginatedResponse([], 1, 20, 0)).toEqual({
      items: [],
      meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
    });
  });
});
