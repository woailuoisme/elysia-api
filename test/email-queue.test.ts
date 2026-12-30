import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { env } from '@/config/env';
import {
  buildChangeEmailVerificationEmail,
  buildPasswordResetEmail,
  buildVerificationEmail,
  maskEmail,
} from '@/lib/mailer';
import {
  buildEmailJobOptions,
  buildQueueOptions,
  closeQueues,
  DEFAULT_JOB_OPTIONS,
  enqueueEmail,
  getMailQueue,
  getMaintenanceQueue,
  JOB_NAMES,
  registerMaintenanceSchedulers,
} from '@/lib/queue';
import { configureServices, resetServices } from '@/services';
import { compensateFinalEmailFailure, isFinalJobFailure, processEmailJob, processMaintenanceJob } from '@/worker';
import { createMemoryAuthStore, createMemoryMailer } from './helpers/memory-repos';

describe('mailer, queue, and worker', () => {
  afterEach(async () => {
    await closeQueues();
    resetServices();
  });

  it('masks email addresses safely for logs', () => {
    expect(maskEmail('ada@example.com')).toBe('a***@example.com');
    expect(maskEmail('invalid')).toBe('***');
  });

  it('renders React Email OTP-only templates into HTML and plain text without links', async () => {
    const [verify, reset, change] = await Promise.all([
      buildVerificationEmail({ to: 'ada@example.com', otp: '482910' }),
      buildPasswordResetEmail({ to: 'ada@example.com', otp: '739154' }),
      buildChangeEmailVerificationEmail({ to: 'new@example.com', otp: '615028' }),
    ]);

    expect(verify.html).toContain('lang="zh-CN"');
    expect(verify.html).toContain('482910');
    expect(verify.html).toContain('user-select:all');
    expect(verify.html).toContain('系统自动发送，请勿直接回复');
    expect(verify.html).not.toContain('<a ');
    expect(verify.html).not.toContain('href=');
    expect(verify.html).not.toContain(env.APP_URL);
    expect(verify.html).not.toContain('验证令牌：');
    expect(verify.text).toContain('482910');
    expect(verify.text).not.toContain('http://');
    expect(verify.text).not.toContain('https://');
    expect(verify.text).not.toContain('验证令牌：');
    expect(reset.subject).toContain('重置');
    expect(reset.text).toContain('739154');
    expect(change.subject).toContain('确认');
    expect(change.text).toContain('615028');
  });

  it('validates queue options and delayed job options strictly', () => {
    const queueOpts = buildQueueOptions(DEFAULT_JOB_OPTIONS);
    expect(queueOpts.prefix).toBe(env.APP_NAME);
    expect(queueOpts.defaultJobOptions?.attempts).toBe(3);
    expect(queueOpts.defaultJobOptions?.removeOnComplete).toEqual({ count: 1000, age: 86_400 });
    expect(queueOpts.defaultJobOptions?.removeOnFail).toEqual({ count: 5000, age: 7 * 86_400 });

    expect(buildEmailJobOptions()).toEqual({});
    expect(buildEmailJobOptions({ delayMs: 0 })).toEqual({});
    expect(buildEmailJobOptions({ delayMs: 0.5 })).toEqual({});
    expect(buildEmailJobOptions({ delayMs: 5000.9 })).toEqual({ delay: 5000 });
    expect(() => buildEmailJobOptions({ delayMs: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => buildEmailJobOptions({ delayMs: Number.NaN })).toThrow(RangeError);
    expect(() => buildEmailJobOptions({ delayMs: -10 })).toThrow(RangeError);
  });

  it('attaches error listeners and configures enqueueEmail/scheduler on BullMQ queues', async () => {
    const mailQueue = getMailQueue();
    const maintenanceQueue = getMaintenanceQueue();
    expect(mailQueue.opts.prefix).toBe(env.APP_NAME);
    expect(mailQueue.listenerCount('error')).toBeGreaterThan(0);
    expect(maintenanceQueue.listenerCount('error')).toBeGreaterThan(0);

    const addSpy = spyOn(mailQueue, 'add').mockResolvedValue({ id: 'job-delayed' } as never);
    const schedulerSpy = spyOn(maintenanceQueue, 'upsertJobScheduler').mockResolvedValue({} as never);
    try {
      const message = { to: 'a@example.com', subject: 'hi', text: 'hi', html: '<p>hi</p>' };
      const id = await enqueueEmail(message, { delayMs: 2500, tokenRecordIds: ['t1'] });
      expect(id).toBe('job-delayed');
      expect(addSpy).toHaveBeenCalledWith(JOB_NAMES.SEND_EMAIL, { message, tokenRecordIds: ['t1'] }, { delay: 2500 });

      await registerMaintenanceSchedulers();
      expect(schedulerSpy).toHaveBeenCalledWith(
        JOB_NAMES.CLEANUP_EXPIRED_AUTH,
        { pattern: '0 0 * * * *', tz: 'UTC' },
        { name: JOB_NAMES.CLEANUP_EXPIRED_AUTH, data: {} },
      );
    } finally {
      addSpy.mockRestore();
      schedulerSpy.mockRestore();
    }
  });

  it('delivers only recognized mail jobs via configured mailer', async () => {
    const mailer = createMemoryMailer();
    configureServices({ mailer });
    const message = { to: 'a@example.com', subject: 'hi', text: 'hi', html: '<p>hi</p>' };
    await processEmailJob('unknown-job', { message });
    expect(mailer.sent).toHaveLength(0);

    await processEmailJob(JOB_NAMES.SEND_EMAIL, { message });
    expect(mailer.sent).toEqual([message]);
  });

  it('compensates token records on final attempt and UnrecoverableError (finishedOn)', async () => {
    const authStore = createMemoryAuthStore();
    const deleteSpy = mock(async () => {});
    authStore.repo.deleteVerificationsByIds = deleteSpy;
    configureServices({ authRepo: authStore.repo });

    const message = { to: 'a@example.com', subject: 'hi', text: 'hi', html: '<p>hi</p>' };
    const intermediate = await compensateFinalEmailFailure({
      id: 'job-1',
      data: { message, tokenRecordIds: ['t1', 't2'] },
      attemptsMade: 1,
      opts: { attempts: 3 },
      finishedOn: undefined,
    });
    expect(intermediate).toBe(false);
    expect(deleteSpy).not.toHaveBeenCalled();

    expect(isFinalJobFailure({ attemptsMade: 1, opts: { attempts: 3 }, finishedOn: Date.now() })).toBe(true);
    const unrecoverable = await compensateFinalEmailFailure({
      id: 'job-2',
      data: { message, tokenRecordIds: ['t1'] },
      attemptsMade: 1,
      opts: { attempts: 3 },
      finishedOn: Date.now(),
    });
    expect(unrecoverable).toBe(true);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith(['t1']);

    const final = await compensateFinalEmailFailure({
      id: 'job-3',
      data: { message, tokenRecordIds: ['t2', 't3'] },
      attemptsMade: 3,
      opts: { attempts: 3 },
      finishedOn: undefined,
    });
    expect(final).toBe(true);
    expect(deleteSpy).toHaveBeenCalledTimes(2);
    expect(deleteSpy).toHaveBeenCalledWith(['t2', 't3']);
  });

  it('cleans up expired auth records on maintenance job', async () => {
    const authStore = createMemoryAuthStore();
    const now = new Date();
    await authStore.repo.createVerifications([
      {
        id: 'expired-tok',
        userId: 'u1',
        identifier: 'verify_email',
        value: 'hash-1',
        expiresAt: new Date(now.getTime() - 10_000),
        createdAt: new Date(now.getTime() - 20_000),
      },
    ]);
    configureServices({ authRepo: authStore.repo });

    await processMaintenanceJob('unknown-job');
    expect(authStore.verificationsByValue.size).toBe(1);

    await processMaintenanceJob(JOB_NAMES.CLEANUP_EXPIRED_AUTH);
    expect(authStore.verificationsByValue.size).toBe(0);
  });
});
