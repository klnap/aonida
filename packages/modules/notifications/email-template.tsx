import { Section, Text } from 'react-email'
import type { NotificationResource } from './types.js'

export function notificationEmailContent(kind: 'mention' | 'reply', resource: NotificationResource | null) {
  const subject = kind === 'mention' ? 'You were mentioned in a discussion' : 'A discussion you follow has a reply'
  const description = kind === 'mention'
    ? 'A teammate mentioned you in an editorial discussion.'
    : 'A teammate replied to an editorial discussion you are part of.'
  return {
    subject,
    react: <Section>
      <Text style={{ color: '#222', fontSize: '16px', lineHeight: '24px' }}>{description}</Text>
      {resource?.model && <Text style={{ color: '#555', fontSize: '14px' }}>Model: {resource.model}</Text>}
      <Text style={{ color: '#555', fontSize: '14px' }}>Sign in to your aonida Dashboard to view the discussion.</Text>
    </Section>,
  }
}
