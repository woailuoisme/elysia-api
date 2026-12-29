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
      logger.info('Server listening', {
        url: `http://${server.hostname}:${server.port}`,
      });
    },
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info('Graceful shutdown initiated', { signal });
    try {
      await app.stop();
      logger.info('Shutdown complete');
      process.exit(0);
    } catch (error) {
      logger.error('Error during graceful shutdown', { err: error });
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
    logger.fatal('Failed to start server', { err: error });
    process.exit(1);
  });
}
