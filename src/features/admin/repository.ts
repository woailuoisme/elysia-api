import { count } from 'drizzle-orm';
import type { Database } from '@/db';
import { USER_ROLES, USER_STATUSES, type UserRow, users } from '@/db/schema/users';
import {
  type ParsedQuerySpec,
  type QueryBuilderConfig,
  buildDrizzleOrderBy,
  buildDrizzleWhere,
} from '@/lib/query-builder';

export const ADMIN_USERS_QUERY_CONFIG: QueryBuilderConfig = {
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
  fields: {
    id: users.id,
    email: users.email,
    name: users.name,
    bio: users.bio,
    role: users.role,
    status: users.status,
    emailVerifiedAt: users.emailVerifiedAt,
    createdAt: users.createdAt,
    updatedAt: users.updatedAt,
  },
};

export interface AdminUsersListQuery {
  parsed: ParsedQuerySpec;
  limit: number;
  offset: number;
}

export interface AdminUsersLister {
  list(query: AdminUsersListQuery): Promise<{ rows: UserRow[]; total: number }>;
}

export function createDrizzleAdminUsersLister(getDb: () => Database): AdminUsersLister {
  return {
    async list({ parsed, limit, offset }) {
      const whereClause = buildDrizzleWhere(parsed, ADMIN_USERS_QUERY_CONFIG);
      const orderBy = buildDrizzleOrderBy(parsed, ADMIN_USERS_QUERY_CONFIG);

      const db = getDb();
      const baseCountQuery = db.select({ total: count() }).from(users);
      const baseRowsQuery = db.select().from(users);
      const countQuery = whereClause ? baseCountQuery.where(whereClause) : baseCountQuery;
      const filtered = whereClause ? baseRowsQuery.where(whereClause) : baseRowsQuery;
      const ordered = orderBy.length > 0 ? filtered.orderBy(...orderBy) : filtered;
      const [[countResult], rows] = await Promise.all([countQuery, ordered.limit(limit).offset(offset)]);

      return {
        rows,
        total: countResult?.total ?? 0,
      };
    },
  };
}
