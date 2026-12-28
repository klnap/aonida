import { Text } from 'react-email'
import { EmailAction, EmailLayout } from 'aonida/email'
import type { AuthenticationEmailTemplateInput } from '../email.js'

export function InvitationEmail({ data, copy, appName, locale, logoUrl, branding }: AuthenticationEmailTemplateInput<'invitation'>) {
  return (
    <EmailLayout brand={branding} appName={appName} locale={locale} logoUrl={logoUrl} preview={copy.preview} title={copy.title} body={copy.body} footer={copy.footer}>
      {data.name ? <Text style={{ margin: '0 0 20px', color: '#343a40' }}>Hello {data.name},</Text> : null}
      <EmailAction label={copy.action} url={data.url} brand={branding} />
      {data.expiresAt ? <Text style={{ margin: 0, color: '#666666', fontSize: '14px' }}>{copy.expires}</Text> : null}
    </EmailLayout>
  )
}

export default Object.assign(InvitationEmail, { PreviewProps: {
  kind: 'invitation', to: 'editor@example.test', data: { name: 'Taylor', url: 'https://example.test/invitations/accept', expiresAt: '2026-12-15 12:00 UTC' },
  appName: 'Example Application', locale: 'en', copy: { subject: 'You are invited', preview: 'Accept your invitation', title: 'You are invited', body: 'You have been invited to join Example Application.', action: 'Accept invitation', expires: 'This invitation expires soon.', footer: 'If you were not expecting this invitation, you can ignore this email.' },
} as AuthenticationEmailTemplateInput<'invitation'> })
