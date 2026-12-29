import { type Job, Worker } from 'bullmq';
import { env } from '@/config/env';
import { closeDatabase } from '@/db';
import { cleanupVerificationTokens } from '@/features/auth/service';
import { getAppLogger } from '@/lib/logger';
import { maskEmail } from '@/lib/mailer';
import {
  JOB_NAMES,
  type MaintenanceJobData,
  QUEUE_NAMES,
  type SendEmailJobData,
  closeQueues,
  createQueueConnection,
  registerMaintenanceSchedulers,
} from '@/lib/queue';
import { closeRedis } from '@/lib/redis';
import { registerShutdownHandlers } from '@/lib/shutdown';
import { getServices } from '@/services';

const log = getAppLogger('worker');

export function getMaxAttempts(job: Pick<Job, 'opts'>): number {
  return job.opts.attempts ?? 1;
}

export function isFinalJobFailure(job: Pick<Job, 'attemptsMade' | 'opts' | 'finishedOn'>): boolean {
  return Boolean(job.finishedOn) || job.attemptsMade >= getMaxAttempts(job);
}

export async function processEmailJob(name: string, data: SendEmailJobData): Promise<void> {
  if (name !== JOB_NAMES.SEND_EMAIL) {
    log.warn('Ignoring unknown mail job', { name });
    return;
  }
  await getServices().mailer.send(data.message);
}

export async function compensateFinalEmailFailure(
  job: Pick<Job<SendEmailJobData>, 'id' | 'data' | 'attemptsMade' | 'opts' | 'finishedOn'>,
): Promise<boolean> {
  const ids = job.data.tokenRecordIds;
  if (!isFinalJobFailure(job) || !ids || ids.length === 0) {
    return false;
  }
  const failedCount = await cleanupVerificationTokens(ids);
  if (failedCount > 0) {
    log.warn('Some email compensation deletions failed', {
      jobId: job.id,
      to: maskEmail(job.data.message.to),
      failedCount,
    });
  }
  return true;
}

export async function processMaintenanceJob(name: string): Promise<void> {
  if (name !== JOB_NAMES.CLEANUP_EXPIRED_AUTH) {
    log.warn('Ignoring unknown maintenance job', { name });
    return;
  }
  const deleted = await getServices().authRepo.deleteExpiredRecords(new Date());
  if (deleted.sessions > 0 || deleted.tokens > 0) {
    log.info('Cleaned up expired auth records', deleted);
  }
}

export async function startWorker(): Promise<void> {
  const prefix = env.APP_NAME;
  const pendingCompensations = new Set<Promise<unknown>>();

  const mailWorker = new Worker<SendEmailJobData, void>(
    QUEUE_NAMES.MAIL,
    async (job) => {
      await processEmailJob(job.name, job.data);
    },
    {
      connection: createQueueConnection(),
      prefix,
      concurrency: 5,
    },
  );

  const maintenanceWorker = new Worker<MaintenanceJobData, void>(
    QUEUE_NAMES.MAINTENANCE,
    async (job) => {
      await processMaintenanceJob(job.name);
    },
    {
      connection: createQueueConnection(),
      prefix,
      concurrency: 1,
    },
  );

  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    cleanupPromise ??= (async () => {
      await Promise.allSettled([mailWorker.close(), maintenanceWorker.close()]);
      if (pendingCompensations.size > 0) {
        await Promise.allSettled(pendingCompensations);
      }
      await closeQueues();
      closeRedis();
      await closeDatabase();
    })();
    return cleanupPromise;
  };

  // 先注册信号处理，确保启动阶段（如注册 scheduler）收到 SIGINT/SIGTERM 也能优雅关闭 worker
  const signals = registerShutdownHandlers('Worker', cleanup);

  mailWorker.on('failed', (job, error) => {
    if (!job) {
      log.error('Mail job failed without job metadata', { err: error });
      return;
    }
    log.error('Mail job failed', {
      err: error,
      jobId: job.id,
      to: maskEmail(job.data.message.to),
      attemptsMade: job.attemptsMade,
      maxAttempts: getMaxAttempts(job),
      finalFailure: isFinalJobFailure(job),
    });
    const task = compensateFinalEmailFailure(job)
      .catch((cleanupError: unknown) => {
        log.warn('Email failure compensation failed', { err: cleanupError, jobId: job.id });
      })
      .finally(() => {
        pendingCompensations.delete(task);
      });
    pendingCompensations.add(task);
  });

  mailWorker.on('error', (error) => {
    log.error('Mail worker error', { err: error });
  });

  maintenanceWorker.on('failed', (job, error) => {
    log.error('Maintenance job failed', { err: error, jobId: job?.id, name: job?.name });
  });

  maintenanceWorker.on('error', (error) => {
    log.error('Maintenance worker error', { err: error });
  });

  try {
    await registerMaintenanceSchedulers();
  } catch (error) {
    signals.dispose();
    await cleanup();
    throw error;
  }

  log.info('BullMQ worker started', {
    prefix,
    queues: [QUEUE_NAMES.MAIL, QUEUE_NAMES.MAINTENANCE],
  });
}
