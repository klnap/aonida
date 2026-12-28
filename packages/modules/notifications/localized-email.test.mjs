import { expect, test, vi } from 'vite-plus/test'
import { JSDOM } from 'jsdom'
import { defineCatalog } from 'aonida/i18n'
import { createEmailService } from 'aonida/email'
import { localizedEmail, renderNotificationEmail, NotificationRegistry, createNotificationEmailJob } from './index.js'

const name = 'orders.shipped'
const english = {
  subject: 'Order {{number}} shipped', preview: 'On the way',
  body: '{{customer}}, order {{number}} shipped on {{date}}.', action: 'View order', expiry: 'Expires {{date}}',
}
const catalog = defineCatalog({
  owner: 'module:orders', channel: 'email', english,
  translations: { pl: { subject: 'Wysłano zamówienie {{number}}', preview: 'W drodze',
    body: '{{customer}}, zamówienie {{number}} wysłano {{date}}.', expiry: 'Wygasa {{date}}' } },
})
const data = { number: 'A17', customer: 'Łucja <b>Żółć</b>', url: 'https://shop.example.test/order/A17?view=all&lang=pl' }
const template = localizedEmail(catalog, ({ t, locale, data }) => {
  const format = new Intl.DateTimeFormat(locale, { timeZone: 'Europe/Warsaw', dateStyle: 'long' })
  const date = format.format(new Date('2026-03-01T23:30:00Z'))
  return {
    subject: t('subject', { number: data.number }), preview: t('preview'),
    body: t('body', { customer: data.customer, number: data.number, date }),
    action: { label: t('action'), url: data.url },
    expiry: t('expiry', { date: format.format(new Date('2026-03-04T10:00:00Z')) }),
  }
})
const render = (locale, input = data) => renderNotificationEmail(name, template, { locale, data: input, resource: null })

test('recipient-local messages use parent and per-key English fallback in both parts', async () => {
  const [pl, en, other, again] = await Promise.all(['pl-PL', 'en-US', 'zz', 'pl-PL'].map(locale => render(locale)))
  expect(pl).toEqual(again)
  expect(pl.subject).toBe('Wysłano zamówienie A17')
  expect(pl.preview).toBe('W drodze')
  expect(en.subject).toBe('Order A17 shipped')
  expect(other.subject).toBe(en.subject)
  for (const [message, date, expiry] of [[pl, '2 marca 2026', 'Wygasa 4 marca 2026'], [en, 'March 2, 2026', 'Expires March 4, 2026']]) {
    const doc = new JSDOM(message.html).window.document
    expect(doc.querySelector('b')).toBeNull()
    expect(doc.querySelector('a').href).toBe(data.url)
    expect(doc.body.textContent).toContain(message.preview)
    for (const part of [doc.body.textContent, message.text]) {
      for (const field of [data.customer, 'A17', date, 'View order', expiry]) expect(part).toContain(field)
      expect(part.indexOf('View order')).toBeLessThan(part.indexOf(expiry))
    }
    expect(message.text).toContain(data.url)
  }
  expect((await render('en', { ...data, customer: 'ě'.repeat(1000) })).html).toContain('ě'.repeat(1000))
})

test('notification rendering applies app branding while preserving the trusted action URL', async () => {
  const branded = await renderNotificationEmail(name, template, {
    locale: 'en', data, resource: null,
    branding: { name: 'Łąka Studio', theme: { accentColor: '#143d59', button: { backgroundColor: '#143d59' } } },
  })
  expect(branded.html).toContain('Łąka Studio')
  expect(branded.html).toContain(data.url.replaceAll('&', '&amp;'))
  expect(branded.text).toContain('Łąka Studio')
  expect(branded.text).toContain(data.url)
})

function delivery(email, send, variables = data) {
  const registry = new NotificationRegistry([{ name, owner: 'orders', channels: ['email'], category: 'orders',
    messageKey: 'orders.shipped', validate: () => true, email }])
  const job = createNotificationEmailJob(registry, async () => ({ emailEnabled: true, email: 'recipient@example.test', locale: 'pl-PL' }))
  return job.run({ input: { owner: 'orders', recipientId: 'private-recipient', type: name, data: variables, resource: null }, app: { email: { send } } })
}

test('invalid headers, variables and destinations never reach the provider', async () => {
  const send = vi.fn()
  const react = vi.fn()
  for (const [email, variables, field] of [
    [template, { ...data, number: undefined }, 'number'],
    [template, { ...data, number: 'A17\r\nBcc: attacker' }, 'subject'],
    [template, { ...data, url: 'javascript:alert(1)' }, 'action URL'],
    [template, { ...data, url: 'https://secret@shop.example.test/' }, 'action URL'],
    [localizedEmail(catalog, () => ({ subject: 'A', preview: '<img>', body: 'B' })), data, 'preview'],
    [{ subject: () => 'header\n', render: react }, data, 'subject'],
  ]) {
    if (typeof field !== 'string') throw new TypeError('Expected a diagnostic field')
    await expect(delivery(email, send, variables)).rejects.toThrow(new RegExp('^orders\\.shipped: Invalid ' + (field === 'number' ? 'variable ' : '') + field + '$'))
  }
  expect(send).not.toHaveBeenCalled()
  expect(react).not.toHaveBeenCalled()
  expect(() => delivery({ ...template, owner: 'module:other' }, send)).toThrow('Invalid or duplicate')
  expect(() => defineCatalog({ owner: 'module:orders', channel: 'email', english, translations: { pl: { subject: 'Bez numeru' } } })).toThrow('interpolation')
})

test('the worker sends the same parts as preview and keeps English-only brands separate', async () => {
  const send = vi.fn(async () => ({ accepted: true }))
  const other = localizedEmail(defineCatalog({ owner: 'module:orders', channel: 'email', english: { subject: 'Other brand' } }),
    ({ t }) => ({ subject: t('subject'), preview: 'News', body: 'Other' }))
  const [preview, receipt, second] = await Promise.all([render('pl-PL'), delivery(template, send),
    renderNotificationEmail(name, other, { locale: 'pl', data, resource: null })])
  expect(receipt.accepted).toBe(true)
  expect(send).toHaveBeenCalledExactlyOnceWith({ to: 'recipient@example.test', subject: preview.subject, html: preview.html, text: preview.text })
  expect(second.subject).toBe('Other brand')
  expect(second.html).not.toContain('A17')
})

test.skipIf(!process.env.MAILPIT_API_URL || !process.env.MAILPIT_SMTP_HOST)('Mailpit receives both rendered alternatives', async () => {
  const { smtpAdapter } = await import('../../providers/email/smtp/src/index.js')
  const service = createEmailService(smtpAdapter({ host: process.env.MAILPIT_SMTP_HOST, port: Number(process.env.MAILPIT_SMTP_PORT ?? 1025),
    requireTLS: false, from: 'orders@example.test' }))
  const number = crypto.randomUUID()
  await delivery(template, service.send, { ...data, number })
  const api = process.env.MAILPIT_API_URL
  const listing = await (await fetch(new URL('/api/v1/messages', api))).json()
  const message = listing.messages.find(item => item.Subject === 'Wysłano zamówienie ' + number)
  const detail = await (await fetch(new URL('/api/v1/message/' + message.ID, api))).json()
  for (const part of [detail.HTML, detail.Text]) {
    expect(part).toContain(number)
    expect(part).toContain('View order')
  }
})
