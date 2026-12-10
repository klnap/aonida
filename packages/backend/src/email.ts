import type { Logger } from './logging.js'
import type { ReactElement } from 'react'

export interface EmailAddress {
  readonly address: string
  readonly name?: string
}

export interface EmailAttachment {
  readonly filename: string
  readonly content: Uint8Array
  readonly contentType?: string
}

/** Provider-neutral transactional message. Attachments are memory-backed to avoid implicit filesystem or URL access. */
export interface EmailMessage {
  readonly from?: EmailAddress | string
  readonly to: EmailAddress | string | readonly (EmailAddress | string)[]
  readonly cc?: EmailAddress | string | readonly (EmailAddress | string)[]
  readonly bcc?: EmailAddress | string | readonly (EmailAddress | string)[]
  readonly replyTo?: EmailAddress | string | readonly (EmailAddress | string)[]
  readonly subject: string
  readonly html?: string
  readonly text?: string
  readonly attachments?: readonly EmailAttachment[]
}

/** Compatibility shape for consumers that explicitly render before calling an adapter. */
export interface EmailTemplateContent { readonly subject: string; readonly html: string; readonly text: string }

/** Messages accepted by the service. React content is rendered server-side before reaching an adapter. */
export type EmailInput = Omit<EmailMessage, 'html' | 'text'> & (
  | { readonly react: ReactElement; readonly html?: never; readonly text?: never }
  | { readonly react?: never; readonly html?: string; readonly text?: string }
)

export interface EmailAdapterResult {
  /** Accepted by the configured adapter, not a claim of recipient delivery. */
  readonly accepted: boolean
  readonly acceptedRecipients?: readonly string[]
  readonly rejectedRecipients?: readonly string[]
  readonly messageId?: string
}

export interface EmailAdapter {
  readonly name: string
  /** False for safe development adapters that intentionally do not deliver messages. */
  readonly delivers: boolean
  readonly defaultFrom?: EmailAddress | string
  send(message: EmailMessage): Promise<EmailAdapterResult>
}

export interface EmailConfig {
  readonly adapter?: EmailAdapter
  readonly from?: EmailAddress | string
  readonly brandName?: string
  readonly logoUrl?: string
  readonly defaultLocale?: string
  readonly resolveLocale?: (input: { readonly to: string; readonly kind: TransactionalEmailKind }) => string | Promise<string>
  readonly translations?: Readonly<Record<string, Partial<Record<TransactionalEmailKind, Partial<TransactionalEmailCopy>>>>>
  readonly templates?: Partial<{
    invitation: (input: TransactionalEmailTemplateInput<'invitation'>) => ReactElement
    'email-otp': (input: TransactionalEmailTemplateInput<'email-otp'>) => ReactElement
    'password-recovery': (input: TransactionalEmailTemplateInput<'password-recovery'>) => ReactElement
    'set-password': (input: TransactionalEmailTemplateInput<'set-password'>) => ReactElement
  }>
}

export interface EmailService {
  readonly adapterName: string
  /** False means the adapter is a non-delivering development sink. */
  readonly deliveryAvailable: boolean
  send(message: EmailInput): Promise<EmailAdapterResult>
  sendTemplate(input: TransactionalEmailInput): Promise<EmailAdapterResult>
}

export type TransactionalEmailKind = 'invitation' | 'email-otp' | 'password-recovery' | 'set-password'
export interface TransactionalEmailDataByKind {
  invitation: { readonly url: string; readonly expiresAt?: string; readonly name?: string }
  'email-otp': { readonly otp: string; readonly expiresInMinutes: number }
  'password-recovery': { readonly url: string; readonly expiresAt?: string; readonly name?: string }
  'set-password': { readonly url: string; readonly expiresAt?: string; readonly name?: string }
}
export type TransactionalEmailInput = {
  [K in TransactionalEmailKind]: { readonly kind: K; readonly to: string; readonly data: TransactionalEmailDataByKind[K] }
}[TransactionalEmailKind]
export interface TransactionalEmailCopy {
  readonly subject: string
  readonly preview: string
  readonly title: string
  readonly body: string
  readonly action: string
  readonly expires: string
  readonly footer: string
}
export type TransactionalEmailTemplateInput<K extends TransactionalEmailKind = TransactionalEmailKind> = Extract<TransactionalEmailInput, { readonly kind: K }> & {
  readonly locale: string
  readonly appName: string
  readonly logoUrl?: string
  readonly copy: TransactionalEmailCopy
}

