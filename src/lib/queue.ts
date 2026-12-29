import { type JobsOptions, Queue, type QueueOptions, createBunRedisClient } from 'bullmq';
import { inAotBuild } from 'elysia';
import { env } from '@/config/env';
import { getAppLogger } from '@/lib/logger';
import type { MailMessage } from '@/lib/mailer';

const log = getAppLogger('queue');

export const QUEUE_NAMES = {
  MAIL: 'mail',
  MAINTENANCE: 'maintenance',
} as const;

export const JOB_NAMES = {
  SEND_EMAIL: 'send-email',
  CLEANUP_EXPIRED_AUTH: 'cleanup-expired-auth-records',
} as const;

export interface SendEmailJobData {
  message: MailMessage;
  tokenRecordIds?: string[];
}

export type MaintenanceJobData = Record<string, never>;

export interface EnqueueEmailOptions {
  /** 延迟投递毫秒数（用于延迟队列） */
  delayMs?: number;
  /** 最终重试耗尽后需补偿清理的验证/OTP 记录 ID */
  tokenRecordIds?: string[];
}

export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2000,
  },
  // 限制已完结/失败任务保留量，配合 Valkey noeviction 防止内存无限增长
  removeOnComplete: { count: 1000, age: 86_400 },
  removeOnFail: { count: 5000, age: 7 * 86_400 },
};

/** 创建独立 Bun.RedisClient 并包装为 BullMQ IRedisClient（零 ioredis 依赖） */
export function createQueueConnection() {
  if (inAotBuild()) {
    throw new Error('BullMQ Redis connection must not be initialized during AOT build');
  }
  const client = new Bun.RedisClient(env.REDIS_URL, {
    connectionTimeout: 5000,
    autoReconnect: true,
    maxRetries: 10,
  });
  return createBunRedisClient(client, { lazyConnect: true });
}

export function buildQueueOptions(defaultJobOptions: JobsOptions): QueueOptions {
  return {
    connection: createQueueConnection(),
    prefix: env.APP_NAME,
    defaultJobOptions,
  };
}

export function buildEmailJobOptions(options: EnqueueEmailOptions = {}): JobsOptions {
  if (options.delayMs === undefined) {
    return {};
  }
  if (!Number.isFinite(options.delayMs) || options.delayMs < 0) {
    throw new RangeError('delayMs must be a non-negative finite number');
  }
  const delay = Math.trunc(options.delayMs);
  return delay > 0 ? { delay } : {};
}

const queueInstances = new Map<string, Queue>();

function getOrCreateQueue<Data>(name: string, defaultJobOptions: JobsOptions): Queue<Data, void> {
  const existing = queueInstances.get(name);
  if (existing) {
    return existing as Queue<Data, void>;
  }
  const queue = new Queue<Data, void>(name, buildQueueOptions(defaultJobOptions));
  queue.on('error', (error) => {
    log.error('BullMQ queue error', { queue: name, err: error });
  });
  queueInstances.set(name, queue);
  return queue;
}

export function getMailQueue(): Queue<SendEmailJobData, void> {
  return getOrCreateQueue<SendEmailJobData>(QUEUE_NAMES.MAIL, DEFAULT_JOB_OPTIONS);
}

export function getMaintenanceQueue(): Queue<MaintenanceJobData, void> {
  return getOrCreateQueue<MaintenanceJobData>(QUEUE_NAMES.MAINTENANCE, {
    ...DEFAULT_JOB_OPTIONS,
    attempts: 2,
  });
}

/** 投递即时或延迟邮件任务到 BullMQ mail 队列 */
export async function enqueueEmail(
  message: MailMessage,
  options: EnqueueEmailOptions = {},
): Promise<string | undefined> {
  const jobOptions = buildEmailJobOptions(options);
  const queue = getMailQueue();
  const job = await queue.add(
    JOB_NAMES.SEND_EMAIL,
    {
      message,
      ...(options.tokenRecordIds && options.tokenRecordIds.length > 0
        ? { tokenRecordIds: options.tokenRecordIds }
        : {}),
    },
    jobOptions,
  );
  return job.id;
}

/** 通过 BullMQ v6 upsertJobScheduler 注册幂等 UTC 定时任务（多副本只触发一次） */
export async function registerMaintenanceSchedulers(): Promise<void> {
  const queue = getMaintenanceQueue();
  await queue.upsertJobScheduler(
    JOB_NAMES.CLEANUP_EXPIRED_AUTH,
    {
      pattern: '0 0 * * * *',
      tz: 'UTC',
    },
    {
      name: JOB_NAMES.CLEANUP_EXPIRED_AUTH,
      data: {},
    },
  );
}

export async function closeQueues(): Promise<void> {
  const queues = [...queueInstances.values()];
  queueInstances.clear();
  await Promise.allSettled(queues.map((queue) => queue.close()));
}
