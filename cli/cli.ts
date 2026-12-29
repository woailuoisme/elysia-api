#!/usr/bin/env bun
import * as prompts from '@clack/prompts';
import { defineCommand, runMain } from 'citty';
import { closeDatabase, getDb } from '@/db';
import { runMigrations } from '@/db/migrate';
import type { UserRole } from '@/db/schema/users';
import { createDrizzleAuthRepository } from '@/features/auth/repository';
import { generateUuidV7 } from '@/lib/crypto';
import { hashPassword } from '@/lib/password';
import { loadDotenvFile } from '../database/env';
import { version as APP_VERSION } from '../package.json';
import { crudScaffold } from './scaffold';
import { runSeed, runSeedReset } from './seed';

loadDotenvFile();

function parseCount(raw: string | undefined): number {
  if (!raw || raw.trim() === '') {
    return 0;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 100_000) {
    throw new Error('--count must be an integer between 0 and 100000');
  }
  return value;
}

const migrateCommand = defineCommand({
  meta: { name: 'migrate', description: 'Apply pending Drizzle database migrations' },
  args: {
    folder: { type: 'string', description: 'Migrations folder path', default: './database/migrations' },
  },
  async run({ args }) {
    try {
      await runMigrations(args.folder);
      prompts.log.success(`Migrations applied from ${args.folder}`);
    } finally {
      await closeDatabase();
    }
  },
});

const seedCommand = defineCommand({
  meta: { name: 'seed', description: 'Seed superadmin and optional fake users via drizzle-seed' },
  args: {
    count: { type: 'string', description: 'Number of fake regular users to generate (default: 0)', default: '0' },
  },
  async run({ args }) {
    const result = await runSeed(parseCount(args.count));
    prompts.log.success(`Seeded admin=${result.adminEmail}, fakeUsers=${result.seededUsers}`);
  },
});

const seedResetCommand = defineCommand({
  meta: { name: 'seed:reset', description: 'Reset database tables and reload seed data' },
  args: {
    count: { type: 'string', description: 'Number of fake regular users to generate (default: 0)', default: '0' },
    yes: { type: 'boolean', description: 'Confirm destructive reset in production', default: false },
  },
  async run({ args }) {
    if (process.env.NODE_ENV === 'production' && !args.yes) {
      throw new Error('Refusing to run db seed:reset in production without --yes');
    }
    const result = await runSeedReset(parseCount(args.count));
    prompts.log.success(`Reset & seeded admin=${result.adminEmail}, fakeUsers=${result.seededUsers}`);
  },
});

const dbCommand = defineCommand({
  meta: { name: 'db', description: 'Database migration and seed commands' },
  subCommands: {
    migrate: migrateCommand,
    seed: seedCommand,
    'seed:reset': seedResetCommand,
  },
});

const createAdminCommand = defineCommand({
  meta: { name: 'create', description: 'Create an admin or superadmin account' },
  args: {
    email: { type: 'string', description: 'Admin email address' },
    name: { type: 'string', description: 'Display name' },
    password: { type: 'string', description: 'Password (min 8 chars)' },
    role: { type: 'string', description: 'Role: admin | superadmin', default: 'admin' },
  },
  async run({ args }) {
    let email = args.email?.trim().toLowerCase();
    let name = args.name?.trim();
    let password = args.password;
    const roleRaw = args.role?.trim() || 'admin';
    if (roleRaw !== 'admin' && roleRaw !== 'superadmin') {
      throw new Error(`Invalid --role "${roleRaw}". Expected "admin" or "superadmin".`);
    }
    const role: UserRole = roleRaw;

    if (!email || !name || !password) {
      prompts.intro('Create administrator account');
      if (!email) {
        const input = await prompts.text({
          message: 'Email address',
          placeholder: 'admin@example.com',
          validate: (value) => (!value?.includes('@') ? 'Enter a valid email address' : undefined),
        });
        if (prompts.isCancel(input)) {
          prompts.cancel('Operation cancelled');
          return;
        }
        email = input.trim().toLowerCase();
      }
      if (!name) {
        const input = await prompts.text({
          message: 'Display name',
          placeholder: 'Administrator',
          validate: (value) => (!value?.trim() ? 'Display name is required' : undefined),
        });
        if (prompts.isCancel(input)) {
          prompts.cancel('Operation cancelled');
          return;
        }
        name = input.trim();
      }
      if (!password) {
        const input = await prompts.password({
          message: 'Password (min 8 characters)',
          validate: (value) => (!value || value.length < 8 ? 'Minimum 8 characters required' : undefined),
        });
        if (prompts.isCancel(input)) {
          prompts.cancel('Operation cancelled');
          return;
        }
        password = input;
      }
    }

    const repo = createDrizzleAuthRepository(getDb);
    try {
      const existing = await repo.findUserByEmail(email);
      if (existing) {
        prompts.log.error(`User already exists: ${email}`);
        process.exitCode = 1;
        return;
      }
      const now = new Date();
      await repo.createUser({
        id: generateUuidV7(),
        email,
        passwordHash: await hashPassword(password),
        name,
        bio: null,
        role,
        status: 'active',
        emailVerifiedAt: now,
        sessionVersion: 1,
        createdAt: now,
        updatedAt: now,
      });
      prompts.log.success(`Created ${role} account: ${email}`);
    } finally {
      await closeDatabase();
    }
  },
});

const adminCommand = defineCommand({
  meta: { name: 'admin', description: 'Administrative user commands' },
  subCommands: { create: createAdminCommand },
});

const scaffoldCommand = defineCommand({
  meta: { name: 'crud:scaffold', description: 'Generate or remove an Elysia v2 CRUD feature module' },
  args: {
    resource: { type: 'positional', description: 'Resource name (e.g. articles)', required: false },
    fields: { type: 'string', description: 'Field specs: "title:text!,slug:text!:unique,published:boolean=false"' },
    label: { type: 'string', description: 'OpenAPI tag label' },
    interactive: { type: 'boolean', description: 'Interactive prompts', default: false },
    dryRun: { type: 'boolean', description: 'Preview without writing files', default: false },
    force: { type: 'boolean', description: 'Overwrite existing files', default: false },
    skipTests: { type: 'boolean', description: 'Skip smoke test generation', default: false },
    delete: { type: 'boolean', description: 'Delete generated resource files', default: false },
    withSchema: { type: 'boolean', description: 'Delete schema file along with --delete', default: false },
  },
  async run({ args }) {
    await crudScaffold(args.resource, {
      fields: args.fields,
      label: args.label,
      interactive: args.interactive,
      dryRun: args.dryRun,
      force: args.force,
      skipTests: args.skipTests,
      delete: args.delete,
      withSchema: args.withSchema,
    });
  },
});

const main = defineCommand({
  meta: {
    name: 'elysia-api',
    version: APP_VERSION,
    description: 'CLI tools for elysia-api (migrations, seeding, admin management, CRUD scaffold)',
  },
  subCommands: {
    db: dbCommand,
    admin: adminCommand,
    'crud:scaffold': scaffoldCommand,
  },
});

await runMain(main);
