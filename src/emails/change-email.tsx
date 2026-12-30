import { AUTH_TOKEN } from '@/constants';
import { AuthActionEmail } from './auth-action-email';

export interface ChangeEmailProps {
  appName: string;
  name: string;
  actionUrl: string;
  otp?: string;
}

const OTP_MINUTES = Math.round(AUTH_TOKEN.OTP_TTL_SECONDS / 60);
const LINK_HOURS = Math.round(AUTH_TOKEN.VERIFY_TOKEN_TTL_SECONDS / 3600);

export function ChangeEmail({ appName, name, actionUrl, otp }: ChangeEmailProps) {
  return (
    <AuthActionEmail
      appName={appName}
      preview={otp ? `验证码 ${otp} · 确认新邮箱` : '确认你的新电子邮箱'}
      heading="确认新邮箱"
      recipientName={name}
      description={`请在 ${OTP_MINUTES} 分钟内输入下方验证码，或点击按钮确认绑定。确认后将退出所有设备。`}
      otp={otp}
      otpValidity={`验证码 ${OTP_MINUTES} 分钟内有效 · 链接 ${LINK_HOURS} 小时内有效`}
      actionUrl={actionUrl}
      actionLabel="确认新邮箱"
      securityNote="如非本人操作，忽略即可，原邮箱保持不变。"
    />
  );
}

ChangeEmail.PreviewProps = {
  appName: 'elysia-api',
  name: '林徽因',
  actionUrl: 'https://example.com/verify-email?token=ct_preview_token_0123456789abcdef',
  otp: '615028',
} satisfies ChangeEmailProps;

export default ChangeEmail;
