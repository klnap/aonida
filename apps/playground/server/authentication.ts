import { randomBytes } from 'node:crypto'
import { betterAuth } from 'better-auth'
import type { BetterAuthOptions } from 'better-auth'
import { Pool } from 'pg'
import type { Logger, TrustedPrincipal } from '@klnap/cms'

/**
 * Better Auth integration. Better Auth owns passwords, sessions and cookies; this module turns a valid session
 * into a TrustedPrincipal and checks TBD's own administrator grant. Nothing here is imported by the Core, the
 * public Content API or the browser bundles.
 *
 * Persistence: Better Auth's `pg` pool is separate from the CMS adapter's postgres-js client, because Better
 * Auth's Kysely dialect needs a `pg` pool. It is owned by this module (at most 3 connections), selects the
 * `auth` schema only for its own connections through `search_path`, and is closed by `close()`.
 */
export interface AuthenticationOptions {
  readonly databaseUrl: string
  /** Stable origin of this application, for example http://127.0.0.1:4173. Never derived from request headers. */
  readonly baseURL: string
  /** Exact origins allowed to send credentialed state-changing requests (the Dashboard origins). */
  readonly trustedOrigins: readonly string[]
  readonly secret?: string | undefined
  readonly production: boolean
  /** Path where the Dashboard is served, used to build password-reset links. */
  readonly dashboardPath?: string
  readonly sessionDays?: number
  /** Developer-supplied delivery. Without it password recovery is unavailable and its routes answer 404. */
  readonly sendRecoveryEmail?: (message: { readonly to: string; readonly name: string; readonly resetUrl: string }) => Promise<void>
  /** Header that a trusted reverse proxy sets to the client address. Without it the socket address is used. */
  readonly trustedProxyHeader?: string
  readonly logger: Logger
}

export type PrincipalResult =
  | { readonly status: 'ok'; readonly principal: TrustedPrincipal; readonly setCookies: readonly string[] }
  | { readonly status: 'unauthenticated' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'unavailable' }

export interface Provisioning { readonly name: string; readonly email: string; readonly password: string }
export class ProvisioningError extends Error {
  constructor(readonly code: 'ALREADY_PROVISIONED' | 'INVALID' | 'BUSY' | 'UNAVAILABLE', message: string) { super(message) }
}

const minPasswordLength = 15
const provisioningLock = 94071332
/** Only these Better Auth endpoints are reachable over HTTP. Everything else is refused before it reaches the handler. */
const allowedRoutes = new Set(['POST /sign-in/email', 'POST /sign-out', 'GET /get-session', 'GET /list-sessions', 'POST /revoke-session', 'POST /revoke-sessions', 'POST /revoke-other-sessions', 'POST /change-password'])
const recoveryRoutes = new Set(['POST /request-password-reset', 'POST /reset-password'])
const disabledPaths = ['/sign-up/email', '/update-user', '/delete-user', '/delete-user/callback', '/change-email', '/link-social', '/unlink-account', '/list-accounts', '/forget-password', '/send-verification-email', '/verify-email', '/sign-in/social', '/callback/:id', '/account-info', '/refresh-token', '/get-access-token']

