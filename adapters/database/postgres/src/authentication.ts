import { randomBytes } from 'node:crypto'
import { apiKey } from '@better-auth/api-key'
import { betterAuth } from 'better-auth'
import type { BetterAuthOptions } from 'better-auth'
import { Pool } from 'pg'
import { isPermission, permissions as knownPermissions } from '@klnap/cms'
import type { HumanPrincipal, Logger, MachineAccess, MachinePrincipal, ManagementCredential, Permission, TrustedPrincipal } from '@klnap/cms'

/**
 * Supported Better Auth integration (`@klnap/database-postgres/authentication`). Better Auth owns passwords, sessions,
 * cookies and API-key hashing and verification; this module turns a valid session into a human principal (checked
 * against TBD's own administrator grant) and a verified API key into a machine principal that acts as itself with
 * exactly the permissions, models and locales recorded on the key. Applications supply configuration, the HTTP
 * host and an optional mail sender. Nothing here is imported by the Core, the public Content API or browser bundles.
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
  /** A session cookie and an API key arrived together. Neither is used. */
  | { readonly status: 'ambiguous' }
  | { readonly status: 'rate-limited' }

export type HumanPrincipalResult = Exclude<PrincipalResult, { status: 'ok' }> | { readonly status: 'ok'; readonly principal: HumanPrincipal; readonly setCookies: readonly string[] }

export interface CredentialInput {
  readonly name: string
  readonly expiresInDays: number
  readonly permissions: readonly Permission[]
  readonly models: '*' | readonly string[]
  readonly locales: '*' | readonly string[]
}

export interface Provisioning { readonly name: string; readonly email: string; readonly password: string }
export class ProvisioningError extends Error {
  constructor(readonly code: 'ALREADY_PROVISIONED' | 'INVALID' | 'BUSY' | 'UNAVAILABLE', message: string) { super(message) }
}

