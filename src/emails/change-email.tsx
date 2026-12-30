import { AuthActionEmail, type AuthEmailTemplateProps } from './auth-action-email';

export default function ChangeEmail(props: AuthEmailTemplateProps) {
  return <AuthActionEmail kind="change_email" {...props} />;
}

ChangeEmail.PreviewProps = {
  appName: 'elysia-api',
  otp: '615028',
} satisfies AuthEmailTemplateProps;
