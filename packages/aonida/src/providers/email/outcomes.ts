import type { EmailAdapterResult, EmailMessage } from './index.js'

export type EmailDisposition = 'accepted' | 'retryable' | 'terminal' | 'unknown' | 'skipped'
export interface EmailRecipientOutcome {
  readonly address: string
  readonly disposition: EmailDisposition
}

const dispositions = new Set<EmailDisposition>(['accepted', 'retryable', 'terminal', 'unknown', 'skipped'])

/** Preserve aggregate-only responses. Only explicit recipient evidence supports selective retry. */
export function emailOutcome(message: EmailMessage, result: EmailAdapterResult, delivers: boolean): EmailAdapterResult {
  if (!delivers) return { accepted: false, disposition: 'skipped' }
  if (!result || typeof result.accepted !== 'boolean') throw new TypeError('Invalid email result.')
  const destinations = new Map<string, string>()
  for (const field of [message.to, message.cc, message.bcc]) {
    if (!field) continue
    for (const item of Array.isArray(field) ? field : [field]) {
      const address: string = typeof item === 'string' ? item : item.address
      destinations.set(address.toLowerCase(), address)
    }
  }
  const known = new Map<string, EmailDisposition>()
  function add(address: string, disposition: EmailDisposition) {
    const key = address.toLowerCase()
    if (!destinations.has(key) || !dispositions.has(disposition) || (known.has(key) && known.get(key) !== disposition))
      throw new TypeError('Inconsistent email receipt.')
    known.set(key, disposition)
  }
  for (const entry of result.outcomes ?? []) add(entry.address, entry.disposition)
  for (const address of result.acceptedRecipients ?? []) add(address, 'accepted')
  for (const address of result.rejectedRecipients ?? []) {
    const status = known.get(address.toLowerCase())
    if (status === 'accepted') throw new TypeError('Conflicting email receipt.')
    add(address, status ?? 'unknown')
  }
  const disposition = result.disposition ?? (result.accepted ? 'accepted' : 'unknown')
  if (!dispositions.has(disposition) || (disposition === 'accepted') !== result.accepted ||
      (!result.accepted && [...known.values()].includes('accepted'))) throw new TypeError('Inconsistent email result.')
  const outcomes = [...known].map(([key, disposition]) => ({ address: destinations.get(key)!, disposition }))
  const acceptedRecipients = outcomes.filter(item => item.disposition === 'accepted').map(item => item.address)
  const rejectedRecipients = outcomes.filter(item => item.disposition === 'terminal' || item.disposition === 'retryable').map(item => item.address)
  return {
    accepted: result.accepted, disposition,
    ...(outcomes.length && { outcomes, acceptedRecipients, rejectedRecipients }),
    ...(typeof result.messageId === 'string' && /^[a-zA-Z0-9._:@<>+-]{1,200}$/.test(result.messageId) && { messageId: result.messageId }),
  }
}
