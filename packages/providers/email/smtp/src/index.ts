import nodemailer from 'nodemailer'
import type { Address } from 'nodemailer/lib/mailer/index.js'
import type { EmailAdapter, EmailAdapterResult, EmailMessage } from 'aonida/internal'

type DeliveryDisposition = NonNullable<EmailAdapterResult['disposition']>
type SmtpResult = EmailAdapterResult
interface SmtpError extends Error {
  readonly code?: string
  readonly originalCode?: string
  readonly command?: string
  readonly responseCode?: number
  readonly timeoutType?: string
  readonly rejected?: readonly string[]
  readonly rejectedErrors?: readonly SmtpError[]
  readonly recipient?: string
}

const PRE_SUBMIT_COMMAND = /^(?:CONN|EHLO|HELO|STARTTLS|AUTH(?: .+)?|MAIL FROM|RCPT TO)$/
const PRE_SUBMIT_TIMEOUTS = new Set(['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'])
const PRE_HANDSHAKE_FAILURES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])

function address(value: string | { readonly address: string }): string {
  return typeof value === 'string' ? value : value.address
}

function recipients(message: EmailMessage): string[] {
  return [...(Array.isArray(message.to) ? message.to : [message.to]), ...(message.cc ? Array.isArray(message.cc) ? message.cc : [message.cc] : []),
    ...(message.bcc ? Array.isArray(message.bcc) ? message.bcc : [message.bcc] : [])].map(address)
}

function responseDisposition(responseCode: number | undefined): DeliveryDisposition {
  if (responseCode !== undefined && responseCode >= 400 && responseCode < 500) return 'retryable'
  if (responseCode !== undefined && responseCode >= 500 && responseCode < 600) return 'terminal'
  return 'unknown'
}

function preSubmitDisposition(error: SmtpError): DeliveryDisposition {
  if (!error.command || !PRE_SUBMIT_COMMAND.test(error.command)) return 'unknown'
  const response = responseDisposition(error.responseCode)
  if (response !== 'unknown') return response
  if (error.timeoutType && PRE_SUBMIT_TIMEOUTS.has(error.timeoutType)) return 'retryable'
  const originalCode = error.originalCode ?? error.code
  return error.command === 'CONN' && PRE_HANDSHAKE_FAILURES.has(originalCode ?? '') ? 'retryable' : 'unknown'
}

function aggregate(outcomes: readonly { readonly address: string; readonly disposition: DeliveryDisposition }[]): DeliveryDisposition {
  if (outcomes.some(item => item.disposition === 'accepted')) return 'accepted'
  if (outcomes.length > 0 && outcomes.every(item => item.disposition === 'retryable')) return 'retryable'
  if (outcomes.length > 0 && outcomes.every(item => item.disposition === 'terminal')) return 'terminal'
  return 'unknown'
}

function rejectedOutcome(recipient: string, errors: readonly SmtpError[]): DeliveryDisposition {
  const normalized = recipient.toLowerCase()
  const error = errors.find(item => item.recipient?.toLowerCase() === normalized)
  return error ? responseDisposition(error.responseCode) : 'unknown'
}

export interface SmtpAdapterOptions {
  readonly host: string
  readonly from?: string | { readonly address: string; readonly name?: string }
  readonly port?: number
  /** Implicit TLS. Defaults to true for port 465 and false otherwise (STARTTLS where supported). */
  readonly secure?: boolean
  readonly requireTLS?: boolean
  readonly auth?: { readonly user: string; readonly pass: string }
  readonly connectionTimeout?: number
  readonly greetingTimeout?: number
  readonly socketTimeout?: number
}

