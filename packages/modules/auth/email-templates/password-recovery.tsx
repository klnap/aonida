import { Text } from 'react-email'
import { EmailAction, EmailLayout } from 'aonida/email'
import type { AuthenticationEmailTemplateInput } from '../email.js'

export function PasswordRecoveryEmail({ data, copy, appName, locale, logoUrl, branding }: AuthenticationEmailTemplateInput<'password-recovery'>) {
  return (
    <EmailLayout brand={branding} appName={appName} locale={locale} logoUrl={logoUrl} preview={copy.preview} title={copy.title} body={copy.body} footer={copy.footer}>
      {data.name ? <Text style={{ margin: '0 0 20px', color: '#343a40' }}>Hello {data.name},</Text> : null}
      <EmailAction label={copy.action} url={data.url} brand={branding} />
      {data.expiresAt ? <Text style={{ margin: 0, color: '#666666', fontSize: '14px' }}>{copy.expires}</Text> : null}
    </EmailLayout>
  )
}

export default Object.assign(PasswordRecoveryEmail, { PreviewProps: {
  kind: 'password-recovery', to: 'editor@example.test', data: { name: 'Taylor', url: 'https://example.test/reset-password#token=preview', expiresAt: '2026-12-15 12:00 UTC' },
  appName: 'Example Application', locale: 'en', copy: { subject: 'Reset your password', preview: 'Password recovery request', title: 'Reset your password', body: 'Use the link below to choose a new password.', action: 'Reset password', expires: 'This link expires soon.', footer: 'If you did not request a reset, you can ignore this email.' },
} as AuthenticationEmailTemplateInput<'password-recovery'> })
