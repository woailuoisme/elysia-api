import { AuthActionEmail, type AuthEmailTemplateProps } from './auth-action-email';

export default function VerifyEmail(props: AuthEmailTemplateProps) {
  return <AuthActionEmail kind="verify_email" {...props} />;
}

VerifyEmail.PreviewProps = {
  appName: 'elysia-api',
  otp: '482910',
} satisfies AuthEmailTemplateProps;