/** SMTP delivery is isolated in an optional package; consumers using another adapter need not install Nodemailer. */
export function smtpAdapter(options: SmtpAdapterOptions): EmailAdapter {
  if (!options || typeof options.host !== 'string' || !options.host.trim() || /[\r\n]/.test(options.host)) throw new TypeError('SMTP host is required.')
  const port = options.port ?? 587
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('SMTP port must be between 1 and 65535.')
  if (options.auth && (!options.auth.user || !options.auth.pass)) throw new TypeError('SMTP auth requires both user and pass.')
  const secure = options.secure ?? port === 465
  const transport = nodemailer.createTransport({
    host: options.host,
    port,
    secure,
    requireTLS: options.requireTLS ?? !secure,
    ...(options.auth ? { auth: { user: options.auth.user, pass: options.auth.pass } } : {}),
    connectionTimeout: options.connectionTimeout ?? 10_000,
    greetingTimeout: options.greetingTimeout ?? 10_000,
    socketTimeout: options.socketTimeout ?? 30_000,
  })

  return {
    name: 'smtp',
    delivers: true,
    ...(options.from ? { defaultFrom: options.from } : {}),
    close() { transport.close() },
    async send(message: EmailMessage): Promise<SmtpResult> {
      const allRecipients = recipients(message)
      try {
        const info = await transport.sendMail({
          ...(message.from ? { from: addressValue(message.from) as string | Address } : {}),
          to: addressValue(message.to),
          ...(message.cc ? { cc: addressValue(message.cc) } : {}),
          ...(message.bcc ? { bcc: addressValue(message.bcc) } : {}),
          ...(message.replyTo ? { replyTo: addressValue(message.replyTo) } : {}),
          subject: message.subject,
          ...(message.html === undefined ? {} : { html: message.html }),
          ...(message.text === undefined ? {} : { text: message.text }),
          ...(message.attachments ? { attachments: message.attachments.map(item => ({
            filename: item.filename,
            content: Buffer.from(item.content),
            ...(item.contentType ? { contentType: item.contentType } : {}),
          })) } : {}),
        })
        const acceptedRecipients = info.accepted.map(String)
        const rejectedRecipients = info.rejected.map(String)
        const accepted = new Set(acceptedRecipients.map(value => value.toLowerCase()))
        const rejected = new Set(rejectedRecipients.map(value => value.toLowerCase()))
        const errors = (info as typeof info & { readonly rejectedErrors?: readonly SmtpError[] }).rejectedErrors ?? []
        const outcomes = allRecipients.map(recipient => ({ address: recipient,
          disposition: accepted.has(recipient.toLowerCase()) ? 'accepted' as const
            : rejected.has(recipient.toLowerCase()) ? rejectedOutcome(recipient, errors) : 'unknown' as const }))
        const disposition = aggregate(outcomes)
        return {
          accepted: acceptedRecipients.length > 0,
          acceptedRecipients,
          rejectedRecipients,
          disposition,
          outcomes,
          ...(typeof info.messageId === 'string' ? { messageId: info.messageId } : {}),
        }
      } catch (cause) {
        const error = cause as SmtpError
        const acceptedRecipients: string[] = []
        const rejectedRecipients = Array.isArray(error?.rejected) ? error.rejected.map(String) : []
        const rejected = new Set(rejectedRecipients.map(value => value.toLowerCase()))
        const rejectedErrors = Array.isArray(error?.rejectedErrors) ? error.rejectedErrors : []
        const fallback = preSubmitDisposition(error ?? new Error())
        const outcomes = allRecipients.map(recipient => ({ address: recipient,
          disposition: rejected.has(recipient.toLowerCase()) ? rejectedOutcome(recipient, rejectedErrors)
            : rejectedRecipients.length === 0 ? fallback : 'unknown' as const }))
        return { accepted: false, acceptedRecipients, rejectedRecipients, disposition: aggregate(outcomes), outcomes }
      }
    },
  }
}

function addressValue(value: EmailMessage['to']): string | Address | (string | Address)[]
function addressValue(value: NonNullable<EmailMessage['from']>): string | Address
function addressValue(value: EmailMessage['to'] | NonNullable<EmailMessage['from']>): string | Address | (string | Address)[] {
  const values = value as readonly (string | { readonly name?: string; readonly address: string })[]
  if (Array.isArray(value)) return values.map(address => typeof address === 'string' ? address : ({ name: address.name, address: address.address }))
  const address = value as string | { readonly name?: string; readonly address: string }
  return typeof address === 'string' ? address : { name: address.name, address: address.address }
}
