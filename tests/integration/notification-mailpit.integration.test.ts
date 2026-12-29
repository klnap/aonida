import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { createAppServices, type App } from 'aonida/internal'
import { migrate, postgres } from 'aonida/database/postgres'
import { smtpAdapter } from '../../packages/providers/email/smtp/src/index.js'
import { mailpitSettings } from '../../tooling/testing/mailpit.js'
import { aonidaRepositoryRoot, withDatabase } from '../../tooling/testing/postgres/support.js'

const folder = join(aonidaRepositoryRoot, 'packages/create-aonida/starter/migrations')

test('delivers a queued mention to controlled local Mailpit SMTP', async ({ skip }) => {
  const { host, api } = mailpitSettings(skip)
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder })
    const email = `notification-${crypto.randomUUID()}@example.test`
    const userId = email.split('@')[0]!
    await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${userId}, 'Mailpit User', ${email}, true)`
    await sql`INSERT INTO public.cms_users (user_id) VALUES (${userId})`
    let runtime!: Awaited<ReturnType<typeof createAppServices>>
    runtime = await createAppServices({
      models: [], database: postgres({ url, maxConnections: 4 }),
      providers: { email: smtpAdapter({ host, port: Number(process.env.MAILPIT_SMTP_PORT ?? 1025), requireTLS: false, from: 'aonida@example.test' }) },
    }, () => ({ email: runtime.email }) as App)
    try {
      await runtime.database!.documents.notifications!.savePreferences(userId, [{ category: 'collaboration.mentions', channel: 'email', enabled: true }])
      await runtime.notifications.send({ type: 'comment.mentioned', recipients: [`user:${userId}`], data: {}, idempotencyKey: `mailpit:${crypto.randomUUID()}` })
      expect(await runtime.jobs.processBatch({ limit: 1 })).toMatchObject({ claimed: 1, completed: 1, failed: 0 })
      const message = await waitForMailpit(api, email)
      expect(message.Subject).toBe('You were mentioned in a discussion')
      expect(message.From.Address).toBe('aonida@example.test')
      expect(message.HTML).toContain('mentioned')
    } finally { await runtime.close() }
  })
}, 30_000)

async function waitForMailpit(api: string, recipient: string): Promise<{ Subject: string; From: { Address: string }; HTML?: string }> {
  const messagesUrl = new URL('/api/v1/messages', api)
  messagesUrl.searchParams.set('limit', '100')
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await fetch(messagesUrl)
    if (response.ok) {
      const listing = await response.json() as { messages?: { ID: string; Subject: string; To: { Address: string }[] }[] }
      const entry = listing.messages?.find(item => item.Subject === 'You were mentioned in a discussion' && item.To.some(address => address.Address.toLowerCase() === recipient.toLowerCase()))
      if (entry) {
        const detail = await fetch(new URL(`/api/v1/message/${encodeURIComponent(entry.ID)}`, api))
        if (detail.ok) return await detail.json() as { Subject: string; From: { Address: string }; HTML?: string }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error('Mailpit did not retain the notification email.')
}
