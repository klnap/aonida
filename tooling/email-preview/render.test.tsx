import { readFile } from 'node:fs/promises'
import { expect, test, vi } from 'vite-plus/test'
import { createEmailService } from '../../packages/aonida/src/providers/email/index.js'
import { renderReactEmail } from '../../packages/aonida/src/providers/email/email-render.js'
import { createAuthenticationEmailService } from '../../packages/modules/auth/email.js'
import { renderAuthenticationEmail } from '../../packages/modules/auth/email-templates.js'
import { buildCaptures, page, renderVariant } from './render.js'

// Fail even if the renderer catches an attempted effect as a fixture error.
const forbidden = vi.hoisted(() => vi.fn(() => { throw new Error('Offline preview attempted an external effect.') }))
vi.mock('../../packages/modules/auth/authentication.js', () => ({ createAuthentication: forbidden }))
vi.mock('../../packages/modules/notifications/email-delivery.js', () => ({ createNotificationEmailJob: forbidden }))
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  writeFile: forbidden, appendFile: forbidden, mkdir: forbidden, open: forbidden,
}))

test('all controls select a fixed-clock offline capture, including one isolated invalid fixture', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network access is forbidden in this test.'))
  const captures = await buildCaptures().finally(() => {
    try {
      expect(fetch).not.toHaveBeenCalled()
      expect(forbidden).not.toHaveBeenCalled()
    } finally { fetch.mockRestore() }
  })

  expect(captures).toHaveLength(96)
  expect(captures.filter(item => item.error)).toHaveLength(8)
  expect(captures.filter(item => !item.error)).toHaveLength(88)
  const otp = captures.find(item => item.id === 'email-otp:standard:cobalt:custom:pl')!
  expect(otp.text).toContain('001027')
  expect(otp.subject).toBe('Kod logowania')
  expect(otp.preheader).toBe('Jednorazowy kod logowania')
  expect(otp.html).toContain('Northstar Editorial')
  const mention = captures.find(item => item.id === 'comment.mentioned:standard:graphite:default:pl')!
  const shipment = captures.find(item => item.id === 'orders.shipped:long-copy:cobalt:default:en')!
  expect(mention.subject).toBe('You were mentioned in a discussion')
  expect(mention.text).toContain('A teammate mentioned you')
  expect(shipment.text).toContain('NORTHSTAR-2026-REGIONAL-COOPERATIVE-001')
  const malformed = captures.find(item => item.id === 'email-otp:invalid-otp:graphite:default:en')!
  expect(malformed.error).toContain('numeric one-time code')
  expect(captures.find(item => item.id === 'comment.mentioned:standard:graphite:default:en')?.error).toBeUndefined()

  const before = captures.find(item => item.id === 'invitation:long-copy:graphite:default:en')!
  const after = captures.find(item => item.id === 'invitation:long-copy:graphite:default:en')!
  expect(after.html).toBe(before.html)
  expect(page(captures)).toContain('sandbox="allow-same-origin"')
  expect(page(captures)).toContain("event.preventDefault()")
  expect(page(captures)).toContain("$('plain').textContent=item?.text||''")
  expect(page(captures)).toContain('Viewport')
})

test('preview HTML and text match a delivery capture for identical Auth renderer input', async () => {
  const config = {
    brandName: 'Northstar Editorial', defaultLocale: 'pl' as const,
    translations: { pl: { invitation: {
      subject: 'Zaproszenie do {{appName}}', preview: 'Przyjmij zaproszenie', title: 'Zaproszenie do {{appName}}',
      body: 'Dołącz do {{appName}}.', action: 'Przyjmij zaproszenie', expires: 'Zaproszenie wygasa {{expiresAt}}.',
      footer: 'Jeśli się go nie spodziewasz, zignoruj tę wiadomość.',
    } } },
  }
  const input = {
    kind: 'invitation' as const,
    to: 'editor@example.test',
    data: { name: 'Alex Rivera', url: 'https://preview.invalid/accept-invitation#fixture-only', expiresAt: '2030-01-02T15:04:05.000Z' },
  }
  const preview = await renderAuthenticationEmail(config, input)
  const expected = await renderReactEmail(preview.react)
  let delivered: { subject: string; html: string; text: string } | undefined
  const service = createEmailService({
    adapter: { name: 'capture', delivers: true, async send(message) {
      delivered = { subject: message.subject ?? '', html: message.html ?? '', text: message.text ?? '' }
      return { accepted: true }
    } },
    from: 'sender@example.test',
  })
  const auth = createAuthenticationEmailService(service, config)
  await auth.sendTemplate(input)
  expect(delivered).toEqual({ subject: preview.subject, ...expected })
})

test('viewport changes preserve the captured render and preview code contains no dispatch path', async () => {
  const desktop = await renderVariant({ template: 'email-otp', fixture: 'standard', brand: 'graphite', button: 'custom', locale: 'en' })
  const phone = await renderVariant({ template: 'email-otp', fixture: 'standard', brand: 'graphite', button: 'custom', locale: 'en' })
  expect(phone).toEqual(desktop)
  expect(phone.text).toContain('001027')
  const source = await readFile(new URL('./render.tsx', import.meta.url), 'utf8')
  expect(source).not.toMatch(/\.sendTemplate\s*\(|\.enqueue\s*\(|createApp\s*\(|issue\w*Token\s*\(/)
})
