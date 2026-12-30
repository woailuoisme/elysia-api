import { type Transporter, createTransport } from 'nodemailer';
import type { ReactElement } from 'react';
import { render } from 'react-email';
import { Resend } from 'resend';
import { env } from '@/config/env';
import { AUTH_TOKEN } from '@/constants';
import { ChangeEmail } from '@/emails/change-email';
import { ResetPasswordEmail } from '@/emails/reset-password';
import { VerifyEmail } from '@/emails/verify-email';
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

function buildActionUrl(actionPath: string, token: string): string {
  const baseUrl = env.APP_URL.replace(/\/+$/u, '');
  return `${baseUrl}${actionPath}?token=${encodeURIComponent(token)}`;
}

function buildPlainText(params: {
  name: string;
  actionVerb: string;
  actionUrl: string;
  token: string;
  otp?: string;
  otpLabel: string;
}): string {
  const otpMinutes = Math.round(AUTH_TOKEN.OTP_TTL_SECONDS / 60);
  const otpBlock = params.otp ? `\n${params.otpLabel} ${params.otp}（${otpMinutes} 分钟内有效）\n` : '';
  return `你好，${params.name}：${otpBlock}\n${params.actionVerb}：\n${params.actionUrl}\n\n验证令牌：${params.token}\n\n${env.APP_NAME} · 系统自动发送，请勿直接回复\n`;
}

async function renderMailMessage(
  to: string,
  subject: string,
  element: ReactElement,
  text: string,
): Promise<MailMessage> {
  const html = await render(element);
  return { to, subject, html, text };
}

export async function buildVerificationEmail(params: {
  to: string;
  name: string;
  token: string;
  otp?: string;
}): Promise<MailMessage> {
  const actionUrl = buildActionUrl('/verify-email', params.token);
  return renderMailMessage(
    params.to,
    `验证你的 ${env.APP_NAME} 电子邮箱`,
    VerifyEmail({ appName: env.APP_NAME, name: params.name, actionUrl, otp: params.otp }),
    buildPlainText({
      name: params.name,
      actionVerb: '点击链接验证邮箱',
      actionUrl,
      token: params.token,
      otp: params.otp,
      otpLabel: '邮箱验证码（OTP）',
    }),
  );
}

export async function buildPasswordResetEmail(params: {
  to: string;
  name: string;
  token: string;
  otp?: string;
}): Promise<MailMessage> {
  const actionUrl = buildActionUrl('/reset-password', params.token);
  return renderMailMessage(
    params.to,
    `重置你的 ${env.APP_NAME} 登录密码`,
    ResetPasswordEmail({ appName: env.APP_NAME, name: params.name, actionUrl, otp: params.otp }),
    buildPlainText({
      name: params.name,
      actionVerb: '点击链接重置密码',
      actionUrl,
      token: params.token,
      otp: params.otp,
      otpLabel: '重置验证码（OTP）',
    }),
  );
}

export async function buildChangeEmailVerificationEmail(params: {
  to: string;
  name: string;
  token: string;
  otp?: string;
}): Promise<MailMessage> {
  const actionUrl = buildActionUrl('/verify-email', params.token);
  return renderMailMessage(
    params.to,
    `确认你的新 ${env.APP_NAME} 电子邮箱`,
    ChangeEmail({ appName: env.APP_NAME, name: params.name, actionUrl, otp: params.otp }),
    buildPlainText({
      name: params.name,
      actionVerb: '点击链接确认新邮箱',
      actionUrl,
      token: params.token,
      otp: params.otp,
      otpLabel: '换邮验证码（OTP）',
    }),
  );
}
