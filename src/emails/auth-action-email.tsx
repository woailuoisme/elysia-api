import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  pixelBasedPreset,
  Preview,
  Section,
  Tailwind,
  Text,
} from 'react-email';
import { AUTH_TOKEN } from '@/constants';

const OTP_TTL_MINUTES = Math.round(AUTH_TOKEN.OTP_TTL_SECONDS / 60);
const DEFAULT_OTP_VALIDITY = `${OTP_TTL_MINUTES} 分钟内有效`;

export interface AuthActionEmailProps {
  appName: string;
  preview: string;
  heading: string;
  recipientName: string;
  description: string;
  otp?: string;
  otpValidity?: string;
  actionUrl: string;
  actionLabel: string;
  securityNote: string;
}

const tailwindConfig = {
  presets: [pixelBasedPreset],
  theme: {
    extend: {
      colors: {
        canvas: '#fafafa',
        ink: '#09090b',
        brand: '#18181b',
        body: '#3f3f46',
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
} as const;

const dividerStyle = {
  border: 'none',
  borderTop: '1px solid #e4e4e7',
  margin: '28px 0 18px',
} as const;

export function AuthActionEmail({
  appName,
  preview,
  heading,
  recipientName,
  description,
  otp,
  otpValidity = DEFAULT_OTP_VALIDITY,
  actionUrl,
  actionLabel,
  securityNote,
}: AuthActionEmailProps) {
  return (
    <Html lang="zh-CN">
      <Tailwind config={tailwindConfig}>
        <Head />
        <Body className="bg-canvas font-sans m-0 py-10 px-4 text-ink">
          <Preview>{preview}</Preview>
          <Container className="max-w-[465px] mx-auto">
            <Section className="bg-white border border-solid border-line rounded-[8px] px-8 py-9">
              <Text className="text-muted text-[12px] font-semibold tracking-[0.04em] leading-[16px] m-0 mb-7">
                {appName}
              </Text>
              <Heading
                as="h1"
                className="text-ink text-[20px] font-semibold tracking-[-0.02em] leading-[28px] m-0 mb-3"
              >
                {heading}
              </Heading>
              <Text className="text-body text-[14px] leading-[22px] m-0 mb-2">你好，{recipientName}：</Text>
              <Text className="text-muted text-[14px] leading-[22px] m-0 mb-6">{description}</Text>

              {otp ? (
                <Section className="bg-surface border border-solid border-line rounded-[6px] px-4 py-5 mb-5 text-center">
                  <Text
                    className="font-mono text-ink text-[32px] font-semibold tracking-[8px] leading-[36px] m-0"
                    style={otpDigitStyle}
                  >
                    {otp}
                  </Text>
                  <Text className="text-muted text-[12px] leading-[16px] m-0 mt-2">{otpValidity}</Text>
                </Section>
              ) : null}

              <Button
                href={actionUrl}
                className="bg-brand text-white text-[14px] font-medium leading-[20px] px-6 py-3 rounded-[6px] no-underline text-center block box-border"
              >
                {actionLabel}
              </Button>

              <Hr style={dividerStyle} />

              <Text className="text-subtle text-[12px] leading-[18px] m-0 mb-1">无法点击按钮？可复制链接打开：</Text>
              <Text className="text-[12px] leading-[18px] break-all m-0 mb-4">
                <Link href={actionUrl} className="text-muted underline">
                  {actionUrl}
                </Link>
              </Text>
              <Text className="text-subtle text-[12px] leading-[18px] m-0">{securityNote}</Text>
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
