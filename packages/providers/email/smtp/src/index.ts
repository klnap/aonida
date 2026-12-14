import nodemailer from 'nodemailer'
import type { Address } from 'nodemailer/lib/mailer/index.js'
import type { EmailAdapter, EmailMessage } from 'aonida/internal'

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
    async send(message: EmailMessage) {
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
      return {
        accepted: acceptedRecipients.length > 0,
        acceptedRecipients,
        rejectedRecipients,
        ...(typeof info.messageId === 'string' ? { messageId: info.messageId } : {}),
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
