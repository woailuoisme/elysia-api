import { AuthActionEmail, type AuthEmailTemplateProps } from './auth-action-email';

export default function ResetPasswordEmail(props: AuthEmailTemplateProps) {
  return <AuthActionEmail kind="reset_password" {...props} />;
}

ResetPasswordEmail.PreviewProps = {
  appName: 'elysia-api',
  otp: '739154',
} satisfies AuthEmailTemplateProps;
