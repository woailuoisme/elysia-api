import { createTransport, type Transporter } from 'nodemailer';
import { render } from 'react-email';
import { Resend } from 'resend';
import { env } from '@/config/env';
import type { VerificationPurpose } from '@/db/schema/auth';
import { AUTH_EMAIL_COPY, AuthActionEmail, OTP_TTL_MINUTES } from '@/emails/auth-action-email';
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
  send(message: MailMessage): Promise<void> {
    log.info('Email delivery skipped (mailer not configured)', {
      to: maskEmail(message.to),
      subject: message.subject,
    });
    return Promise.resolve();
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

interface AuthEmailParams {
  to: string;
  otp: string;
}

async function buildAuthEmail(kind: VerificationPurpose, params: AuthEmailParams): Promise<MailMessage> {
  const copy = AUTH_EMAIL_COPY[kind];
  const text = `${copy.heading}\n\n${copy.description}\n\n${copy.otpLabel} ${params.otp}（${OTP_TTL_MINUTES} 分钟内有效）\n\n${copy.securityNote}\n\n${env.APP_NAME} · 系统自动发送，请勿直接回复\n`;
  const html = await render(AuthActionEmail({ kind, appName: env.APP_NAME, otp: params.otp }));
  return { to: params.to, subject: copy.subject(env.APP_NAME), html, text };
}

export function buildVerificationEmail(params: AuthEmailParams): Promise<MailMessage> {
  return buildAuthEmail('verify_email', params);
}

export function buildPasswordResetEmail(params: AuthEmailParams): Promise<MailMessage> {
  return buildAuthEmail('reset_password', params);
}

export function buildChangeEmailVerificationEmail(params: AuthEmailParams): Promise<MailMessage> {
  return buildAuthEmail('change_email', params);
}
