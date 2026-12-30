#!/usr/bin/env bun
import * as prompts from '@clack/prompts';
import { Command } from 'commander';
import { parseAdminRole, validateAdminEmail, validateAdminName, validateAdminPassword } from '@/lib/admin-account';
import {
  executeAdminCreate,
  executeMigrate,
  executeSeed,
  executeSeedReset,
  parseSeedCount,
  withMigrateOptions,
  withSeedOptions,
} from '@/lib/cli-commands';
import { loadDotenvFile } from '../database/env';
import { version as APP_VERSION } from '../package.json';
import { crudScaffold } from './scaffold';

export function createCliProgram(): Command {
  const program = new Command()
    .name('elysia-api')
    .version(APP_VERSION)
    .description('CLI tools for elysia-api (migrations, seeding, admin management, CRUD generator)');

  const db = program.command('db').description('Database migration and seed commands');

  withMigrateOptions(db.command('migrate').description('Apply pending Drizzle database migrations')).action(
    async (options: { folder: string }) => {
      await executeMigrate(options.folder);
      prompts.log.success(`Migrations applied from ${options.folder}`);
    },
  );

  withSeedOptions(db.command('seed').description('Seed superadmin and optional fake users via drizzle-seed')).action(
    async (options: { count: string }) => {
      const result = await executeSeed(options.count);
      prompts.log.success(`Seeded admin=${result.adminEmail}, fakeUsers=${result.seededUsers}`);
    },
  );

  withSeedOptions(
    db
      .command('seed:reset')
      .description('Reset database tables and reload seed data')
      .option('--yes', 'Confirm destructive reset in production', false),
  ).action(async (options: { count: string; yes: boolean }) => {
    if (process.env.NODE_ENV === 'production' && !options.yes) {
      throw new Error('Refusing to run db seed:reset in production without --yes');
    }
    const result = await executeSeedReset(parseSeedCount(options.count));
    prompts.log.success(`Reset & seeded admin=${result.adminEmail}, fakeUsers=${result.seededUsers}`);
  });

  const admin = program.command('admin').description('Administrative user commands');

  admin
    .command('create')
    .description('Create an admin or superadmin account')
    .option('--email <email>', 'Admin email address')
    .option('--name <name>', 'Display name')
    .option('--password <password>', 'Password (min 8 chars)')
    .option('--role <role>', 'Role: admin | superadmin', 'admin')
    .action(async (options: { email?: string; name?: string; password?: string; role: string }) => {
      let email = options.email?.trim().toLowerCase();
      let name = options.name?.trim();
      let password = options.password;
      const role = parseAdminRole(options.role);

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
    });

  program
    .command('make:crud')
    .description('Generate or remove an Elysia v2 CRUD feature module')
    .argument('[resource]', 'Resource name (e.g. articles)')
    .option('--fields <specs>', 'Field specs: "title:text!,slug:text!:unique,published:boolean=false"')
    .option('--scope <scope>', 'Feature scope: admin | client', 'admin')
    .option('--label <label>', 'OpenAPI tag label')
    .option('--interactive', 'Interactive prompts', false)
    .option('--dry-run', 'Preview without writing files', false)
    .option('--force', 'Overwrite existing files', false)
    .option('--skip-tests', 'Skip smoke test generation', false)
    .option('--delete', 'Delete generated resource files', false)
    .option('--with-schema', 'Delete schema file along with --delete', false)
    .action(
      async (
        resource: string | undefined,
        options: {
          fields?: string;
          scope: string;
          label?: string;
          interactive: boolean;
          dryRun: boolean;
          force: boolean;
          skipTests: boolean;
          delete: boolean;
          withSchema: boolean;
        },
      ) => {
        await crudScaffold(resource, options);
      },
    );

  return program;
}

if (import.meta.main) {
  loadDotenvFile();
  createCliProgram()
    .parseAsync(process.argv)
    .catch((error: unknown) => {
      prompts.log.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
