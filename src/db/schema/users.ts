import { sql } from 'drizzle-orm';
import { check, index, integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const USER_ROLES = ['user', 'admin', 'superadmin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_STATUSES = ['active', 'disabled'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const userRoleEnum = pgEnum('user_role', USER_ROLES);
export const userStatusEnum = pgEnum('user_status', USER_STATUSES);

export const users = pgTable(
  'user',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    image: text('image'),
    bio: text('bio'),
    role: userRoleEnum('role').notNull().default('user'),
    status: userStatusEnum('status').notNull().default('active'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    sessionVersion: integer('session_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('user_created_at_id_idx').on(table.createdAt, table.id),
    check('user_name_len_chk', sql`length(btrim(${table.name})) BETWEEN 1 AND 100`),
    check('user_email_lower_len_chk', sql`length(${table.email}) <= 255 AND ${table.email} = lower(${table.email})`),
    check(
      'user_image_len_chk',
      sql`${table.image} IS NULL OR (length(${table.image}) <= 2048 AND ${table.image} ~ '^https?://\\S+$')`,
    ),
    check('user_bio_len_chk', sql`${table.bio} IS NULL OR length(${table.bio}) <= 500`),
    check('user_session_version_chk', sql`${table.sessionVersion} >= 1`),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;

/** 公开用户列投影，排除内部 sessionVersion */
export const PUBLIC_USER_COLUMNS = {
  id: users.id,
  name: users.name,
  email: users.email,
  image: users.image,
  bio: users.bio,
  role: users.role,
  status: users.status,
  emailVerifiedAt: users.emailVerifiedAt,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
} as const;

export type PublicUserRow = Omit<UserRow, 'sessionVersion'>;
