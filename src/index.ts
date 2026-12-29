import { inAotBuild } from 'elysia';
import { app } from '@/app';
import { env } from '@/config/env';
import { runMigrations } from '@/db/migrate';
import { logger } from '@/lib/logger';

export { app };

async function start(): Promise<void> {
  if (env.AUTO_MIGRATE) {
    await runMigrations();
  }

  app.listen(
    {
      port: env.PORT,
      hostname: env.HOST,
    },
    (server) => {
      logger.info(
        {
          host: server.hostname,
          port: server.port,
        },
        `${env.APP_NAME} is listening`,
      );
    },
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');
    try {
      await app.stop();
      logger.info('Shutdown complete');
      process.exit(0);
    } catch (error) {
      logger.error({ err: error }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

if (!inAotBuild()) {
  void start().catch((error: unknown) => {
    logger.fatal({ err: error }, 'Failed to start server');
    process.exit(1);
  });
}