export function createAuthentication(options: AuthenticationOptions) {
  const base = new URL(options.baseURL)
  if (options.production && (base.protocol !== 'https:' || !options.trustedOrigins.length)) throw new Error('Production authentication requires an https base URL and explicit trusted origins.')
  let secret = options.secret
  if (!secret) {
    if (options.production) throw new Error('Production authentication requires BETTER_AUTH_SECRET (at least 32 random characters).')
    // Development only: sessions end when the process restarts.
    secret = randomBytes(32).toString('base64url')
    options.logger({ level: 'warn', component: 'authentication', event: 'ephemeral-secret', message: 'BETTER_AUTH_SECRET is not set; using a development-only secret. Sessions end on restart.' })
  } else if (secret.length < 32) throw new Error('BETTER_AUTH_SECRET must contain at least 32 characters.')

  const pool = new Pool({ connectionString: options.databaseUrl, max: 3, options: '-c search_path=auth' })
  const dashboardPath = options.dashboardPath ?? '/dashboard'
  const recoveryEnabled = options.sendRecoveryEmail !== undefined
  const shared = {
    appName: 'TBD CMS',
    baseURL: base.origin,
    secret,
    database: pool,
    trustedOrigins: [...options.trustedOrigins],
    telemetry: { enabled: false },
    disabledPaths,
    session: { expiresIn: (options.sessionDays ?? 7) * 86_400, updateAge: 86_400, cookieCache: { enabled: false } },
    advanced: {
      useSecureCookies: options.production,
      cookiePrefix: 'tbd',
      ipAddress: { ipAddressHeaders: ['x-tbd-client-ip'] },
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' as const },
    },
  } satisfies BetterAuthOptions
  const auth = betterAuth({
    ...shared,
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      autoSignIn: false,
      requireEmailVerification: false,
      minPasswordLength,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
      ...(options.sendRecoveryEmail ? {
        // Not awaited, so response timing does not reveal whether the account exists. The link is built here from
        // the token and the fixed base URL; the caller-supplied redirect is never used, and the token is never logged.
        sendResetPassword: async ({ user, token }: { user: { name: string; email: string }; token: string }) => {
          const resetUrl = `${base.origin}${dashboardPath}/reset-password?token=${encodeURIComponent(token)}`
          void options.sendRecoveryEmail!({ to: user.email, name: user.name, resetUrl }).catch(() => options.logger({ level: 'error', component: 'authentication', event: 'recovery-email.failed', code: 'RECOVERY_EMAIL_FAILED' }))
        },
      } : {}),
    },
    rateLimit: {
      enabled: true, storage: 'database', modelName: 'rate_limit', window: 60, max: 60,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/change-password': { window: 60, max: 5 },
        '/request-password-reset': { window: 300, max: 3 },
        '/reset-password': { window: 300, max: 5 },
      },
    },
  })
  // Same database and secret, never mounted over HTTP: its only use is creating the first administrator server-side
  // while public signup stays disabled on the instance above.
  const provisioningAuth = betterAuth({ ...shared, emailAndPassword: { enabled: true, disableSignUp: false, autoSignIn: false, requireEmailVerification: false, minPasswordLength }, rateLimit: { enabled: false } })

  const principals = new WeakMap<Request, Promise<PrincipalResult>>()
  const isMissingRelation = (error: unknown) => typeof error === 'object' && error !== null && ((error as { code?: string }).code === '42P01' || (error as { code?: string }).code === '3F000')

  async function resolvePrincipal(request: Request): Promise<PrincipalResult> {
    try {
      const result = await auth.api.getSession({ headers: request.headers, returnHeaders: true })
      const session = result.response
      if (!session) return { status: 'unauthenticated' }
      const granted = await pool.query('SELECT 1 FROM public.cms_administrators WHERE user_id = $1', [session.user.id])
      if (!granted.rowCount) return { status: 'forbidden' }
      // A refreshed session returns a new cookie; it must reach the browser for the sliding expiry to hold.
      return { status: 'ok', setCookies: result.headers.getSetCookie(), principal: { type: 'user', id: `user:${session.user.id}`, name: session.user.name, email: session.user.email, administrator: true } }
    } catch (error) {
      options.logger({ level: 'error', component: 'authentication', event: 'principal.failed', code: isMissingRelation(error) ? 'AUTH_SCHEMA_MISSING' : 'AUTH_UNAVAILABLE' })
      return { status: 'unavailable' }
    }
  }

  function clientAddress(request: Request, socketAddress: string | undefined): string | undefined {
    const forwarded = options.trustedProxyHeader ? request.headers.get(options.trustedProxyHeader)?.split(',')[0]?.trim() : undefined
    return forwarded || socketAddress
  }

  return {
    recoveryEnabled,
    minPasswordLength,
    /** Resolved once per request and cached; the browser never supplies identity or authority. */
    principal(request: Request): Promise<PrincipalResult> {
      let pending = principals.get(request)
      if (!pending) { pending = resolvePrincipal(request); principals.set(request, pending) }
      return pending
    },
    /** Forwards an allow-listed Better Auth request. The client address header is always set by the server. */
    async handle(request: Request, socketAddress: string | undefined): Promise<Response> {
      const path = new URL(request.url).pathname.replace(/^\/api\/auth/, '') || '/'
      const route = `${request.method} ${path}`
      if (!allowedRoutes.has(route) && !(recoveryEnabled && recoveryRoutes.has(route))) {
        return Response.json({ error: { code: 'NOT_FOUND', message: 'This authentication route is not available.' } }, { status: 404 })
      }
      const headers = new Headers(request.headers)
      headers.delete('x-tbd-client-ip')
      const address = clientAddress(request, socketAddress)
      if (address) headers.set('x-tbd-client-ip', address)
      const response = await auth.handler(new Request(request, { headers }))
      response.headers.set('Cache-Control', 'no-store')
      return response
    },
    /** Evidence for diagnostics and readiness. It never exposes users, sessions or secrets. */
    async status(): Promise<{ schema: 'available' | 'incompatible' | 'unavailable'; administrator: 'provisioned' | 'unprovisioned' | 'unknown' }> {
      try {
        // These touch exactly the tables sign-in and authorization need.
        await pool.query('SELECT 1 FROM "user" LIMIT 1')
        await pool.query('SELECT 1 FROM "session" LIMIT 1')
        await pool.query('SELECT 1 FROM "account" LIMIT 1')
        await pool.query('SELECT 1 FROM "verification" LIMIT 1')
        await pool.query('SELECT 1 FROM rate_limit LIMIT 1')
        const granted = await pool.query('SELECT 1 FROM public.cms_administrators LIMIT 1')
        return { schema: 'available', administrator: granted.rowCount ? 'provisioned' : 'unprovisioned' }
      } catch (error) { return { schema: isMissingRelation(error) || (error as { code?: string })?.code === '42703' ? 'incompatible' : 'unavailable', administrator: 'unknown' } }
    },
    async hasAdministrator(): Promise<boolean> {
      try { return Boolean((await pool.query('SELECT 1 FROM public.cms_administrators LIMIT 1')).rowCount) }
      catch (error) { throw new ProvisioningError('UNAVAILABLE', isMissingRelation(error) ? 'The authentication schema is not migrated. Apply the migrations first.' : 'Authentication storage is unavailable.') }
    },
    /**
     * Creates the first administrator. `beforeAccount` runs under the same lock and may initialize the project
     * first. Steps commit separately, so this is recoverable, not atomic: a failure after the user exists but
     * before the grant leaves an orphan user with no access, and a retry with the same email replaces it.
     * Only one first administrator can ever exist (guarded by a lock and a unique index).
     */
    async provisionFirstAdministrator(input: Provisioning, beforeAccount?: () => Promise<void>): Promise<void> {
      const name = input.name.trim()
      const email = input.email.trim().toLowerCase()
      if (!name || name.length > 120) throw new ProvisioningError('INVALID', 'Enter a name of up to 120 characters.')
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new ProvisioningError('INVALID', 'Enter a valid email address.')
      if (input.password.length < minPasswordLength || input.password.length > 128) throw new ProvisioningError('INVALID', `Use a password of ${minPasswordLength} to 128 characters.`)
      const client = await pool.connect()
      let locked = false
      try {
        const deadline = Date.now() + 10_000
        for (;;) {
          const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [provisioningLock])
          if (rows[0]?.locked) { locked = true; break }
          if (Date.now() >= deadline) throw new ProvisioningError('BUSY', 'Another provisioning attempt is in progress. Try again shortly.')
          await new Promise(resolve => setTimeout(resolve, 250))
        }
        if ((await client.query('SELECT 1 FROM public.cms_administrators LIMIT 1')).rowCount) throw new ProvisioningError('ALREADY_PROVISIONED', 'An administrator already exists. The setup credential no longer provisions accounts.')
        await beforeAccount?.()
        // An earlier interrupted attempt may have left a user without a grant. No other creation path exists, so it is replaced.
        await client.query('DELETE FROM "user" WHERE lower(email) = $1 AND id NOT IN (SELECT user_id FROM public.cms_administrators)', [email])
        const created = await provisioningAuth.api.signUpEmail({ body: { name, email, password: input.password } })
        await client.query('INSERT INTO public.cms_administrators (user_id, origin) VALUES ($1, $2)', [created.user.id, 'first-administrator'])
      } catch (error) {
        if (error instanceof ProvisioningError) throw error
        options.logger({ level: 'error', component: 'authentication', event: 'provisioning.failed', code: isMissingRelation(error) ? 'AUTH_SCHEMA_MISSING' : 'PROVISIONING_FAILED' })
        throw new ProvisioningError('UNAVAILABLE', isMissingRelation(error) ? 'The authentication schema is not migrated. Apply the migrations first.' : 'The administrator could not be created. Retry with the same setup credential.')
      } finally {
        try { if (locked) await client.query('SELECT pg_advisory_unlock($1)', [provisioningLock]) } finally { client.release() }
      }
    },
    /** Trusted-operator password reset: authority is shell access to the database and server secret. Revokes all sessions. */
    async operatorResetPassword(email: string, password: string): Promise<void> {
      if (password.length < minPasswordLength || password.length > 128) throw new Error(`Use a password of ${minPasswordLength} to 128 characters.`)
      const context = await auth.$context
      const found = await context.internalAdapter.findUserByEmail(email.trim().toLowerCase())
      if (!found) throw new Error('No such user.')
      await context.internalAdapter.updatePassword(found.user.id, await context.password.hash(password))
      const sessions = await context.internalAdapter.listSessions(found.user.id)
      await context.internalAdapter.deleteSessions(sessions.map(session => session.token))
    },
    async close(): Promise<void> { await pool.end() },
  }
}

export type Authentication = ReturnType<typeof createAuthentication>
/** What the HTTP layer needs. A fixture harness may supply its own; the server always passes the real one. */
export type AdminAuthentication = Pick<Authentication, 'principal' | 'handle' | 'status' | 'recoveryEnabled' | 'minPasswordLength' | 'provisionFirstAdministrator'>

/** In-process, per-instance limiter for the setup endpoints. Better Auth's own routes use its database-backed limiter. */
export function attemptLimiter(limit: number, windowMs: number) {
  const attempts = new Map<string, { count: number; reset: number }>()
  return (key: string): boolean => {
    const now = Date.now()
    const entry = attempts.get(key)
    if (!entry || entry.reset <= now) { attempts.set(key, { count: 1, reset: now + windowMs }); if (attempts.size > 1000) for (const [k, v] of attempts) if (v.reset <= now) attempts.delete(k); return true }
    entry.count++
    return entry.count <= limit
  }
}
