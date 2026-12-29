import { mailpitSettings } from '../../../tooling/testing/mailpit.js'
import { describe, expect, test } from 'vite-plus/test'
import { Pool } from 'pg'
import { createEmailService } from 'aonida/email'
import { createAuthenticationEmailService } from './email.js'
import { createAuthentication } from './authentication.js'
import { migrate } from 'aonida/database/postgres'
import { migrationFolder, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { smtpAdapter } from '../../providers/email/smtp/src/index.js'

const smtpPort = Number(process.env.MAILPIT_SMTP_PORT ?? 1025)
const origin = 'http://127.0.0.1:4178'

describe('Authentication delivery against Mailpit', () => {
  test('signs in with delivered OTP and completes delivered password recovery', async ({ skip }) => {
    const { host: smtpHost, api: mailpitApi } = mailpitSettings(skip)
    const migrations = await migrationFolder(undefined, true)
    try {
      await withDatabase(async url => {
        await migrate({ url, folder: migrations.folder })
        const auth = createAuthentication({
          databaseUrl: url, baseURL: origin, dashboardPath: '/control', trustedOrigins: [origin], production: false, logger: () => {},
          email: createAuthenticationEmailService(createEmailService(smtpAdapter({ host: smtpHost, port: smtpPort, requireTLS: false, from: 'aonida@example.test' }))),
          emailOtp: true,
        })
        const email = `mailpit-${crypto.randomUUID()}@example.test`
        const originalPassword = 'Original Mailpit Password 2026!'
        const updatedPassword = 'Updated Mailpit Password 2026!'
        const headers = { origin, 'content-type': 'application/json' }
        try {
          await auth.provisionSuperAdmin({ name: 'Mailpit Acceptance', email, password: originalPassword })
          const invitationToken = crypto.randomUUID()
          await auth.sendInvitationEmail({ to: email, token: invitationToken, expiresAt: new Date(Date.now() + 60_000).toISOString() })
          const invitation = await waitForMessage(mailpitApi, email, 'You are invited to aonida.')
          expect(invitation.HTML?.includes(origin + '/control/#invitation=' + invitationToken)).toBe(true)
          const sent = await auth.handle(new Request(`${origin}/api/auth/email-otp/send-verification-otp`, {
            method: 'POST', headers, body: JSON.stringify({ email, type: 'sign-in' }),
          }), '127.0.0.1')
          expect(sent.status).toBe(200)
          const otpMessage = await waitForMessage(mailpitApi, email, 'Your sign-in code')
          const otp = /\b\d{8}\b/.exec(otpMessage.Text ?? '')?.[0]
          expect(otp).toBeTruthy()
          expect(otpMessage.HTML).toContain(otp!)

          const signedIn = await auth.handle(new Request(`${origin}/api/auth/sign-in/email-otp`, {
            method: 'POST', headers: { ...headers, cookie: sent.headers.getSetCookie()[0]!.split(';')[0]! }, body: JSON.stringify({ email, otp }),
          }), '127.0.0.1')
          expect(signedIn.status).toBe(200)
          const resetRequested = await auth.handle(new Request(`${origin}/api/auth/request-password-reset`, {
            method: 'POST', headers, body: JSON.stringify({ email }),
          }), '127.0.0.1')
          expect(resetRequested.status).toBe(200)
          const recoveryMessage = await waitForMessage(mailpitApi, email, 'Set your password')
          const href = /href="([^\"]*\/control\/reset-password[^\"]*)"/.exec(recoveryMessage.HTML ?? '')?.[1]?.replaceAll('&amp;', '&')
          expect(href).toBeTruthy()
          const token = new URLSearchParams(new URL(href!).hash.slice(1)).get('token')
          expect(token).toBeTruthy()

          const reset = await auth.handle(new Request(`${origin}/api/auth/reset-password`, {
            method: 'POST', headers, body: JSON.stringify({ token, newPassword: updatedPassword }),
          }), '127.0.0.1')
          expect(reset.status).toBe(200)
          const replay = await auth.handle(new Request(`${origin}/api/auth/reset-password`, {
            method: 'POST', headers, body: JSON.stringify({ token, newPassword: updatedPassword }),
          }), '127.0.0.1')
          expect(replay.status).toBe(400)
          const sessions = await withSessionCount(url, email)
          expect(sessions).toBe(0)

          const oldPassword = await auth.handle(new Request(`${origin}/api/auth/sign-in/email`, {
            method: 'POST', headers, body: JSON.stringify({ email, password: originalPassword }),
          }), '127.0.0.1')
          expect(oldPassword.status).not.toBe(200)
          const newPassword = await auth.handle(new Request(`${origin}/api/auth/sign-in/email`, {
            method: 'POST', headers, body: JSON.stringify({ email, password: updatedPassword }),
          }), '127.0.0.1')
          expect(newPassword.status).toBe(200)
        } finally { await auth.close() }
      })
    } finally { await migrations.dispose() }
  }, 60_000)
})

async function waitForMessage(mailpitApi: string, to: string, subject: string): Promise<{ HTML?: string; Text?: string }> {
  const api = new URL(mailpitApi)
  const messagesUrl = new URL('/api/v1/messages', api)
  messagesUrl.searchParams.set('limit', '100')
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await fetch(messagesUrl)
    if (response.ok) {
      const listing = await response.json() as { messages?: { ID: string; Subject: string; To: { Address: string }[] }[] }
      const message = listing.messages?.find(item => item.Subject === subject && item.To.some(recipient => recipient.Address.toLowerCase() === to.toLowerCase()))
      if (message) {
        const detail = await fetch(new URL(`/api/v1/message/${encodeURIComponent(message.ID)}`, api))
        expect(message.To).toHaveLength(1)
        if (detail.ok) return await detail.json() as { HTML?: string; Text?: string }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`Mailpit did not retain the expected ${subject} message.`)
}

async function withSessionCount(databaseUrl: string, email: string): Promise<number> {
  const db = new Pool({ connectionString: databaseUrl, max: 1 })
  try {
    const { rows: [row] } = await db.query('SELECT count(*)::int AS count FROM public."session" s JOIN public."user" u ON u.id = s."userId" WHERE lower(u.email) = $1', [email])
    return Number(row?.count ?? 0)
  } finally { await db.end() }
}
