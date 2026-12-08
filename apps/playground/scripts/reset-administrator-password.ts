import { jsonLogger } from '@aonida/cms'
import { createAuthentication } from '@aonida/database-postgres/authentication'
import { playgroundDatabaseUrl } from '../local-postgres.js'

// Trusted-operator recovery for a lost administrator password when no recovery email is configured.
// Authority is shell access to this server, its DATABASE_URL and BETTER_AUTH_SECRET. It uses Better Auth's own password
// hashing and revokes every session of the user. Usage: printf '%s' "$NEW_PASSWORD" | bun run auth:reset-password you@example.com
const email = process.argv[2]
if (!email) throw new Error('Pass the account email as the only argument and the new password on stdin.')
if (process.stdin.isTTY) throw new Error('Pipe the new password on stdin so it never appears in shell history or the process list.')
const password = (await new Response(Bun.stdin.stream()).text()).replace(/\r?\n$/, '')
const databaseUrl = playgroundDatabaseUrl()
const port = Number(process.env.PORT ?? process.env.DASHBOARD_PORT ?? 4178)
const authentication = createAuthentication({
  databaseUrl, baseURL: process.env.AUTH_BASE_URL ?? `http://127.0.0.1:${port}`, trustedOrigins: [process.env.AUTH_BASE_URL ?? `http://127.0.0.1:${port}`], secret: process.env.BETTER_AUTH_SECRET,
  production: process.env.NODE_ENV === 'production', logger: jsonLogger(),
})
try {
  await authentication.operatorResetPassword(email, password)
  console.log('Password updated and all sessions revoked.')
} finally { await authentication.close() }
