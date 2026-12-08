import { render, toPlainText } from 'react-email'
import { createElement } from 'react'
import type { ReactElement } from 'react'
import type { EmailConfig, TransactionalEmailCopy, TransactionalEmailInput, TransactionalEmailTemplateInput } from './email.js'
import { InvitationEmail } from './email-templates/invitation.js'
import { EmailOtpEmail } from './email-templates/email-otp.js'
import { PasswordRecoveryEmail } from './email-templates/password-recovery.js'
import { SetPasswordEmail } from './email-templates/set-password.js'

const english: Readonly<Record<TransactionalEmailInput['kind'], TransactionalEmailCopy>> = {
  invitation: { subject: 'You are invited to {{appName}}', preview: 'Accept your invitation', title: 'You are invited', body: 'You have been invited to join {{appName}}.', action: 'Accept invitation', expires: 'This invitation expires {{expiresAt}}.', footer: 'If you were not expecting this invitation, you can ignore this email.' },
  'email-otp': { subject: 'Your sign-in code', preview: 'Your sign-in code', title: 'Verify your identity', body: 'Use this code to complete your sign-in.', action: 'Verification code', expires: 'This code expires in {{expiresInMinutes}} minutes.', footer: 'Never share this code. If you did not request it, you can ignore this email.' },
  'password-recovery': { subject: 'Reset your password', preview: 'Password recovery request', title: 'Reset your password', body: 'Use the link below to choose a new password.', action: 'Reset password', expires: 'This link expires {{expiresAt}}.', footer: 'If you did not request a reset, you can ignore this email.' },
  'set-password': { subject: 'Set your password', preview: 'Set a password for your account', title: 'Set your password', body: 'Choose a password to sign in to {{appName}}.', action: 'Set password', expires: 'This link expires {{expiresAt}}.', footer: 'If you did not request this, you can ignore this email.' },
}

export async function renderTransactionalEmail(config: EmailConfig | undefined, input: TransactionalEmailInput): Promise<{ to: string; subject: string; react: ReactElement }> {
  validateTemplateData(input)
  const localeValue = await config?.resolveLocale?.({ to: input.to, kind: input.kind }) ?? config?.defaultLocale ?? 'en'
  const locale = Intl.getCanonicalLocales(localeValue)[0]
  if (!locale) throw new TypeError('Email locale must be a valid BCP 47 language tag.')
  if (config?.logoUrl) {
    let logo: URL
    try { logo = new URL(config.logoUrl) } catch { throw new TypeError('Email logo URL must be an absolute HTTP(S) URL.') }
    if (logo.protocol !== 'https:' && logo.protocol !== 'http:') throw new TypeError('Email logo URL must use HTTP or HTTPS.')
  }
  const appName = config?.brandName?.trim() || 'aonida.'
  const data = formatDateValues(input.kind, input.data, locale)
  const requested = config?.translations?.[locale]?.[input.kind]
    ?? config?.translations?.[locale.split('-')[0]?.toLowerCase() ?? '']?.[input.kind]
  const copy = interpolateCopy({ ...english[input.kind], ...requested }, { appName, ...data })
  const props = { ...input, data, locale, appName, ...(config?.logoUrl ? { logoUrl: config.logoUrl } : {}), copy } as TransactionalEmailTemplateInput
  const override = config?.templates?.[input.kind] as ((value: TransactionalEmailTemplateInput) => ReactElement) | undefined
  const component = override ? createElement(override, props as never) : defaultTemplate(props)
  return { to: input.to, subject: copy.subject, react: component }
}

export async function renderReactEmail(react: ReactElement): Promise<{ html: string; text: string }> {
  const html = await render(react)
  const text = toPlainText(html)
  if (!html.trim() || !text.trim()) throw new TypeError('React Email rendered an empty message.')
  return { html, text }
}

function defaultTemplate(input: TransactionalEmailTemplateInput): ReactElement {
  switch (input.kind) {
    case 'invitation': return <InvitationEmail {...input as TransactionalEmailTemplateInput<'invitation'>} />
    case 'email-otp': return <EmailOtpEmail {...input as TransactionalEmailTemplateInput<'email-otp'>} />
    case 'password-recovery': return <PasswordRecoveryEmail {...input as TransactionalEmailTemplateInput<'password-recovery'>} />
    case 'set-password': return <SetPasswordEmail {...input as TransactionalEmailTemplateInput<'set-password'>} />
  }
}

function validateTemplateData(input: TransactionalEmailInput): void {
  if (!input || typeof input.to !== 'string' || !input.to.trim()) throw new TypeError('Transactional email requires a recipient.')
  if (!input.data || typeof input.data !== 'object' || Object.values(input.data).some(value => typeof value !== 'string' && typeof value !== 'number')) throw new TypeError('Transactional email data must contain only strings and numbers.')
  if (input.kind === 'email-otp') {
    if (typeof input.data.otp !== 'string' || !/^\d{4,12}$/.test(input.data.otp) || !Number.isInteger(input.data.expiresInMinutes) || input.data.expiresInMinutes <= 0) {
      throw new TypeError('Email OTP templates require a numeric one-time code and positive expiry.')
    }
    return
  }
  let url: URL
  try { url = new URL(input.data.url) } catch { throw new TypeError('Email action URLs must be absolute HTTP(S) URLs.') }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new TypeError('Email action URLs must use HTTP or HTTPS.')
  if (input.data.expiresAt !== undefined && Number.isNaN(new Date(input.data.expiresAt).getTime())) throw new TypeError('Email expiry dates must be valid ISO date strings.')
}

function formatDateValues(kind: TransactionalEmailInput['kind'], data: TransactionalEmailInput['data'], locale: string): TransactionalEmailInput['data'] {
  if (kind === 'email-otp') return data
  if (!('expiresAt' in data) || !data.expiresAt) return data
  const formatted = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(new Date(data.expiresAt))
  return { ...data, expiresAt: formatted }
}

function interpolateCopy(copy: Partial<TransactionalEmailCopy>, vars: Readonly<Record<string, string | number>>): TransactionalEmailCopy {
  const complete = { ...english.invitation, ...copy }
  if (Object.values(complete).some(value => typeof value !== 'string')) throw new TypeError('Email translation values must be strings.')
  return Object.fromEntries(Object.entries(complete).map(([key, value]) => [key, value.replace(/\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g, (_match, variable: string) => String(vars[variable] ?? ''))])) as unknown as TransactionalEmailCopy
}
