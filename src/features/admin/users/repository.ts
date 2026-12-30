import { desc } from 'drizzle-orm';
import type { Database } from '@/db';
import { PUBLIC_USER_COLUMNS, type PublicUserRow, USER_ROLES, USER_STATUSES, users } from '@/db/schema/users';
import {
  type ParsedQuerySpec,
  type QueryBuilderConfig,
  buildDrizzleOrderBy,
  buildDrizzleWhere,
} from '@/lib/query-builder';

export const ADMIN_USERS_QUERY_CONFIG = {
  resource: 'users',
  filters: {
    email: { type: 'text', column: users.email },
    name: { type: 'text', column: users.name },
    role: { type: 'enum', column: users.role, enumValues: USER_ROLES },
    status: { type: 'enum', column: users.status, enumValues: USER_STATUSES },
    createdAt: { type: 'date', column: users.createdAt },
  },
  sorts: {
    createdAt: users.createdAt,
    updatedAt: users.updatedAt,
    email: users.email,
    name: users.name,
  },
  defaultSort: ['-createdAt'],
  searchable: [users.email, users.name],
  fields: PUBLIC_USER_COLUMNS,
} satisfies QueryBuilderConfig;

export interface AdminUsersListQuery {
  parsed: ParsedQuerySpec;
  limit: number;
  offset: number;
  skipCount?: boolean;
}

export interface AdminUsersLister {
  list(query: AdminUsersListQuery): Promise<{ rows: PublicUserRow[]; total: number }>;
}

export function createDrizzleAdminUsersLister(getDb: () => Database): AdminUsersLister {
  return {
    async list({ parsed, limit, offset, skipCount }) {
      const whereClause = buildDrizzleWhere(parsed, ADMIN_USERS_QUERY_CONFIG);
      const orderBy = [...buildDrizzleOrderBy(parsed, ADMIN_USERS_QUERY_CONFIG), desc(users.id)];

      const db = getDb();
      const rowsQuery = db
        .select(PUBLIC_USER_COLUMNS)
        .from(users)
        .where(whereClause)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset);

      if (skipCount) {
        const rows = await rowsQuery;
        return { rows, total: rows.length };
      }

      const [total, rows] = await Promise.all([db.$count(users, whereClause), rowsQuery]);
      return { rows, total };
    },
  };
}
