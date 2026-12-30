import { Body, Container, Head, Heading, Html, pixelBasedPreset, Preview, Section, Tailwind, Text } from 'react-email';
import { AUTH_TOKEN } from '@/constants';
import type { VerificationPurpose } from '@/db/schema/auth';

export const OTP_TTL_MINUTES = Math.round(AUTH_TOKEN.OTP_TTL_SECONDS / 60);

interface AuthEmailCopy {
  subject: (appName: string) => string;
  otpLabel: string;
  heading: string;
  description: string;
  securityNote: string;
}

export const AUTH_EMAIL_COPY: Record<VerificationPurpose, AuthEmailCopy> = {
  verify_email: {
    subject: (appName) => `验证 ${appName} 邮箱`,
    otpLabel: '邮箱验证码（OTP）',
    heading: '验证邮箱',
    description: '输入下方验证码完成邮箱验证。',
    securityNote: '如非本人操作，忽略即可。',
  },
  reset_password: {
    subject: (appName) => `重置 ${appName} 密码`,
    otpLabel: '重置验证码（OTP）',
    heading: '重置密码',
    description: '输入下方验证码设置新密码。',
    securityNote: '如非本人操作，忽略即可，当前密码保持不变。',
  },
  change_email: {
    subject: (appName) => `确认 ${appName} 新邮箱`,
    otpLabel: '换邮验证码（OTP）',
    heading: '确认新邮箱',
    description: '输入下方验证码确认绑定；确认后将退出所有设备。',
    securityNote: '如非本人操作，忽略即可，原邮箱保持不变。',
  },
};

export interface AuthEmailTemplateProps {
  appName: string;
  otp: string;
}

export interface AuthActionEmailProps extends AuthEmailTemplateProps {
  kind: VerificationPurpose;
}

const tailwindConfig = {
  presets: [pixelBasedPreset],
  theme: {
    extend: {
      colors: {
        canvas: '#fafafa',
        ink: '#09090b',
        muted: '#52525b',
        subtle: '#71717a',
        surface: '#f4f4f5',
        line: '#e4e4e7',
      },
    },
  },
};

const otpDigitStyle = {
  paddingLeft: '8px',
  fontVariantNumeric: 'tabular-nums',
  userSelect: 'all',
  WebkitUserSelect: 'all',
} as const;

export function AuthActionEmail({ kind, appName, otp }: AuthActionEmailProps) {
  const copy = AUTH_EMAIL_COPY[kind];

  return (
    <Html lang="zh-CN">
      <Tailwind config={tailwindConfig}>
        <Head />
        <Body className="bg-canvas font-sans m-0 py-10 px-4 text-ink">
          <Preview>{`验证码 ${otp} · ${copy.heading}`}</Preview>
          <Container className="max-w-[440px] mx-auto">
            <Section className="bg-white border border-solid border-line rounded-[8px] px-8 py-9">
              <Text className="text-muted text-[12px] font-semibold tracking-[0.04em] leading-[16px] m-0 mb-7">
                {appName}
              </Text>
              <Heading
                as="h1"
                className="text-ink text-[20px] font-semibold tracking-[-0.02em] leading-[28px] m-0 mb-2"
              >
                {copy.heading}
              </Heading>
              <Text className="text-muted text-[14px] leading-[22px] m-0 mb-6">{copy.description}</Text>

              <Section className="bg-surface border border-solid border-line rounded-[6px] px-4 py-6 mb-6 text-center">
                <Text
                  className="font-mono text-ink text-[32px] font-semibold tracking-[8px] leading-[36px] m-0"
                  style={otpDigitStyle}
                >
                  {otp}
                </Text>
                <Text className="text-muted text-[12px] leading-[16px] m-0 mt-2">{OTP_TTL_MINUTES} 分钟内有效</Text>
              </Section>

              <Text className="text-subtle text-[12px] leading-[18px] m-0">{copy.securityNote}</Text>
            </Section>

            <Text className="text-subtle text-[11px] leading-[16px] text-center m-0 mt-5">
              {appName} · 系统自动发送，请勿直接回复
            </Text>
          </Container>
        </Body>
      </Tailwind>
    </Html>
  );
}
