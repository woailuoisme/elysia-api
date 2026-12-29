import { getAppLogger } from '@/lib/logger';

const log = getAppLogger('runtime');

export interface ShutdownController {
  shutdown: (signal: string) => Promise<void>;
  dispose: () => void;
}

/** 注册幂等 SIGINT/SIGTERM 优雅关停处理器，并返回可解除监听的控制器 */
export function registerShutdownHandlers(label: string, cleanup: () => Promise<void>): ShutdownController {
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    log.info(`${label} graceful shutdown initiated`, { signal });
    try {
      await cleanup();
      log.info(`${label} shutdown complete`);
      process.exit(0);
    } catch (error) {
      log.error(`Error during ${label} graceful shutdown`, { err: error });
      process.exit(1);
    }
  };

  const onSigint = () => {
    void shutdown('SIGINT');
  };
  const onSigterm = () => {
    void shutdown('SIGTERM');
  };

  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);

  return {
    shutdown,
    dispose: () => {
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
    },
  };
}
