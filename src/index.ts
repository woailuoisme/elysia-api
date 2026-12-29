import { defineCommand, runMain } from 'citty';
import { inAotBuild } from 'elysia';
import {
  ADMIN_CREATE_ARGS,
  MIGRATE_ARGS,
  SEED_ARGS,
  executeAdminCreate,
  executeMigrate,
  executeSeed,
} from '@/lib/cli-commands';
import { name as APP_NAME, version as APP_VERSION } from '../package.json';

async function startServer(): Promise<void> {
  const [{ app }, { env }, { logger }, { registerShutdownHandlers }] = await Promise.all([
    import('@/app'),
    import('@/config/env'),
    import('@/lib/logger'),
    import('@/lib/shutdown'),
  ]);

  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    cleanupPromise ??= (async () => {
      await app.stop();
    })();
    return cleanupPromise;
  };

  // 在迁移与监听前注册信号处理，确保启动窗口收到 SIGINT/SIGTERM 也能幂等清理资源
  const signals = registerShutdownHandlers('Server', cleanup);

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
    await cleanup();
    throw error;
  }
}

const serveCommand = defineCommand({
  meta: { name: 'serve', description: 'Start the HTTP API server (default)' },
  run: () => startServer(),
});

const workerCommand = defineCommand({
  meta: { name: 'worker', description: 'Start the BullMQ queue and scheduler worker' },
  async run() {
    const { startWorker } = await import('@/worker');
    await startWorker();
  },
});

const migrateCommand = defineCommand({
  meta: { name: 'migrate', description: 'Apply pending Drizzle database migrations' },
  args: MIGRATE_ARGS,
  async run({ args }) {
    await executeMigrate(args.folder);
  },
});

const seedCommand = defineCommand({
  meta: { name: 'seed', description: 'Seed superadmin and optional fake users via drizzle-seed' },
  args: SEED_ARGS,
  async run({ args }) {
    const result = await executeSeed(args.count);
    const { logger } = await import('@/lib/logger');
    logger.info('Database seed completed', result);
  },
});

const adminCreateCommand = defineCommand({
  meta: { name: 'admin:create', description: 'Create an admin or superadmin account (non-interactive)' },
  args: {
    email: { ...ADMIN_CREATE_ARGS.email, required: true },
    name: { ...ADMIN_CREATE_ARGS.name, required: true },
    password: { ...ADMIN_CREATE_ARGS.password, required: true },
    role: ADMIN_CREATE_ARGS.role,
  },
  async run({ args }) {
    const result = await executeAdminCreate({
      email: args.email,
      name: args.name,
      password: args.password,
      role: args.role,
    });
    const { logger } = await import('@/lib/logger');
    if (!result.created) {
      logger.error('Admin user already exists', { email: result.email });
      process.exitCode = 1;
      return;
    }
    logger.info('Admin account created', { email: result.email, role: result.role });
  },
});

const main = defineCommand({
  meta: {
    name: APP_NAME,
    version: APP_VERSION,
    description: 'Elysia v2 API server, BullMQ worker, and runtime operational commands',
  },
  default: 'serve',
  subCommands: {
    serve: serveCommand,
    worker: workerCommand,
    migrate: migrateCommand,
    'db:migrate': migrateCommand,
    seed: seedCommand,
    'db:seed': seedCommand,
    'admin:create': adminCreateCommand,
  },
});

if (import.meta.main && !inAotBuild()) {
  void runMain(main);
}