const minPasswordLength = 15
const apiKeyHeader = 'x-api-key'
const keyPattern = /^[\x21-\x7e]{16,256}$/
const provisioningLock = 94071332
/** Only these Better Auth endpoints are reachable over HTTP. Everything else is refused before it reaches the handler. */
const allowedRoutes = new Set(['POST /sign-in/email', 'POST /sign-out', 'GET /get-session', 'GET /list-sessions', 'POST /revoke-session', 'POST /revoke-sessions', 'POST /revoke-other-sessions', 'POST /change-password'])
const recoveryRoutes = new Set(['POST /request-password-reset', 'POST /reset-password'])
const disabledPaths = ['/sign-up/email', '/update-user', '/delete-user', '/delete-user/callback', '/change-email', '/link-social', '/unlink-account', '/list-accounts', '/forget-password', '/send-verification-email', '/verify-email', '/sign-in/social', '/callback/:id', '/account-info', '/refresh-token', '/get-access-token', '/api-key/create', '/api-key/get', '/api-key/update', '/api-key/delete', '/api-key/list', '/api-key/verify', '/api-key/delete-all-expired-api-keys']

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
    // API keys: hashed at rest, finite expiry, named, per-key rate limit, and never a session. The plugin's own HTTP
    // routes are disabled and not on the allow-list; keys are issued only by createCredential below.
    plugins: [apiKey({
      enableSessionForAPIKeys: false, enableMetadata: true, requireName: true, maximumNameLength: 32,
      defaultPrefix: 'tbd_', defaultKeyLength: 48, startingCharactersConfig: { shouldStore: true, charactersLength: 8 },
      apiKeyHeaders: apiKeyHeader,
      keyExpiration: { defaultExpiresIn: 30 * 86_400, disableCustomExpiresTime: false, minExpiresIn: 1, maxExpiresIn: 365 },
      rateLimit: { enabled: true, timeWindow: 60_000, maxRequests: 600 },
    })],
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
  const humans = new WeakMap<Request, Promise<HumanPrincipalResult>>()
  const isMissingRelation = (error: unknown) => typeof error === 'object' && error !== null && ((error as { code?: string }).code === '42P01' || (error as { code?: string }).code === '3F000')
  const sessionCookie = /(?:^|;\s*)(?:__Secure-)?tbd\.session_token=/

  async function resolveHuman(request: Request): Promise<HumanPrincipalResult> {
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

  /** Reads a stored permissions object. Unknown capabilities are dropped, so a malformed record can only lose access. */
  function parsePermissions(raw: unknown): Permission[] {
    const value = typeof raw === 'string' ? safeJson(raw) : raw
    if (!value || typeof value !== 'object' || Array.isArray(value)) return []
    const granted = new Set<Permission>()
    for (const [resource, actions] of Object.entries(value as Record<string, unknown>)) {
      if (!Array.isArray(actions)) continue
      for (const action of actions) if (typeof action === 'string' && isPermission(`${resource}:${action}`)) granted.add(`${resource}:${action}` as Permission)
    }
    return [...granted]
  }
  function parseScope(value: unknown): '*' | string[] {
    if (value === '*') return '*'
    return Array.isArray(value) && value.every(item => typeof item === 'string' && item.length <= 128) ? value.slice(0, 100) : []
  }
  function safeJson(text: string): unknown { try { return JSON.parse(text) } catch { return undefined } }

  async function resolveMachine(key: string): Promise<PrincipalResult> {
    if (!keyPattern.test(key)) return { status: 'unauthenticated' }
    try {
      // Official verification: hash comparison, expiry, enabled flag and the per-key rate limit. Authorization is
      // decided natively afterwards from what the key records, never from caller-supplied claims.
      const result = await auth.api.verifyApiKey({ body: { key } })
      if (!result.valid || !result.key) return { status: /rate/i.test(result.error?.code ?? '') ? 'rate-limited' : 'unauthenticated' }
      const metadata = typeof result.key.metadata === 'string' ? safeJson(result.key.metadata) : result.key.metadata
      const scope = (metadata && typeof metadata === 'object' ? metadata : {}) as { models?: unknown; locales?: unknown }
      const access: MachineAccess = { permissions: parsePermissions(result.key.permissions), models: parseScope(scope.models), locales: parseScope(scope.locales) }
      const principal: MachinePrincipal = { type: 'machine', id: `key:${result.key.id}`, name: result.key.name ?? 'credential', access }
      return { status: 'ok', setCookies: [], principal }
    } catch (error) {
      options.logger({ level: 'error', component: 'authentication', event: 'credential.failed', code: isMissingRelation(error) ? 'AUTH_SCHEMA_MISSING' : 'AUTH_UNAVAILABLE' })
      return { status: 'unavailable' }
    }
  }

  async function resolvePrincipal(request: Request): Promise<PrincipalResult> {
    const key = request.headers.get(apiKeyHeader)
    if (key === null) return resolveHuman(request)
    // A credential is never combined with, or silently replaced by, a browser session.
    if (sessionCookie.test(request.headers.get('cookie') ?? '')) return { status: 'ambiguous' }
    return resolveMachine(key)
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
    /** Browser session only. The Dashboard and account endpoints never accept an API key. */
    humanPrincipal(request: Request): Promise<HumanPrincipalResult> {
      let pending = humans.get(request)
      if (!pending) { pending = request.headers.has(apiKeyHeader) ? Promise.resolve({ status: 'unauthenticated' as const }) : resolveHuman(request); humans.set(request, pending) }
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
    /**
     * Issues a machine credential. The issuer owns the record (so deleting the issuer deletes it) but the credential
     * acts only as itself. The complete secret is returned here once; only its hash is stored.
     */
    async createCredential(issuerUserId: string, input: CredentialInput): Promise<{ readonly id: string; readonly secret: string }> {
      const name = input.name.trim()
      if (!name || name.length > 32) throw new RangeError('Name the credential with 1 to 32 characters.')
      if (!Number.isInteger(input.expiresInDays) || input.expiresInDays < 1 || input.expiresInDays > 365) throw new RangeError('A credential expires in 1 to 365 days.')
      if (!input.permissions.length || input.permissions.some(permission => !isPermission(permission)) || new Set(input.permissions).size !== input.permissions.length) throw new RangeError('Grant at least one known permission.')
      const scope = (value: '*' | readonly string[]) => value === '*' || (Array.isArray(value) && value.length > 0 && value.length <= 100)
      if (!scope(input.models) || !scope(input.locales)) throw new RangeError('Name the permitted models and locales, or use all.')
      const existing = await pool.query('SELECT count(*)::int AS count FROM apikey')
      if (Number(existing.rows[0]?.count) >= 200) throw new RangeError('Too many credentials. Revoke and delete old ones first.')
      const grants: Record<string, string[]> = {}
      for (const permission of input.permissions) { const [resource, action] = permission.split(':') as [string, string]; (grants[resource] ??= []).push(action) }
      const created = await auth.api.createApiKey({ body: { name, expiresIn: input.expiresInDays * 86_400, permissions: grants, metadata: { models: input.models, locales: input.locales }, userId: issuerUserId } })
      options.logger({ level: 'info', component: 'authentication', event: 'credential.created', credentialId: created.id })
      return { id: created.id, secret: created.key }
    },
    /** Safe metadata only. The stored hash is never selected. */
    async listCredentials(): Promise<readonly ManagementCredential[]> {
      const { rows } = await pool.query(`SELECT k.id, k.name, k.start, k.enabled, k."expiresAt", k."createdAt", k."lastRequest", k.permissions, k.metadata,
        u.id AS "issuerId", u.name AS "issuerName", u.email AS "issuerEmail"
        FROM apikey k LEFT JOIN "user" u ON u.id = k."referenceId" ORDER BY k."createdAt" DESC LIMIT 200`)
      const now = Date.now()
      return rows.map((row): ManagementCredential => {
        const metadata = (typeof row.metadata === 'string' ? safeJson(row.metadata) : row.metadata) as { models?: unknown; locales?: unknown } | undefined
        const expiresAt = row.expiresAt instanceof Date ? row.expiresAt : null
        return {
          id: String(row.id), name: typeof row.name === 'string' ? row.name : 'credential', prefix: typeof row.start === 'string' ? row.start : null,
          status: row.enabled === false ? 'revoked' : expiresAt && expiresAt.getTime() <= now ? 'expired' : 'active',
          createdAt: (row.createdAt as Date).toISOString(), expiresAt: expiresAt?.toISOString() ?? null, lastUsedAt: row.lastRequest instanceof Date ? row.lastRequest.toISOString() : null,
          issuer: row.issuerId ? { id: String(row.issuerId), name: String(row.issuerName), email: String(row.issuerEmail) } : null,
          permissions: parsePermissions(row.permissions), models: parseScope(metadata?.models), locales: parseScope(metadata?.locales),
        }
      })
    },
    /** Disables a credential. Verification fails from the next request; work already authorized is not cancelled. */
    async revokeCredential(id: string): Promise<boolean> {
      const found = await pool.query('SELECT "referenceId" FROM apikey WHERE id = $1', [id])
      const owner = found.rows[0]?.referenceId as string | undefined
      if (!owner) return false
      await auth.api.updateApiKey({ body: { keyId: id, userId: owner, enabled: false } })
      options.logger({ level: 'info', component: 'authentication', event: 'credential.revoked', credentialId: id })
      return true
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
export type AdminAuthentication = Pick<Authentication, 'principal' | 'humanPrincipal' | 'listCredentials' | 'createCredential' | 'revokeCredential' | 'handle' | 'status' | 'recoveryEnabled' | 'minPasswordLength' | 'provisionFirstAdministrator'>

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
