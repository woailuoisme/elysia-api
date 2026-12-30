import { AUTH_TOKEN } from '@/constants';
import { AuthActionEmail } from './auth-action-email';

export interface ResetPasswordEmailProps {
  appName: string;
  name: string;
  actionUrl: string;
  otp?: string;
}

const OTP_MINUTES = Math.round(AUTH_TOKEN.OTP_TTL_SECONDS / 60);
const LINK_HOURS = Math.round(AUTH_TOKEN.RESET_TOKEN_TTL_SECONDS / 3600);

export function ResetPasswordEmail({ appName, name, actionUrl, otp }: ResetPasswordEmailProps) {
  return (
    <AuthActionEmail
      appName={appName}
      preview={otp ? `验证码 ${otp} · 重置密码` : '重置你的登录密码'}
      heading="重置登录密码"
      recipientName={name}
      description={`请在 ${OTP_MINUTES} 分钟内输入下方验证码，或点击按钮设置新密码。`}
      otp={otp}
      otpValidity={`验证码 ${OTP_MINUTES} 分钟内有效 · 链接 ${LINK_HOURS} 小时内有效`}
      actionUrl={actionUrl}
      actionLabel="重置密码"
      securityNote="如非本人操作，忽略即可，当前密码保持不变。"
    />
  );
}

ResetPasswordEmail.PreviewProps = {
  appName: 'elysia-api',
  name: '林徽因',
  actionUrl: 'https://example.com/reset-password?token=rt_preview_token_0123456789abcdef',
  otp: '739154',
} satisfies ResetPasswordEmailProps;

export default ResetPasswordEmail;
