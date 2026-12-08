import type { EmailConfig, EmailMessage, TransactionalEmailCopy, TransactionalEmailInput, TransactionalEmailTemplateInput } from './email.js'

const english: Readonly<Record<TransactionalEmailInput['kind'], TransactionalEmailCopy>> = {
  invitation: { subject: 'You are invited to {{appName}}', preview: 'Accept your invitation', title: 'You are invited', body: 'You have been invited to join {{appName}}.', action: 'Accept invitation', expires: 'This invitation expires {{expiresAt}}.', footer: 'If you were not expecting this invitation, you can ignore this email.' },
  'email-otp': { subject: 'Your sign-in code', preview: 'Your sign-in code', title: 'Verify your identity', body: 'Use this code to complete your sign-in.', action: 'Verification code', expires: 'This code expires in {{expiresInMinutes}} minutes.', footer: 'Never share this code. If you did not request it, you can ignore this email.' },
  'password-recovery': { subject: 'Reset your password', preview: 'Password recovery request', title: 'Reset your password', body: 'Use the link below to choose a new password.', action: 'Reset password', expires: 'This link expires {{expiresAt}}.', footer: 'If you did not request a reset, you can ignore this email.' },
  'set-password': { subject: 'Set your password', preview: 'Set a password for your account', title: 'Set your password', body: 'Choose a password to sign in to {{appName}}.', action: 'Set password', expires: 'This link expires {{expiresAt}}.', footer: 'If you did not request this, you can ignore this email.' },
}

export async function renderTransactionalEmail(config: EmailConfig | undefined, input: TransactionalEmailInput): Promise<EmailMessage> {
  if (!input || typeof input.to !== 'string' || !input.to.trim()) throw new TypeError('Transactional email requires a recipient.')
  if (!Object.hasOwn(english, input.kind)) throw new TypeError('Unknown transactional email template.')
  if (!input.data || typeof input.data !== 'object' || Object.values(input.data).some(value => typeof value !== 'string' && typeof value !== 'number')) throw new TypeError('Transactional email data must contain only strings and numbers.')
  if (input.kind !== 'email-otp') {
    const url = input.data.url
    if (typeof url !== 'string') throw new TypeError(`The ${input.kind} template requires an action URL.`)
    let parsed: URL
    try { parsed = new URL(url) } catch { throw new TypeError('Email action URLs must be absolute HTTP(S) URLs.') }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new TypeError('Email action URLs must use HTTP or HTTPS.')
  } else if (typeof input.data.otp !== 'string' || !/^\d{4,12}$/.test(input.data.otp)) {
    throw new TypeError('Email OTP templates require a numeric one-time code.')
  }
  const locale = await config?.resolveLocale?.({ to: input.to, kind: input.kind }) ?? config?.defaultLocale ?? 'en'
  const language = Intl.getCanonicalLocales(locale)[0]
  if (!language) throw new TypeError('Email locale must be a valid BCP 47 language tag.')
  if (config?.logoUrl) {
    let logo: URL
    try { logo = new URL(config.logoUrl) } catch { throw new TypeError('Email logo URL must be an absolute HTTP(S) URL.') }
    if (logo.protocol !== 'https:' && logo.protocol !== 'http:') throw new TypeError('Email logo URL must use HTTP or HTTPS.')
  }
  const appName = config?.brandName?.trim() || 'aonida.'
  const data = formatDateValues(input.data, language)
  const values = { ...input, data, locale: language, appName, ...(config?.logoUrl ? { logoUrl: config.logoUrl } : {}), copy: copyFor(config, input.kind, language, appName, data) }
  const content = await config?.templates?.[input.kind]?.(values) ?? defaultTemplate(values)
  if (!content.subject.trim() || !content.html.trim() || !content.text.trim()) throw new TypeError('Email templates must provide a subject, HTML body, and plain-text body.')
  return { to: input.to, subject: content.subject, html: content.html, text: content.text }
}

function formatDateValues(data: TransactionalEmailInput['data'], locale: string): TransactionalEmailInput['data'] {
  const expiresAt = data.expiresAt
  if (typeof expiresAt !== 'string') return data
  const date = new Date(expiresAt)
  if (Number.isNaN(date.getTime())) return data
  return { ...data, expiresAt: new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(date) }
}

function copyFor(config: EmailConfig | undefined, kind: TransactionalEmailInput['kind'], locale: string, appName: string, data: TransactionalEmailInput['data']): TransactionalEmailCopy {
  const requested = config?.translations?.[locale]?.[kind]
    ?? config?.translations?.[locale.split('-')[0]?.toLowerCase() ?? '']?.[kind]
  const copy = { ...english[kind], ...requested }
  if (Object.values(copy).some(value => typeof value !== 'string')) throw new TypeError('Email translation values must be strings.')
  return Object.fromEntries(Object.entries(copy).map(([key, value]) => [key, interpolate(value, { appName, ...data })])) as unknown as TransactionalEmailCopy
}

function defaultTemplate(input: TransactionalEmailTemplateInput): { subject: string; html: string; text: string } {
  const actionUrl = input.data.url
  const detail = input.kind === 'email-otp' ? String(input.data.otp ?? '') : String(actionUrl ?? '')
  const logo = input.logoUrl ? `<img src="${escapeHtml(input.logoUrl)}" alt="${escapeHtml(input.appName)}" width="160" style="display:block;max-width:160px;height:auto;margin:0 auto 24px">` : `<p style="font-weight:600;text-align:center">${escapeHtml(input.appName)}</p>`
  const action = input.kind === 'email-otp'
    ? `<p style="font-size:28px;letter-spacing:0.25em;text-align:center;font-weight:700" aria-label="${escapeHtml(input.copy.action)}">${escapeHtml(detail)}</p>`
    : `<p style="text-align:center;margin:28px 0"><a href="${escapeHtml(detail)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#1f2937;color:#fff;text-decoration:none">${escapeHtml(input.copy.action)}</a></p><p style="word-break:break-all">${escapeHtml(detail)}</p>`
  const html = `<!doctype html><html lang="${escapeHtml(input.locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(input.copy.subject)}</title></head><body style="margin:0;background:#f7f7f8;color:#202124;font-family:Arial,Helvetica,sans-serif"><div style="display:none;max-height:0;overflow:hidden">${escapeHtml(input.copy.preview)}</div><main style="max-width:560px;margin:32px auto;padding:32px;background:#fff;border:1px solid #e5e7eb;border-radius:12px">${logo}<h1 style="font-size:22px">${escapeHtml(input.copy.title)}</h1><p>${escapeHtml(input.copy.body)}</p>${action}<p>${escapeHtml(input.copy.expires)}</p><hr style="border:0;border-top:1px solid #e5e7eb"><p style="color:#666;font-size:14px">${escapeHtml(input.copy.footer)}</p></main></body></html>`
  const text = [input.appName, '', input.copy.title, '', input.copy.body, '', input.copy.action, detail, '', input.copy.expires, '', input.copy.footer].join('\n')
  return { subject: input.copy.subject, html, text }
}

function interpolate(value: string, vars: Readonly<Record<string, string | number>>): string {
  return value.replace(/\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g, (_match, key: string) => String(vars[key] ?? ''))
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}
