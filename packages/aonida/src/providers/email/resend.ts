import { ConfigurationError } from '../../errors.js'
import type { EmailAdapter, EmailAdapterResult, EmailAddress, EmailMessage } from './index.js'

const API_URL = 'https://api.resend.com/emails'
const MAX_RESPONSE_BYTES = 16_384
type Disposition = NonNullable<EmailAdapterResult['disposition']>
type ResendFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface ResendAdapterOptions {
  readonly apiKey: string
  readonly from?: EmailAddress | string
  readonly fetch?: ResendFetch
  readonly timeoutMs?: number
}

/** Delivers through Resend's HTTP API without adding a vendor SDK dependency. */
export function resendAdapter(options: ResendAdapterOptions): EmailAdapter {
  if (!options || typeof options.apiKey !== 'string' || !options.apiKey.trim() || options.apiKey.trim() !== options.apiKey ||
      options.apiKey.length > 1024 || /[\r\n]/.test(options.apiKey))
    throw new ConfigurationError('Resend requires a valid server-side API key.')
  const timeoutMs = options.timeoutMs ?? 10_000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000)
    throw new ConfigurationError('Resend timeout must be between 1 and 120000 milliseconds.')
  const fetcher = options.fetch ?? globalThis.fetch
  if (typeof fetcher !== 'function') throw new ConfigurationError('Resend requires the native fetch API.')

  return {
    name: 'resend',
    delivers: true,
    ...(options.from === undefined ? {} : { defaultFrom: options.from }),
    async send(message: EmailMessage): Promise<EmailAdapterResult> {
      const payload = requestBody(message)
      const deliveryKey = message.deliveryKey
      if (deliveryKey !== undefined && (typeof deliveryKey !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(deliveryKey)))
        throw new TypeError('Email delivery key must be 1 to 256 printable ASCII characters.')

      const headers = new Headers({
        authorization: 'Bearer ' + options.apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      })
      if (deliveryKey) headers.set('idempotency-key', deliveryKey)

      let response: Response
      try {
        response = await fetcher(API_URL, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch {
        return result('unknown')
      }

      if (response.status >= 200 && response.status < 300) {
        const body = await responseJson(response)
        const messageId = safeProviderId(body?.id)
        return result('accepted', messageId)
      }

      const body = await responseJson(response)
      const code = errorCode(body)
      return result(classify(response.status, code, deliveryKey !== undefined))
    },
  }
}

function classify(status: number, code: string | undefined, idempotent: boolean): Disposition {
  if (status === 429 || idempotent && status === 409 && code === 'concurrent_idempotent_requests') return 'retryable'
  if (status >= 400 && status < 500 && status !== 408) return 'terminal'
  return 'unknown'
}

function result(disposition: Disposition, messageId?: string): EmailAdapterResult {
  const accepted = disposition === 'accepted'
  return {
    accepted,
    disposition,
    ...(messageId ? { messageId } : {}),
  }
}

function addresses(value: EmailMessage['to'] | EmailMessage['cc']): readonly string[] {
  if (value === undefined) return []
  return (Array.isArray(value) ? value : [value]).map(item => typeof item === 'string' ? item : item.address)
}
function formattedAddresses(value: EmailMessage['to'] | undefined): readonly string[] {
  if (value === undefined) return []
  return (Array.isArray(value) ? value : [value]).map(item => typeof item === 'string' ? item : address(item))
}

function requestBody(message: EmailMessage): Record<string, unknown> {
  if (!message || typeof message !== 'object') throw new TypeError('An email message is required.')
  const from = message.from
  if (from === undefined) throw new TypeError('Resend requires a sender address.')
  const to = addresses(message.to)
  if (!to.length || to.length > 50 || to.some(address => !validAddress(address)))
    throw new TypeError('Resend requires between 1 and 50 valid recipient addresses.')
  const cc = addresses(message.cc)
  const bcc = addresses(message.bcc)
  const replyTo = addresses(message.replyTo)
  if (to.length + cc.length + bcc.length > 50 ||
      cc.some(address => !validAddress(address)) ||
      bcc.some(address => !validAddress(address)) ||
      replyTo.length > 50 || replyTo.some(address => !validAddress(address)))
    throw new TypeError('Resend recipient addresses are invalid.')
  if (typeof message.subject !== 'string' || !message.subject.trim() || message.subject.length > 998 || /[\r\n]/.test(message.subject))
    throw new TypeError('Resend subject is invalid.')
  if (message.html === undefined && message.text === undefined ||
      message.html !== undefined && (typeof message.html !== 'string' || message.html.length > 10_000_000) ||
      message.text !== undefined && (typeof message.text !== 'string' || message.text.length > 10_000_000))
    throw new TypeError('Resend requires a valid HTML or text body.')
  if (message.attachments && (message.attachments.length > 20 ||
      message.attachments.reduce((total, item) => total + (item?.content?.byteLength ?? 0), 0) > 25_000_000))
    throw new TypeError('Resend accepts at most 20 attachments with a combined size of 25 MB.')
  const attachments = message.attachments?.map(attachment => {
    if (!attachment || !(attachment.content instanceof Uint8Array) || !attachment.filename ||
        /[\r\n]/.test(attachment.filename) || attachment.filename.length > 255 ||
        attachment.content.byteLength > 10_000_000 ||
        attachment.contentType !== undefined && (typeof attachment.contentType !== 'string' || /[\r\n]/.test(attachment.contentType)))
      throw new TypeError('Resend attachment is invalid.')
    return {
      filename: attachment.filename,
      content: Buffer.from(attachment.content).toString('base64'),
      ...(attachment.contentType ? { content_type: attachment.contentType } : {}),
    }
  })
  return {
    from: address(from),
    to: formattedAddresses(message.to),
    ...(message.cc === undefined ? {} : { cc: formattedAddresses(message.cc) }),
    ...(message.bcc === undefined ? {} : { bcc: formattedAddresses(message.bcc) }),
    ...(message.replyTo === undefined ? {} : { reply_to: formattedAddresses(message.replyTo) }),
    subject: message.subject,
    ...(message.html === undefined ? {} : { html: message.html }),
    ...(message.text === undefined ? {} : { text: message.text }),
    ...(attachments?.length ? { attachments } : {}),
  }
}

function address(value: EmailAddress | string): string {
  if (typeof value === 'string') {
    if (!validAddress(value)) throw new TypeError('Resend sender address is invalid.')
    return value
  }
  if (!value || !validAddress(value.address) ||
      value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 255 || /[\r\n]/.test(value.name)))
    throw new TypeError('Resend sender address is invalid.')
  if (!value.name?.trim()) return value.address
  const name = value.name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  return '"' + name + '" <' + value.address + '>'
}

function validAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 320 && !/[\r\n]/.test(value) &&
    /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value)
}

async function responseJson(response: Response): Promise<Record<string, unknown> | undefined> {
  if (!response.body) return
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined)
        return
      }
      chunks.push(value)
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))))
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return
  } finally { reader.releaseLock() }
}

function errorCode(body: Record<string, unknown> | undefined): string | undefined {
  if (!body) return
  const nested = isRecord(body.error) ? body.error : body
  return typeof nested.name === 'string' ? nested.name : typeof nested.code === 'string' ? nested.code : undefined
}
function safeProviderId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value) ? value : undefined
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
