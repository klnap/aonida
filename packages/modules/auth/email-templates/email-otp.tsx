import { Text } from 'react-email'
import { EmailCode, EmailLayout } from 'aonida/email'
import type { AuthenticationEmailTemplateInput } from '../email.js'

export function EmailOtpEmail({ data, copy, appName, locale, logoUrl, branding }: AuthenticationEmailTemplateInput<'email-otp'>) {
  return (
    <EmailLayout brand={branding} appName={appName} locale={locale} logoUrl={logoUrl} preview={copy.preview} title={copy.title} body={copy.body} footer={copy.footer}>
      <EmailCode label={copy.action} code={data.otp} />
      <Text style={{ margin: 0, color: '#666666', fontSize: '14px' }}>{copy.expires}</Text>
    </EmailLayout>
  )
}

export default Object.assign(EmailOtpEmail, { PreviewProps: {
  kind: 'email-otp', to: 'editor@example.test', data: { otp: '482913', expiresInMinutes: 5 },
  appName: 'Example Application', locale: 'en', copy: { subject: 'Your sign-in code', preview: 'Your sign-in code', title: 'Verify your identity', body: 'Use this code to complete your sign-in.', action: 'Verification code', expires: 'This code expires in 5 minutes.', footer: 'Never share this code.' },
} as AuthenticationEmailTemplateInput<'email-otp'> })
