import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Verify the installed notification renderer and email service with a local capture adapter. */
export async function installedEmail(cwd) {
  const filename = join(cwd, '.aonida-consumer-email.mjs')
  const source = `
import assert from 'node:assert/strict'
import { defineCatalog } from 'aonida/i18n'
import { createEmailService } from 'aonida/email'
import { localizedEmail, renderNotificationEmail } from 'aonida/notifications'

const english = {
  subject: 'Order {{number}} shipped', preview: 'On the way',
  body: '{{customer}}, order {{number}} shipped.', action: 'View order',
}
const catalog = defineCatalog({
  owner: 'module:orders', channel: 'email', english,
  translations: { pl: {
    subject: 'Wysłano zamówienie {{number}}', preview: 'W drodze',
    body: '{{customer}}, zamówienie {{number}} wysłano.', action: 'Zobacz zamówienie',
  } },
})
const data = {
  number: 'A17', customer: 'Łucja <b>Żółć</b>',
  url: 'https://shop.example.test/order/A17?view=all&lang=pl',
}
const template = localizedEmail(catalog, ({ t, data }) => ({
  subject: t('subject', { number: data.number }),
  preview: t('preview'),
  body: t('body', { customer: data.customer, number: data.number }),
  action: { label: t('action'), url: data.url },
}))
const rendered = await renderNotificationEmail('orders.shipped', template, {
  locale: 'pl-PL', data, resource: null,
})
const messages = []
const email = createEmailService({
  from: 'orders@example.test',
  adapter: {
    name: 'local-capture', delivers: false,
    async send(message) { messages.push(message); return { accepted: false } },
  },
})
const result = await email.send({ to: 'recipient@example.test', ...rendered })
assert.equal(result.accepted, false)
assert.equal(result.disposition, 'skipped')
assert.equal(messages.length, 1)
const [message] = messages
assert.equal(message.subject, 'Wysłano zamówienie A17')
assert.ok(message.html.includes('Wysłano zamówienie A17'))
assert.ok(message.html.includes('Łucja &lt;b&gt;Żółć&lt;/b&gt;'))
assert.ok(!message.html.toLowerCase().includes('<b>'))
assert.ok(message.html.includes('href="https://shop.example.test/order/A17?view=all&amp;lang=pl"'))
assert.ok(message.text.includes('Łucja <b>Żółć</b>'))
assert.ok(message.text.includes('Zobacz zamówienie'))
assert.ok(message.text.includes('https://shop.example.test/order/A17?view=all&lang=pl'))
assert.ok(message.text.indexOf('Zobacz zamówienie') < message.text.indexOf(data.url))
export default { subject: message.subject, localized: true, html: true, text: true, deliveries: messages.length }
`
  await writeFile(filename, source, { flag: 'wx', mode: 0o600 })
  try {
    const result = await import(pathToFileURL(filename).href + '?run=' + Date.now())
    return result.default
  } finally {
    await unlink(filename).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}
