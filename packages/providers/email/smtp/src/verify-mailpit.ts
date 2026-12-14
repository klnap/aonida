import { createEmailService } from 'aonida/internal'
import { smtpAdapter } from './index.js'

const host = process.env.MAILPIT_SMTP_HOST
const port = Number(process.env.MAILPIT_SMTP_PORT ?? 1025)
const api = new URL(process.env.MAILPIT_API_URL ?? 'http://127.0.0.1:8025')
if (!host) throw new Error('Set MAILPIT_SMTP_HOST to run this verification against Mailpit.')
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('MAILPIT_SMTP_PORT is invalid.')

const to = `aonida-${crypto.randomUUID()}@example.test`
const email = createEmailService(smtpAdapter({ host, port, requireTLS: false, from: { name: 'Aonida verification', address: 'aonida@example.test' } }), undefined)
const generic = await email.send({
  to, cc: 'copy@example.test', bcc: 'blind-copy@example.test', replyTo: 'reply@example.test',
  subject: 'Aonida email service verification', html: '<main>HTML alternative</main>', text: 'Plain-text alternative',
  attachments: [{ filename: 'fixture.txt', content: new TextEncoder().encode('attachment fixture'), contentType: 'text/plain' }],
})
if (!generic.accepted) throw new Error('Mailpit did not accept the generic message.')

const listUrl = new URL('/api/v1/messages', api)
listUrl.searchParams.set('limit', '100')
const listing = await fetch(listUrl)
if (!listing.ok) throw new Error('Mailpit API could not list received messages.')
const messages = await listing.json() as { messages: { ID: string; Subject: string; To: { Address: string }[] }[] }
const genericMessage = messages.messages.find(message => message.Subject === 'Aonida email service verification' && message.To.some(recipient => recipient.Address === to))
if (!genericMessage) throw new Error('Mailpit did not retain the generic email message.')
const detail = await fetch(new URL(`/api/v1/message/${encodeURIComponent(genericMessage.ID)}`, api))
if (!detail.ok) throw new Error('Mailpit could not return the generic message.')
const body = await detail.json() as { HTML?: string; Text?: string; Cc?: { Address: string }[]; Bcc?: { Address: string }[]; ReplyTo?: { Address: string }[]; Attachments?: { FileName: string }[] }
if (!body.HTML?.includes('HTML alternative') || !body.Text?.includes('Plain-text alternative') ||
  !body.Cc?.some(address => address.Address === 'copy@example.test') ||
  !body.Bcc?.some(address => address.Address === 'blind-copy@example.test') ||
  !body.ReplyTo?.some(address => address.Address === 'reply@example.test') ||
  !body.Attachments?.some(attachment => attachment.FileName === 'fixture.txt')) {
  throw new Error('Mailpit message content does not match the generic email acceptance case.')
}
console.log('Mailpit accepted and retained the generic message, including HTML/text, recipient variants, and attachment.')
