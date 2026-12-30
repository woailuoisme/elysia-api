import { isNotNull, isNull, sql } from 'drizzle-orm';
import { check, index, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';

export const VERIFICATION_PURPOSES = ['verify_email', 'reset_password', 'change_email'] as const;
export type VerificationPurpose = (typeof VERIFICATION_PURPOSES)[number];

export const verificationPurposeEnum = pgEnum('verification_purpose', VERIFICATION_PURPOSES);

export const CREDENTIAL_PROVIDER_ID = 'credential' as const;

export const sessions = pgTable(
  'session',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('session_user_id_active_idx').on(table.userId, table.createdAt, table.id).where(isNull(table.revokedAt)),
    index('session_expires_at_idx').on(table.expiresAt),
    check('session_expires_after_created_chk', sql`${table.expiresAt} > ${table.createdAt}`),
  ],
);

export const accounts = pgTable(
  'account',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('account_provider_account_idx').on(table.providerId, table.accountId),
    uniqueIndex('account_user_provider_idx').on(table.userId, table.providerId),
    check('account_credential_password_chk', sql`${table.providerId} <> 'credential' OR ${table.password} IS NOT NULL`),
  ],
);

export const verifications = pgTable(
  'verification',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    identifier: verificationPurposeEnum('identifier').notNull(),
    value: text('value').notNull().unique(),
    target: text('target'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('verification_user_identifier_active_idx').on(table.userId, table.identifier).where(isNull(table.usedAt)),
    index('verification_active_target_idx').on(table.identifier, table.target).where(isNull(table.usedAt)),
    index('verification_expires_at_idx').on(table.expiresAt),
    index('verification_used_at_idx').on(table.usedAt).where(isNotNull(table.usedAt)),
    check(
      'verification_target_lower_len_chk',
      sql`${table.target} IS NULL OR (length(${table.target}) <= 255 AND ${table.target} = lower(${table.target}))`,
    ),
    check('verification_expires_after_created_chk', sql`${table.expiresAt} > ${table.createdAt}`),
    check(
      'verification_change_email_target_chk',
      sql`${table.identifier} <> 'change_email' OR ${table.target} IS NOT NULL`,
    ),
  ],
);

export type SessionRow = typeof sessions.$inferSelect;
export type NewSessionRow = typeof sessions.$inferInsert;
export type AccountRow = typeof accounts.$inferSelect;
export type NewAccountRow = typeof accounts.$inferInsert;
export type VerificationRow = typeof verifications.$inferSelect;
export type NewVerificationRow = typeof verifications.$inferInsert;
