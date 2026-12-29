import { escape as escapeHtml, withTimeout } from 'es-toolkit';
import { type Transporter, createTransport } from 'nodemailer';
import { Resend } from 'resend';
import { env, isTest } from '@/config/env';
import { getAppLogger } from '@/lib/logger';

const log = getAppLogger('mailer');

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** 对日志中的邮箱地址进行脱敏处理，例如 `ada@example.com` -> `a***@example.com` */
export function maskEmail(email: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex <= 0) {
    return '***';
  }
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  return `${local[0]}***@${domain}`;
}

export class SmtpMailer implements Mailer {
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor(options: { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string }) {
    this.from = options.from;
    this.transporter = createTransport({
      host: options.host,
      port: options.port,
      secure: options.secure,
      ...(options.user ? { auth: { user: options.user, pass: options.pass ?? '' } } : {}),
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
    });
  }
}

export class ResendMailer implements Mailer {
  private readonly client: Resend;
  private readonly from: string;

  constructor(options: { apiKey: string; from: string }) {
    this.from = options.from;
    this.client = new Resend(options.apiKey);
  }

  async send(message: MailMessage): Promise<void> {
    const result = await this.client.emails.send({
      from: this.from,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
    });
    if (result.error) {
      throw new Error(`Resend email delivery failed: ${result.error.message}`);
    }
  }
}

export class LoggingMailer implements Mailer {
  async send(message: MailMessage): Promise<void> {
    await Promise.resolve();
    log.info('Email delivery skipped (RESEND_API_KEY not configured)', {
      to: maskEmail(message.to),
      subject: message.subject,
    });
  }
}

export function createMailer(): Mailer {
  if (env.MAIL_DRIVER === 'smtp') {
    return new SmtpMailer({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      ...(env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : {}),
      from: env.MAIL_FROM,
    });
  }

  if (!env.RESEND_API_KEY) {
    return new LoggingMailer();
  }

  return new ResendMailer({
    apiKey: env.RESEND_API_KEY,
    from: env.MAIL_FROM,
  });
}

const pendingEmails = new Set<Promise<void>>();

export interface DispatchEmailOptions {
  sync?: boolean;
  onFailure?: (error: unknown) => Promise<void> | void;
}

/** 优雅停机时等待在途后台邮件任务完成（带超时保护） */
export async function drainBackgroundEmails(timeoutMs = 5000): Promise<void> {
  if (pendingEmails.size === 0) {
    return;
  }
  await withTimeout(() => Promise.allSettled(pendingEmails), timeoutMs).catch(() => undefined);
}

/**
 * 异步投递邮件：测试环境直接 await 便于断言；运行期登记到 pendingEmails 以便优雅停机排空。
 * 提供 onFailure 回调用于发送失败时执行补偿（例如删除未成功发出的 OTP/令牌记录）。
 */
export async function dispatchEmail(
  mailer: Mailer,
  message: MailMessage,
  options?: DispatchEmailOptions,
): Promise<void> {
  const runSync = options?.sync ?? isTest;
  if (runSync) {
    try {
      await mailer.send(message);
    } catch (error) {
      await options?.onFailure?.(error);
      throw error;
    }
    return;
  }

  const task = mailer
    .send(message)
    .then(() => undefined)
    .catch(async (error: unknown) => {
      log.error('Background email dispatch failed', {
        err: error,
        to: maskEmail(message.to),
        subject: message.subject,
      });
      try {
        await options?.onFailure?.(error);
      } catch (cleanupError) {
        log.warn('Email failure compensation callback failed', { err: cleanupError, to: maskEmail(message.to) });
      }
    })
    .finally(() => {
      pendingEmails.delete(task);
    });

  pendingEmails.add(task);
}

function buildTokenOtpEmail(params: {
  to: string;
  name: string;
  token: string;
  otp?: string;
  subject: string;
  actionPath: string;
  otpLabel: string;
  actionVerb: string;
}): MailMessage {
  const actionUrl = `${env.APP_URL}${params.actionPath}?token=${encodeURIComponent(params.token)}`;
  const otpLine = params.otp ? `\n${params.otpLabel}: ${params.otp}\n` : '';
  const otpHtml = params.otp
    ? `<p>${escapeHtml(params.otpLabel)}: <strong style="font-size:18px;letter-spacing:2px">${escapeHtml(params.otp)}</strong></p>`
    : '';
  return {
    to: params.to,
    subject: params.subject,
    text: `Hi ${params.name},${otpLine}\n${params.actionVerb} by opening:\n${actionUrl}\n\nOr use token: ${params.token}\n`,
    html: `<p>Hi ${escapeHtml(params.name)},</p>${otpHtml}<p>${escapeHtml(params.actionVerb)} by clicking <a href="${actionUrl}">this link</a>.</p><p>Token: <code>${escapeHtml(params.token)}</code></p>`,
  };
}

export function buildVerificationEmail(params: { to: string; name: string; token: string; otp?: string }): MailMessage {
  return buildTokenOtpEmail({
    ...params,
    subject: `Verify your ${env.APP_NAME} email address`,
    actionPath: '/verify-email',
    otpLabel: 'Verification code (OTP)',
    actionVerb: 'Verify your email',
  });
}

export function buildPasswordResetEmail(params: {
  to: string;
  name: string;
  token: string;
  otp?: string;
}): MailMessage {
  return buildTokenOtpEmail({
    ...params,
    subject: `Reset your ${env.APP_NAME} password`,
    actionPath: '/reset-password',
    otpLabel: 'Reset code (OTP)',
    actionVerb: 'Reset your password',
  });
}
