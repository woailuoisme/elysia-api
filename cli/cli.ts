#!/usr/bin/env bun
import * as prompts from '@clack/prompts';
import { defineCommand, runMain } from 'citty';
import { parseAdminRole, validateAdminEmail, validateAdminName, validateAdminPassword } from '@/lib/admin-account';
import {
  ADMIN_CREATE_ARGS,
  MIGRATE_ARGS,
  SEED_ARGS,
  executeAdminCreate,
  executeMigrate,
  executeSeed,
  parseSeedCount,
} from '@/lib/cli-commands';
import { loadDotenvFile } from '../database/env';
import { version as APP_VERSION } from '../package.json';
import { crudScaffold } from './scaffold';
import { runSeedReset } from './seed';

loadDotenvFile();

const migrateCommand = defineCommand({
  meta: { name: 'migrate', description: 'Apply pending Drizzle database migrations' },
  args: MIGRATE_ARGS,
  async run({ args }) {
    await executeMigrate(args.folder);
    prompts.log.success(`Migrations applied from ${args.folder}`);
  },
});

const seedCommand = defineCommand({
  meta: { name: 'seed', description: 'Seed superadmin and optional fake users via drizzle-seed' },
  args: SEED_ARGS,
  async run({ args }) {
    const result = await executeSeed(args.count);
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
    const result = await runSeedReset(parseSeedCount(args.count));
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
  args: ADMIN_CREATE_ARGS,
  async run({ args }) {
    let email = args.email?.trim().toLowerCase();
    let name = args.name?.trim();
    let password = args.password;
    const role = parseAdminRole(args.role);

    if (!email || !name || !password) {
      prompts.intro('Create administrator account');
      if (!email) {
        const input = await prompts.text({
          message: 'Email address',
          placeholder: 'admin@example.com',
          validate: validateAdminEmail,
        });
        if (prompts.isCancel(input)) {
          prompts.cancel('Operation cancelled');
          return;
        }
        email = input;
      }
      if (!name) {
        const input = await prompts.text({
          message: 'Display name',
          placeholder: 'Administrator',
          validate: validateAdminName,
        });
        if (prompts.isCancel(input)) {
          prompts.cancel('Operation cancelled');
          return;
        }
        name = input;
      }
      if (!password) {
        const input = await prompts.password({
          message: 'Password (min 8 characters)',
          validate: validateAdminPassword,
        });
        if (prompts.isCancel(input)) {
          prompts.cancel('Operation cancelled');
          return;
        }
        password = input;
      }
    }

    const result = await executeAdminCreate({ email, name, password, role });
    if (!result.created) {
      prompts.log.error(`User already exists: ${result.email}`);
      process.exitCode = 1;
      return;
    }
    prompts.log.success(`Created ${result.role} account: ${result.email}`);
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
