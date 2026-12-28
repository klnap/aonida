import type { ReactNode } from 'react'
import { Body, Button, Container, Head, Heading, Hr, Html, Img, Link, Preview, Section, Text } from 'react-email'
import type { EmailBranding } from './branding.js'

export interface EmailLayoutProps {
  readonly brand?: EmailBranding | undefined
  readonly appName?: string | undefined
  readonly logoUrl?: string | undefined
  readonly locale?: string | undefined
  readonly preview: string
  readonly title: string
  readonly body?: string
  readonly footer?: string
  readonly children: ReactNode
}

/** Shared table-based presentation for all transactional application email. */
export function EmailLayout({ brand, appName, logoUrl, locale = 'en', preview, title, body, footer, children }: EmailLayoutProps) {
  const name = appName?.trim() || brand?.name || 'aonida.'
  const logo = logoUrl ?? brand?.logoUrl
  const theme = brand?.theme
  return (
    <Html lang={locale} dir="ltr">
      <Head />
      <Preview>{preview}</Preview>
      <Body style={{ margin: 0, backgroundColor: theme?.backgroundColor ?? '#f7f7f8', color: theme?.foregroundColor ?? '#202124', fontFamily: 'Arial, Helvetica, sans-serif' }}>
        <Container style={{ width: '100%', maxWidth: '560px', boxSizing: 'border-box', margin: '24px auto', padding: '24px', backgroundColor: '#ffffff', border: '1px solid #e5e7eb' }}>
          <Section style={{ marginBottom: '24px', textAlign: 'center' }}>
            {logo ? <Img src={logo} alt={name} width="96" style={{ display: 'block', maxWidth: '96px', height: 'auto', margin: '0 auto 8px' }} /> : null}
            <Text style={{ margin: 0, color: theme?.foregroundColor ?? '#202124', fontSize: '18px', lineHeight: '24px', fontWeight: 600, overflowWrap: 'anywhere' }}>{name}</Text>
          </Section>
          <Heading as="h1" style={{ margin: '0 0 16px', color: theme?.foregroundColor ?? '#202124', fontSize: '22px', lineHeight: '1.35', fontWeight: 600, overflowWrap: 'anywhere' }}>{title}</Heading>
          {body ? <Text style={{ margin: '0 0 20px', color: theme?.foregroundColor ?? '#202124', fontSize: '16px', lineHeight: '1.55', overflowWrap: 'anywhere' }}>{body}</Text> : null}
          {children}
          {footer ? <>
            <Hr style={{ margin: '28px 0 16px', borderColor: '#e5e7eb' }} />
            <Text style={{ margin: 0, color: '#555b62', fontSize: '14px', lineHeight: '1.5', overflowWrap: 'anywhere' }}>{footer}</Text>
          </> : null}
        </Container>
      </Body>
    </Html>
  )
}

export function EmailAction({ label, url, brand }: { readonly label: string; readonly url: string; readonly brand?: EmailBranding | undefined }) {
  const theme = brand?.theme
  return <>
    <Section style={{ margin: '24px 0', textAlign: 'center' }}>
      <Button href={url} aria-label={label} style={{
        display: 'inline-block', boxSizing: 'border-box', maxWidth: '100%', padding: '12px 20px',
        borderRadius: theme?.button?.borderRadius ?? 8, backgroundColor: theme?.button?.backgroundColor ?? theme?.accentColor ?? '#1f2937',
        color: theme?.button?.foregroundColor ?? '#ffffff', fontSize: '16px', lineHeight: '24px', fontWeight: 600,
        textDecoration: 'none', overflowWrap: 'anywhere',
      }}>{label}</Button>
    </Section>
    <Text style={{ margin: '0 0 12px', fontSize: '14px', lineHeight: '1.5', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>
      <Link href={url} aria-label={label + ' link'} style={{ color: theme?.accentColor ?? '#1f2937', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>{url}</Link>
    </Text>
  </>
}

export function EmailCode({ label, code }: { readonly label: string; readonly code: string }) {
  return (
    <Section role="group" aria-label={label} style={{ margin: '24px 0', padding: '16px', border: '1px solid #e5e7eb', backgroundColor: '#f7f7f8', textAlign: 'center' }}>
      <Text style={{ margin: 0, color: '#202124', fontFamily: 'Consolas, Menlo, monospace', fontSize: '28px', lineHeight: '1.4', letterSpacing: '0.2em', fontWeight: 700, userSelect: 'text' }}>{code}</Text>
    </Section>
  )
}
