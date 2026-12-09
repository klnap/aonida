import type { ReactNode } from 'react'
import { Body, Container, Head, Heading, Hr, Html, Img, Preview, Section, Text } from 'react-email'

export interface EmailLayoutProps {
  readonly appName: string
  readonly locale: string
  readonly logoUrl?: string | undefined
  readonly preview: string
  readonly title: string
  readonly body: string
  readonly footer: string
  readonly children: ReactNode
}

export function EmailLayout({ appName, locale, logoUrl, preview, title, body, footer, children }: EmailLayoutProps) {
  return (
    <Html lang={locale} dir="ltr">
      <Head />
      <Preview>{preview}</Preview>
      <Body style={{ margin: 0, backgroundColor: '#f7f7f8', color: '#202124', fontFamily: 'Arial, Helvetica, sans-serif' }}>
        <Container style={{ maxWidth: '560px', margin: '32px auto', padding: '32px', backgroundColor: '#ffffff', border: '1px solid #e5e7eb', borderRadius: '12px' }}>
          <Section style={{ textAlign: 'center', marginBottom: '24px' }}>
            {logoUrl
              ? <Img src={logoUrl} alt={appName} width="160" style={{ display: 'block', maxWidth: '160px', height: 'auto', margin: '0 auto' }} />
              : <Text style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>{appName}</Text>}
          </Section>
          <Heading as="h1" style={{ margin: '0 0 16px', color: '#202124', fontSize: '22px', lineHeight: '1.35', fontWeight: 600 }}>{title}</Heading>
          <Text style={{ margin: '0 0 20px', color: '#343a40', fontSize: '16px', lineHeight: '1.55' }}>{body}</Text>
          {children}
          <Hr style={{ margin: '28px 0 16px', borderColor: '#e5e7eb' }} />
          <Text style={{ margin: 0, color: '#666666', fontSize: '14px', lineHeight: '1.5' }}>{footer}</Text>
        </Container>
      </Body>
    </Html>
  )
}
