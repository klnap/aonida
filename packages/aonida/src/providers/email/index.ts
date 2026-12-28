export { resendAdapter, type ResendAdapterOptions } from './resend.js'
import { emailOutcome, type EmailDisposition, type EmailRecipientOutcome } from './outcomes.js'
export type { EmailDisposition, EmailRecipientOutcome } from './outcomes.js'
import { ConfigurationError, OperationError } from '../../errors.js'
import type { Logger } from '../../logging.js'
import type { ReactElement } from 'react'
import { validateEmailBranding } from './branding.js'
import type { EmailBranding } from './branding.js'

export type { EmailBranding, EmailBrandingTheme } from './branding.js'
export { EmailAction, EmailCode, EmailLayout } from './layout.js'
export type { EmailLayoutProps } from './layout.js'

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
  /** Stable across safe retries of one logical send. */
  readonly deliveryKey?: string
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
  readonly disposition?: EmailDisposition
  readonly outcomes?: readonly EmailRecipientOutcome[]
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
  /** Release provider-owned connections or clients when the application closes. */
  close?(): void | Promise<void>
}

export interface EmailConfig {
  readonly adapter?: EmailAdapter
  readonly from?: EmailAddress | string
  readonly branding?: EmailBranding
}

export interface EmailService {
  readonly adapterName: string
  /** False means the adapter is a non-delivering development sink. */
  readonly deliveryAvailable: boolean
  readonly branding?: EmailBranding
  /**
   * Renders React Email input and calls the configured provider before resolving. This is synchronous delivery
   * from the caller's perspective, not a queue operation. Features needing deferred delivery must enqueue explicitly.
   */
  send(message: EmailInput): Promise<EmailAdapterResult>
}

export function validateEmailAdapter(config: EmailConfig | EmailAdapter | undefined) {
  if (config != null && typeof config !== 'object') throw new ConfigurationError('Invalid email provider configuration.')
  const resolved = config && 'send' in config ? { adapter: config } : config
  const adapter = resolved?.adapter
  if (adapter !== undefined && (!adapter || typeof adapter.name !== 'string' || !adapter.name.trim() || typeof adapter.send !== 'function' || typeof adapter.delivers !== 'boolean')) {
    throw new ConfigurationError('Email adapters must provide a name, delivers flag, and send function.')
  }
  if (resolved?.branding !== undefined) return { ...resolved, branding: validateEmailBranding(resolved.branding) }
  return resolved
}

export function createEmailService(config?: EmailConfig | EmailAdapter, logger?: Logger): EmailService {
  const resolved = validateEmailAdapter(config)
  const adapter = resolved?.adapter ?? consoleEmailAdapter(logger)
  const deliver = async (message: EmailMessage): Promise<EmailAdapterResult> => {
    const prepared = validateEmailMessage(message, resolved?.from ?? adapter.defaultFrom)
    try {
      const result = await adapter.send(prepared)
      return emailOutcome(prepared, result, adapter.delivers)
    } catch {
      logger?.({ level: 'error', component: 'email', event: 'delivery.failed', code: 'EMAIL_DELIVERY_FAILED' })
      throw new OperationError('PROVIDER_FAILED', 'Email delivery failed.', { outcome: 'unknown', operation: 'email.send' })
    }
  }
  const send = async (input: EmailInput): Promise<EmailAdapterResult> => {
    const { react, ...message } = input
    let rendered: EmailMessage = message
    if (react !== undefined) {
      try {
        rendered = { ...message, ...(await renderReactEmail(react)) }
      } catch {
        logger?.({ level: 'error', component: 'email', event: 'render.failed', code: 'EMAIL_RENDER_FAILED' })
        throw new OperationError('PROVIDER_FAILED', 'Email rendering failed.', { outcome: 'not_started', operation: 'email.render' })
      }
    }
    return deliver(rendered)
  }
  return {
    adapterName: adapter.name,
    deliveryAvailable: adapter.delivers,
    ...(resolved?.branding === undefined ? {} : { branding: resolved.branding }),
    send,
  }
}

/** Logs only recipient and subject. This adapter explicitly does not send email. */
export function consoleEmailAdapter(logger?: Logger): EmailAdapter {
  return {
    name: 'console',
    delivers: false,
    defaultFrom: 'dev@localhost.test',
    async send(message) {
      logger?.({ level: 'info', component: 'email', event: 'delivery.skipped', recipients: Array.isArray(message.to) ? message.to.length : 1 })
      return { accepted: false }
    },
  }
}

function validateEmailMessage(message: EmailMessage, defaultFrom?: EmailAddress | string): EmailMessage {
  if (!message || typeof message !== 'object') throw new TypeError('An email message is required.')
  if (message.deliveryKey !== undefined && (typeof message.deliveryKey !== 'string' || !/^[a-zA-Z0-9._:-]{1,256}$/.test(message.deliveryKey)))
    throw new TypeError('Invalid email delivery key.')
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
    !item || typeof item.filename !== 'string' || !item.filename.trim() || item.filename.length > 255 || /[\r\n]/.test(item.filename) ||
    (item.contentType !== undefined && (typeof item.contentType !== 'string' || /[\r\n]/.test(item.contentType))) ||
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
  return value.length <= 320 && !/[\r\n]/.test(value) && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value)
}

/** Render server-side previews without configuring a transport. */
export async function renderReactEmail(react: ReactElement) {
  return (await import('./email-render.js')).renderReactEmail(react)
}