export function createEmailService(config: EmailConfig | EmailAdapter | undefined, logger?: Logger): EmailService {
  const resolved = config && 'send' in config ? { adapter: config } : config
  const adapter = resolved?.adapter ?? consoleEmailAdapter(logger)
  if (!adapter.name.trim() || typeof adapter.send !== 'function' || typeof adapter.delivers !== 'boolean') {
    throw new TypeError('Email adapters must provide a name, delivers flag, and send function.')
  }
  const deliver = async (message: EmailMessage): Promise<EmailAdapterResult> => {
    const prepared = validateEmailMessage(message, resolved?.from ?? adapter.defaultFrom)
    try {
      const result = await adapter.send(prepared)
      if (!result || typeof result.accepted !== 'boolean') throw new TypeError('Email adapters must report whether the provider accepted the message.')
      return result
    } catch {
      logger?.({ level: 'error', component: 'email', event: 'delivery.failed', code: 'EMAIL_DELIVERY_FAILED' })
      throw new Error('Email delivery failed.')
    }
  }
  const send = async (input: EmailInput): Promise<EmailAdapterResult> => {
    const { react, ...message } = input
    let rendered: EmailMessage = message
    if (react !== undefined) {
      try {
        const { renderReactEmail } = await import('./email-templates.js')
        rendered = { ...message, ...(await renderReactEmail(react)) }
      } catch {
        logger?.({ level: 'error', component: 'email', event: 'render.failed', code: 'EMAIL_RENDER_FAILED' })
        throw new Error('Email rendering failed.')
      }
    }
    return deliver(rendered)
  }
  return {
    adapterName: adapter.name,
    deliveryAvailable: adapter.delivers,
    send,
    async sendTemplate(input) {
      const { renderTransactionalEmail } = await import('./email-templates.js')
      const { react, subject, to } = await renderTransactionalEmail(resolved, input)
      try { return await send({ to, subject, react }) }
      catch (error) {
        if (error instanceof Error && error.message === 'Email rendering failed.') throw error
        throw error
      }
    },
  }
}

/** Logs only recipient and subject. This adapter explicitly does not send email. */
export function consoleEmailAdapter(logger?: Logger): EmailAdapter {
  return {
    name: 'console',
    delivers: false,
    defaultFrom: 'dev@localhost.test',
    async send(message) {
      logger?.({ level: 'info', component: 'email', event: 'delivery.skipped', to: safeAddresses(message.to), subject: message.subject })
      return { accepted: false }
    },
  }
}

function validateEmailMessage(message: EmailMessage, defaultFrom?: EmailAddress | string): EmailMessage {
  if (!message || typeof message !== 'object') throw new TypeError('An email message is required.')
  const from = message.from ?? defaultFrom
  if (!from) throw new TypeError('Email requires a sender, configured on the message or Email Service.')
  if (!hasAddress(from)) throw new TypeError('Email sender is invalid.')
  for (const [label, value] of [['cc', message.cc], ['bcc', message.bcc], ['replyTo', message.replyTo]] as const) {
    if (value !== undefined && !hasAddress(value)) throw new TypeError(`Email ${label} address is invalid.`)
  }
  const subject = typeof message.subject === 'string' ? message.subject.trim() : ''
  if (!subject || subject.length > 998 || /[\r\n]/.test(subject)) throw new TypeError('Email subject must contain 1 to 998 characters and no line breaks.')
  if (!hasAddress(message.to)) throw new TypeError('Email requires at least one recipient.')
  if (message.html === undefined && message.text === undefined) throw new TypeError('Email requires an HTML or plain-text body.')
  for (const [label, body] of [['html', message.html], ['text', message.text]] as const) {
    if (body !== undefined && (typeof body !== 'string' || body.length > 10_000_000)) throw new TypeError(`Email ${label} body must be a string no longer than 10 MB.`)
  }
  if (message.attachments && (message.attachments.length > 20 || message.attachments.reduce((total, item) => total + (item?.content?.byteLength ?? 0), 0) > 25_000_000 || message.attachments.some(item =>
    !item || typeof item.filename !== 'string' || !item.filename.trim() || item.filename.length > 255 ||
    !(item.content instanceof Uint8Array) || item.content.byteLength > 10_000_000))) {
    throw new TypeError('Email attachments must contain at most 20 in-memory files of no more than 10 MB each.')
  }
  return { ...message, from, subject }
}

function hasAddress(value: EmailMessage['to']): boolean {
  const values = Array.isArray(value) ? value : [value]
  return values.length > 0 && values.length <= 100 && values.every(item => typeof item === 'string' ? validAddress(item) :
    Boolean(item && typeof item.address === 'string' && validAddress(item.address) && (!item.name || !/[\r\n]/.test(item.name))))
}

function validAddress(value: string): boolean {
  return value.length <= 320 && !/[\r\n]/.test(value) && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)
}

function safeAddresses(value: EmailMessage['to']): string {
  return (Array.isArray(value) ? value : [value]).map(item => typeof item === 'string' ? item : item.address).join(', ')
}
