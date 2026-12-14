import { Button, Link, Section, Text } from 'react-email'
import type { AuthenticationEmailTemplateInput } from '../email.js'
import { EmailLayout } from './_layout.js'

export function SetPasswordEmail({ data, copy, appName, locale, logoUrl }: AuthenticationEmailTemplateInput<'set-password'>) {
  return (
    <EmailLayout appName={appName} locale={locale} logoUrl={logoUrl} preview={copy.preview} title={copy.title} body={copy.body} footer={copy.footer}>
      {data.name ? <Text style={{ margin: '0 0 20px', color: '#343a40' }}>Hello {data.name},</Text> : null}
      <Section style={{ margin: '24px 0', textAlign: 'center' }}>
        <Button type="button" href={data.url} style={{ display: 'inline-block', padding: '12px 20px', borderRadius: '8px', backgroundColor: '#1f2937', color: '#ffffff', fontSize: '16px', fontWeight: 600, textDecoration: 'none' }}>{copy.action}</Button>
      </Section>
      <Text style={{ margin: '0 0 12px', color: '#343a40' }}><Link href={data.url} style={{ color: '#1f2937', wordBreak: 'break-all' }}>{data.url}</Link></Text>
      {data.expiresAt ? <Text style={{ margin: 0, color: '#666666', fontSize: '14px' }}>{copy.expires}</Text> : null}
    </EmailLayout>
  )
}

export default Object.assign(SetPasswordEmail, { PreviewProps: {
  kind: 'set-password', to: 'editor@example.test', data: { name: 'Taylor', url: 'https://example.test/set-password?token=preview', expiresAt: '2026-12-15 12:00 UTC' },
  appName: 'Example Application', locale: 'en', copy: { subject: 'Set your password', preview: 'Set a password for your account', title: 'Set your password', body: 'Choose a password to sign in.', action: 'Set password', expires: 'This link expires soon.', footer: 'If you did not request this, you can ignore this email.' },
} as AuthenticationEmailTemplateInput<'set-password'> })
