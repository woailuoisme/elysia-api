import { Command } from 'commander';
import { inAotBuild } from 'elysia';
import {
  executeAdminCreate,
  executeMigrate,
  executeSeed,
  withMigrateOptions,
  withSeedOptions,
} from '@/lib/cli-commands';
import { name as APP_NAME, version as APP_VERSION } from '../package.json';

export type { App } from './app';

async function startServer(): Promise<void> {
  const [{ app }, { env }, { logger }, { registerShutdownHandlers }] = await Promise.all([
    import('@/app'),
    import('@/config/env'),
    import('@/lib/logger'),
    import('@/lib/shutdown'),
  ]);

  // 在迁移与监听前注册信号处理，确保启动窗口收到 SIGINT/SIGTERM 也能幂等清理资源
  const signals = registerShutdownHandlers('Server', async () => {
    await app.stop();
  });

  try {
    if (env.AUTO_MIGRATE) {
      const { runMigrations } = await import('@/db/migrate');
      await runMigrations();
    }

    app.listen(
      {
        port: env.PORT,
        hostname: env.HOST,
      },
      (server) => {
        logger.info('Server listening', {
          url: `http://${server.hostname}:${server.port}`,
        });
      },
    );
  } catch (error) {
    signals.dispose();
    await signals.runCleanup();
    throw error;
  }
}

const program = new Command()
  .name(APP_NAME)
  .version(APP_VERSION)
  .description('Elysia v2 API server, BullMQ worker, and runtime operational commands');

program.command('serve', { isDefault: true }).description('Start the HTTP API server (default)').action(startServer);

program
  .command('worker')
  .description('Start the BullMQ queue and scheduler worker')
  .action(async () => {
    const { startWorker } = await import('@/worker');
    await startWorker();
  });

withMigrateOptions(
  program.command('migrate').alias('db:migrate').description('Apply pending Drizzle database migrations'),
).action(async (options: { folder: string }) => {
  await executeMigrate(options.folder);
});

withSeedOptions(
  program.command('seed').alias('db:seed').description('Seed superadmin and optional fake users via drizzle-seed'),
).action(async (options: { count: string }) => {
  const result = await executeSeed(options.count);
  const { logger } = await import('@/lib/logger');
  logger.info('Database seed completed', result);
});

program
  .command('admin:create')
  .description('Create an admin or superadmin account (non-interactive)')
  .requiredOption('--email <email>', 'Admin email address')
  .requiredOption('--name <name>', 'Display name')
  .requiredOption('--password <password>', 'Password (min 8 chars)')
  .option('--role <role>', 'Role: admin | superadmin', 'admin')
  .action(async (options: { email: string; name: string; password: string; role: string }) => {
    const result = await executeAdminCreate(options);
    const { logger } = await import('@/lib/logger');
    if (!result.created) {
      logger.error('Admin user already exists', { email: result.email });
      process.exitCode = 1;
      return;
    }
    logger.info('Admin account created', { email: result.email, role: result.role });
  });

if (import.meta.main && !inAotBuild()) {
  program.parseAsync(process.argv).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
