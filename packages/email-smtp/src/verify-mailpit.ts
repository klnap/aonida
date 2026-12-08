import { createEmailService } from '@aonida/backend'
import type { TransactionalEmailInput } from '@aonida/backend'
import { smtpAdapter } from './index.js'

const host = process.env.MAILPIT_SMTP_HOST
const port = Number(process.env.MAILPIT_SMTP_PORT ?? 1025)
const api = new URL(process.env.MAILPIT_API_URL ?? 'http://127.0.0.1:8025')
if (!host) throw new Error('Set MAILPIT_SMTP_HOST to run this verification against Mailpit.')
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('MAILPIT_SMTP_PORT is invalid.')

const to = `aonida-${crypto.randomUUID()}@example.test`
const email = createEmailService(smtpAdapter({ host, port, requireTLS: false, from: { name: 'Aonida verification', address: 'aonida@example.test' } }), undefined)
const cases: readonly (TransactionalEmailInput & { readonly subject: string })[] = [
  { kind: 'invitation', to, data: { url: 'http://localhost/invite?token=fixture', expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, subject: 'You are invited to aonida.' },
  { kind: 'email-otp', to, data: { otp: '123456', expiresInMinutes: 5 }, subject: 'Your sign-in code' },
  { kind: 'password-recovery', to, data: { url: 'http://localhost/reset?token=fixture', expiresAt: new Date(Date.now() + 3_600_000).toISOString() }, subject: 'Reset your password' },
  { kind: 'set-password', to, data: { url: 'http://localhost/set-password?token=fixture', expiresAt: new Date(Date.now() + 3_600_000).toISOString() }, subject: 'Set your password' },
]

for (const item of cases) {
  const result = await email.sendTemplate(item)
  if (!result.accepted) throw new Error(`Mailpit did not accept the ${item.kind} message.`)
}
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
const matched = messages.messages.filter(message => message.To.some(recipient => recipient.Address === to))
for (const item of cases) {
  const message = matched.find(candidate => candidate.Subject === item.subject)
  if (!message) throw new Error(`Mailpit did not retain the ${item.kind} message.`)
  const detail = await fetch(new URL(`/api/v1/message/${encodeURIComponent(message.ID)}`, api))
  if (!detail.ok) throw new Error(`Mailpit could not return the ${item.kind} message.`)
  const rendered = await detail.json() as { HTML?: string; Text?: string }
  if (!rendered.HTML?.includes('<html') || !rendered.Text?.trim()) throw new Error(`Mailpit did not retain HTML and plain text for ${item.kind}.`)
  if (item.kind === 'email-otp' && (!rendered.HTML.includes('123456') || !rendered.Text.includes('123456'))) throw new Error('Mailpit did not retain the rendered OTP content.')
  if (item.kind === 'invitation' && (!rendered.HTML.includes('Accept invitation') || !rendered.Text.includes('Accept invitation'))) throw new Error('Mailpit did not retain the rendered invitation content.')
  if (item.kind === 'password-recovery' && (!rendered.HTML.includes('Reset password') || !rendered.Text.includes('Reset password'))) throw new Error('Mailpit did not retain the rendered recovery content.')
  if (item.kind === 'set-password' && (!rendered.HTML.includes('Set password') || !rendered.Text.includes('Set password'))) throw new Error('Mailpit did not retain the rendered set-password content.')
}
const genericMessage = matched.find(message => message.Subject === 'Aonida email service verification')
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
console.log(`Mailpit accepted and retained ${matched.length} messages, including HTML/text, recipient variants, and attachment.`)
