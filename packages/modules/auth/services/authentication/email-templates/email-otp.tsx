import { Section, Text } from 'react-email'
import type { AuthenticationEmailTemplateInput } from '../email.js'
import { EmailLayout } from './_layout.js'

export function EmailOtpEmail({ data, copy, appName, locale, logoUrl }: AuthenticationEmailTemplateInput<'email-otp'>) {
  return (
    <EmailLayout appName={appName} locale={locale} logoUrl={logoUrl} preview={copy.preview} title={copy.title} body={copy.body} footer={copy.footer}>
      <Section aria-label={copy.action} style={{ margin: '24px 0', padding: '16px', borderRadius: '8px', backgroundColor: '#f7f7f8', textAlign: 'center' }}>
        <Text style={{ margin: 0, color: '#1f2937', fontSize: '28px', letterSpacing: '0.25em', fontWeight: 700 }}>{data.otp}</Text>
      </Section>
      <Text style={{ margin: 0, color: '#666666', fontSize: '14px' }}>{copy.expires}</Text>
    </EmailLayout>
  )
}

export default Object.assign(EmailOtpEmail, { PreviewProps: {
  kind: 'email-otp', to: 'editor@example.test', data: { otp: '482913', expiresInMinutes: 5 },
  appName: 'Example Application', locale: 'en', copy: { subject: 'Your sign-in code', preview: 'Your sign-in code', title: 'Verify your identity', body: 'Use this code to complete your sign-in.', action: 'Verification code', expires: 'This code expires in 5 minutes.', footer: 'Never share this code.' },
} as AuthenticationEmailTemplateInput<'email-otp'> })
