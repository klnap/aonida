import type { ReactElement } from 'react'
import type { EmailAdapterResult, EmailService } from '@aonida/runtime'
import { renderAuthenticationEmail } from './email-templates.js'

export type AuthenticationEmailKind = 'invitation' | 'email-otp' | 'password-recovery' | 'set-password'
export interface AuthenticationEmailDataByKind {
  invitation: { readonly url: string; readonly expiresAt?: string; readonly name?: string }
  'email-otp': { readonly otp: string; readonly expiresInMinutes: number }
  'password-recovery': { readonly url: string; readonly expiresAt?: string; readonly name?: string }
  'set-password': { readonly url: string; readonly expiresAt?: string; readonly name?: string }
}
export type AuthenticationEmailInput = {
  [K in AuthenticationEmailKind]: { readonly kind: K; readonly to: string; readonly data: AuthenticationEmailDataByKind[K] }
}[AuthenticationEmailKind]
export interface AuthenticationEmailCopy {
  readonly subject: string
  readonly preview: string
  readonly title: string
  readonly body: string
  readonly action: string
  readonly expires: string
  readonly footer: string
}
export type AuthenticationEmailTemplateInput<K extends AuthenticationEmailKind = AuthenticationEmailKind> = Extract<AuthenticationEmailInput, { readonly kind: K }> & {
  readonly locale: string
  readonly appName: string
  readonly logoUrl?: string
  readonly copy: AuthenticationEmailCopy
}

/** Authentication-owned presentation for Better Auth's transactional messages. */
export interface AuthenticationEmailConfig {
  readonly brandName?: string
  readonly logoUrl?: string
  readonly defaultLocale?: string
  readonly resolveLocale?: (input: { readonly to: string; readonly kind: AuthenticationEmailKind }) => string | Promise<string>
  readonly translations?: Readonly<Record<string, Partial<Record<AuthenticationEmailKind, Partial<AuthenticationEmailCopy>>>>>
  readonly templates?: Partial<{ [K in AuthenticationEmailKind]: (input: AuthenticationEmailTemplateInput<K>) => ReactElement }>
}

export interface AuthenticationEmailService {
  readonly deliveryAvailable: boolean
  sendTemplate(input: AuthenticationEmailInput): Promise<EmailAdapterResult>
}

export function createAuthenticationEmailService(email: EmailService, config?: AuthenticationEmailConfig): AuthenticationEmailService {
  return {
    deliveryAvailable: email.deliveryAvailable,
    async sendTemplate(input) {
      const { react, subject, to } = await renderAuthenticationEmail(config, input)
      return email.send({ to, subject, react })
    },
  }
}
