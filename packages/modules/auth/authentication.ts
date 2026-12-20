import { browserSessions } from './browser-sessions.js'
import { createPasswordCodec, passwordScreen } from './password.js'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { apiKey } from '@better-auth/api-key'
import { mcp, requireMcpAuth } from '@better-auth/mcp'
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { betterAuth } from 'better-auth'
import type { BetterAuthOptions } from 'better-auth'
import { jwt } from 'better-auth/plugins'
import { emailOTP } from 'better-auth/plugins/email-otp'
import { Pool, type PoolClient } from 'pg'
import { isPermission, permissions as knownPermissions } from './authorization.js'
import { OperationError } from 'aonida/errors'
import { createLayoutPreferences } from './layout-preferences.js'
import type { ManagementApplication, ManagementApplicationRegisterInput, ManagementCredential } from './management-contracts.js'
import type { AuthenticationEmailService } from './email.js'
import type { DelegatedActor, HumanActor, MachineActor, TrustedActor } from 'aonida/contracts/actor'
import type { Logger } from 'aonida/logging'
import type { MachineAccess, Permission, PublishableModelGrant, SecretFieldGrant } from './authorization.js'

/**
 * Supported Better Auth integration (`@aonida/modules/auth`). Better Auth owns passwords, sessions,
 * cookies and API-key hashing and verification; this module turns a valid session into a human actor (checked
 * against the framework’s administrator grant) and a verified API key into a machine actor that acts as itself with
 * exactly the permissions, models and locales recorded on the key. Applications supply configuration, the HTTP
 * host and this module's transactional email service, which delegates delivery to the application email provider. Nothing here is imported
 * by Core, the public Content API or browser bundles.
 *
 * Persistence: Better Auth's `pg` pool is separate from the application PostgreSQL client, because Better
 * Auth's Kysely dialect needs a `pg` pool. It is owned by this module (at most 3 connections), selects the
 * `auth` schema only for its own connections through `search_path`, and is closed by `close()`.
 */
export interface AuthenticationOptions {
  readonly databaseUrl: string
  /** Stable origin of this application, for example http://127.0.0.1:4173. Never derived from request headers. */
  readonly baseURL: string
  /** Exact origins allowed to send credentialed state-changing requests (the Dashboard origins). */
  readonly trustedOrigins: readonly string[]
  /** Compiled Core, model, field and module capabilities available to machine credentials. */
  readonly availablePermissions?: readonly string[]
  readonly secret?: string | undefined
  readonly production: boolean
  /** Path where the Dashboard is served, used to build password-reset links. */
  readonly dashboardPath?: string
  /** May shorten the human session deadline, never extend it beyond one day. */
  readonly sessionDays?: number
  /** Authentication-owned message service. Password recovery is disabled when its delivery adapter does not deliver. */
  readonly email?: AuthenticationEmailService
  /** Defaults to enabled when email delivery is configured, matching the Access Suite recovery default. */
  readonly passwordRecovery?: boolean
  /** Offline common and breached password set, lowercase SHA-256 of exact UTF-8 input. */
  readonly blockedPasswordSha256?: readonly string[]
  /** Enable padded Pwned Passwords range checks on new passwords. */
  readonly checkBreachedPasswords?: boolean
  /** Fixed ISO UTC upgrade deadline for legacy credentials, at most 30 days ahead. */
  readonly legacyPasswordUntil?: string
  /** Optional email-code sign-in, disabled by default as in Access Suite. */
  readonly emailOtp?: boolean
  /** Require a password and mailbox confirmation together. Disables email-only recovery. */
  readonly requireEmailCode?: boolean
  /** Consume a fresh enrollment-equivalent identity approval before operator recovery. Required in combined mode. */
  readonly authorizePasswordRecovery?: (account: { readonly userId: string; readonly email: string }) => Promise<boolean>
  /** Server-side IAM lookup used to mint role actors from verified browser sessions. */
  readonly resolveUserAccess?: (userId: string) => Promise<{
    readonly status: 'active' | 'inactive'
    readonly superAdmin: boolean
    readonly permissions: readonly string[]
    readonly roles: readonly { readonly id: string }[]
  } | null>
  /** Header that a trusted reverse proxy sets to the client address. Without it the socket address is used. */
  readonly trustedProxyHeader?: string
  readonly logger: Logger
  /**
   * Optional Remote MCP: Better Auth's OAuth provider (`mcp()`) and the access-token check for the MCP endpoint. Absent,
   * none of it is created: no OAuth routes, no discovery documents, no signing keys, no endpoint.
   */
  readonly remote?: RemoteMcpOptions
}

export interface RemoteMcpOptions {
  /** Canonical, stable URL of the MCP endpoint, on the same origin as `baseURL`. Tokens are bound to exactly this audience. */
  readonly resource: string
  /** Permissions an application can ever be granted. Default: every permission except configuration:write. */
  readonly permissions?: readonly Permission[]
  /** Access-token lifetime. Default 900 (15 minutes), at most 3600. */
  readonly accessTokenSeconds?: number
  /** Refresh-token lifetime. Default 14 days, at most 90. Rotated on every use; reuse is rejected. */
  readonly refreshTokenDays?: number
}

/** What the consent screen may show. Everything here is derived from the signed authorization request, never from the browser. */
export interface AuthorizationRequest {
  readonly clientId: string
  readonly clientName: string
  /** Hosts the application will return the browser to, from its registration. */
  readonly redirectHosts: readonly string[]
  readonly requested: readonly Permission[]
  readonly offlineAccess: boolean
  /** False when the request does not name this MCP server as its resource: no grant can be created for it. */
  readonly resourceMatches: boolean
  readonly available: readonly Permission[]
}

export interface ConsentInput {
  /** The signed query string of the authorization request, exactly as the consent page received it. */
  readonly oauthQuery: string
  readonly accept: boolean
  readonly permissions: readonly Permission[]
  readonly models: '*' | readonly string[]
  readonly locales: '*' | readonly string[]
  readonly offlineAccess: boolean
}

export class ConsentError extends Error {
  constructor(readonly code: 'INVALID_REQUEST' | 'NOTHING_GRANTED', message: string) { super(message) }
}

export type RemoteMcp = ReturnType<typeof createRemote>

export type ActorResult =
  | { readonly status: 'ok'; readonly actor: TrustedActor; readonly setCookies: readonly string[] }
  | { readonly status: 'unauthenticated' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'unavailable' }
  /** A session cookie and an API key arrived together. Neither is used. */
  | { readonly status: 'ambiguous' }
  | { readonly status: 'rate-limited' }

export type HumanActorResult = Exclude<ActorResult, { status: 'ok' }> | { readonly status: 'ok'; readonly actor: HumanActor; readonly setCookies: readonly string[] }
export type SessionIdentityResult =
  | { readonly status: 'ok'; readonly sessionId?: string; readonly user: { readonly id: string; readonly name: string; readonly email: string }; readonly setCookies: readonly string[] }
  | { readonly status: 'unauthenticated' | 'forbidden' | 'unavailable' }

export interface CredentialInput {
  readonly kind?: 'secret' | 'publishable'
  readonly name: string
  readonly expiresInDays: number | null
  readonly permissions: readonly string[]
  readonly models: '*' | readonly string[]
  readonly locales: '*' | readonly string[]
  readonly contentGrants?: readonly PublishableModelGrant[]
  readonly fieldGrants?: readonly SecretFieldGrant[]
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
const revocations = new Set(['/revoke-session', '/revoke-sessions', '/revoke-other-sessions'])
const allowedRoutes = new Set(['POST /sign-in/email', 'POST /sign-out', 'GET /get-session', 'GET /list-sessions', 'POST /revoke-session', 'POST /revoke-sessions', 'POST /revoke-other-sessions', 'POST /change-password'])
const otpRoutes = new Set(['POST /email-otp/send-verification-otp', 'POST /sign-in/email-otp'])
const recoveryRoutes = new Set(['POST /request-password-reset', 'POST /reset-password'])
const remoteRoutes = new Set(['GET /oauth2/authorize', 'POST /oauth2/token', 'POST /oauth2/revoke', 'GET /jwks'])
const disabledPaths = ['/token', '/sign-jwt', '/verify-jwt', '/sign-up/email', '/update-user', '/delete-user', '/delete-user/callback', '/change-email', '/link-social', '/unlink-account', '/list-accounts', '/forget-password', '/send-verification-email', '/verify-email', '/sign-in/social', '/callback/:id', '/account-info', '/refresh-token', '/get-access-token', '/api-key/create', '/api-key/get', '/api-key/update', '/api-key/delete', '/api-key/list', '/api-key/verify', '/api-key/delete-all-expired-api-keys']

/** Reads a stored permissions object. Unknown capabilities are dropped, so a malformed record can only lose access. */
function parsePermissions(raw: unknown, available: ReadonlySet<string>): string[] {
  const value = typeof raw === 'string' ? safeJson(raw) : raw
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const granted = new Set<string>()
  for (const [resource, actions] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(actions)) continue
    for (const action of actions) if (typeof action === 'string' && available.has(`${resource}:${action}`)) granted.add(`${resource}:${action}`)
  }
  return [...granted]
}
/** A stored grant is a JSON array of permission names. Unknown names are dropped, so a malformed record can only lose access. */
function parseGrantPermissions(raw: unknown): Permission[] {
  const value = typeof raw === 'string' ? safeJson(raw) : raw
  return Array.isArray(value) ? [...new Set(value.filter(isPermission))] : []
}
function parseScope(value: unknown): '*' | string[] {
  if (value === '*') return '*'
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item.length <= 128) ? value.slice(0, 100) : []
}
function intersectScope(left: '*' | readonly string[], right: '*' | readonly string[]): '*' | string[] {
  if (left === '*') return right === '*' ? '*' : [...right]
  if (right === '*') return [...left]
  const allowed = new Set(right)
  return left.filter(value => allowed.has(value))
}
function parseContentGrants(raw: unknown): PublishableModelGrant[] {
  const value = typeof raw === 'string' ? safeJson(raw) : raw
  if (!Array.isArray(value)) return []
  const operations = new Set(['find', 'findOne', 'findById', 'singleton', 'count'])
  return value.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const grant = item as Record<string, unknown>
    const locales = parseScope(grant.locales)
    if (typeof grant.model !== 'string' || (grant.locales !== '*' && !Array.isArray(grant.locales)) || !Array.isArray(grant.operations) || !grant.operations.length ||
        grant.operations.some(op => typeof op !== 'string' || !operations.has(op)) || !Array.isArray(grant.fields)) return []
    const fields = grant.fields.flatMap(field => field && typeof field === 'object' && !Array.isArray(field) && typeof (field as Record<string, unknown>).path === 'string' &&
      ['read', 'filter', 'sort', 'search'].every(key => typeof (field as Record<string, unknown>)[key] === 'boolean') ? [field as PublishableModelGrant['fields'][number]] : [])
    if (fields.length !== grant.fields.length) return []
    return [{ model: grant.model, locales, operations: grant.operations as PublishableModelGrant['operations'], fields }]
  })
}
function parseSecretFieldGrants(raw: unknown): SecretFieldGrant[] | undefined {
  if (raw === undefined) return undefined
  const value = typeof raw === 'string' ? safeJson(raw) : raw
  if (!Array.isArray(value)) return []
  const models = new Set<string>()
  const result: SecretFieldGrant[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const grant = item as Record<string, unknown>
    if (typeof grant.model !== 'string' || !grant.model || models.has(grant.model) || !Array.isArray(grant.fields)) return []
    models.add(grant.model)
    const paths = new Set<string>()
    const fields = []
    for (const field of grant.fields) {
      if (!field || typeof field !== 'object' || Array.isArray(field)) return []
      const entry = field as Record<string, unknown>
      if (typeof entry.path !== 'string' || !entry.path || paths.has(entry.path) || typeof entry.read !== 'boolean' || typeof entry.write !== 'boolean') return []
      paths.add(entry.path)
      fields.push({ path: entry.path, read: entry.read, write: entry.write })
    }
    result.push({ model: grant.model, fields })
  }
  return result
}
function safeJson(text: string): unknown { try { return JSON.parse(text) } catch { return undefined } }

export function createAuthentication(options: AuthenticationOptions) {
  // Actor identity belongs to this Authentication instance. A structural object supplied by a caller is never
  // promoted into the trusted set, and frozen actors cannot have their authority changed after verification.
  const trustedActors = new WeakSet<object>()
  const actorSessions = new WeakMap<HumanActor, string>()
  const registerActor = <T extends TrustedActor>(actor: T): T => {
    const freeze = (value: unknown): void => {
      if (!value || typeof value !== 'object' || Object.isFrozen(value)) return
      for (const child of Object.values(value)) freeze(child)
      Object.freeze(value)
    }
    freeze(actor)
    trustedActors.add(actor)
    return actor
  }
  const availablePermissions = new Set<string>(options.availablePermissions ?? knownPermissions)
  const base = new URL(options.baseURL)
  const lifetime = Math.min(options.sessionDays ?? 1, 1) * 86_400
  if (!Number.isFinite(lifetime) || lifetime < 1) throw new TypeError('Expected a positive session lifetime.')
  const passwordCodec = createPasswordCodec(options.legacyPasswordUntil)
  const blockedPassword = passwordScreen(base.hostname, options.blockedPasswordSha256, options.checkBreachedPasswords)
  const chooseAnother = 'Choose a different password without common or site-specific terms.'
  if (options.production && (base.protocol !== 'https:' || !options.trustedOrigins.length)) throw new Error('Production authentication requires an https base URL and explicit trusted origins.')
  let secret = options.secret
  if (!secret) {
    if (options.production) throw new OperationError('INVALID_CONFIG', 'Production authentication requires BETTER_AUTH_SECRET (at least 32 random characters).')
    // Development only: sessions end when the process restarts.
    secret = randomBytes(32).toString('base64url')
    options.logger({ level: 'warn', component: 'authentication', event: 'ephemeral-secret', message: 'BETTER_AUTH_SECRET is not set; using a development-only secret. Sessions end on restart.' })
  } else if (secret.length < 32) throw new OperationError('INVALID_CONFIG', 'BETTER_AUTH_SECRET must contain at least 32 characters.')

  const requireEmailCode = options.requireEmailCode === true
  const authorizeRecovery = options.authorizePasswordRecovery
  if (requireEmailCode) {
    if (!options.email?.deliveryAvailable || options.passwordRecovery || options.emailOtp || options.remote) {
      throw new Error('Password plus email code requires delivery and cannot be combined with passwordless sign-in, email-only recovery or Remote MCP.')
    }
    if (typeof authorizeRecovery !== 'function') {
      throw new Error('Password plus email code requires an operator identity proofing policy (authorizePasswordRecovery).')
    }
    // A session signed under the ordinary policy cannot become a combined-factor session.
    secret = 'aonida:password-and-code:v1:' + secret
  }
  const remote = options.remote ? validateRemote(options.remote, base, options.production) : undefined
  const connection = { connectionString: options.databaseUrl, connectionTimeoutMillis: 10_000, options: '-c search_path=auth' }
  const pool = new Pool({ ...connection, max: 3 })
  // Consent decisions must leave the provider's own database connections available.
  const decisions = remote ? new Pool({ ...connection, max: 2 }) : undefined
  // pg evicts disconnected idle clients. Without a listener its pool error would
  // become an uncaught process exception before the next request can reconnect.
  for (const database of [pool, decisions]) database?.on('error', () => options.logger({ level: 'error', component: 'authentication',
    event: 'database.connection_lost', code: 'DATABASE_CONNECTION_LOST' }))
  const dashboardPath = options.dashboardPath ?? '/dashboard'
  const recoveryEnabled = !requireEmailCode && options.email?.deliveryAvailable === true && options.passwordRecovery !== false
  const otpEnabled = options.email?.deliveryAvailable === true && options.emailOtp === true
  const browser = browserSessions({ options, pool, secret, lifetime, password: passwordCodec, blocked: blockedPassword, minLength: minPasswordLength })
  const shared = {
    appName: 'aonida.',
    baseURL: base.origin,
    secret,
    database: pool,
    trustedOrigins: [...options.trustedOrigins],
    telemetry: { enabled: false },
    disabledPaths,
    session: { expiresIn: lifetime, disableSessionRefresh: true, cookieCache: { enabled: false } },
    advanced: {
      // Better Auth prepends __Secure- when enabled. Supply the stricter prefix and attributes together.
      useSecureCookies: false,
      cookiePrefix: options.production ? '__Host-tbd' : 'tbd',
      ipAddress: { ipAddressHeaders: ['x-tbd-client-ip'] },
      defaultCookieAttributes: { secure: options.production, path: '/', httpOnly: true, sameSite: 'lax' as const },
    },
  } satisfies BetterAuthOptions
  // Better Auth hashes and consumes the complete OTP. Only the decimal part travels by email.
  const challengeCookie = shared.advanced.cookiePrefix + '.login_challenge'
  function boundCode(challenge: string | null | undefined, code: unknown) {
    if (!challenge || !/^[a-f0-9]{32}$/.test(challenge) || typeof code !== 'string' || !/^[0-9]{8}$/.test(code)) {
      throw new APIError('UNAUTHORIZED')
    }
    return challenge + code
  }
  const auth = betterAuth({
    ...shared,
    databaseHooks: {
      session: { create: { before: async (session, ctx) => {
        const rotating = ctx?.path === '/change-password'
        if (requireEmailCode && !rotating) {
          const otp = ctx?.headers?.get('x-aonida-login-code')
          if (ctx?.path !== '/sign-in/email' || !otp) throw new APIError('UNAUTHORIZED')
          const user = await ctx.context.internalAdapter.findUserById(session.userId)
          if (!user) throw new APIError('UNAUTHORIZED')
          await auth.api.verifyEmailOTP({ body: { email: user.email, otp: boundCode(ctx.getCookie(challengeCookie), otp) } })
        }
        // Rotation replaces a token, not the original authentication instant.
        const prior = ctx?.context.session?.session
        const now = Date.now()
        if (rotating && (!prior || prior.userId !== session.userId || prior.expiresAt.getTime() <= now)) throw new APIError('UNAUTHORIZED')
        const createdAt = rotating && prior ? prior.createdAt : session.createdAt
        const expiresAt = new Date(Math.min(now + 3_600_000, createdAt.getTime() + lifetime * 1000))
        if (expiresAt.getTime() <= now) throw new APIError('UNAUTHORIZED')
        return { data: { ...session, createdAt, expiresAt, token: 'v2_' + session.token } }
      } } },
    },
    hooks: {
      before: createAuthMiddleware(async ctx => {
        if (remote && ctx.path === '/oauth2/token' && ctx.body?.grant_type === 'refresh_token') {
          // Better Auth rotates expiresAt but carries the original authTime forward.
          // Match its default SHA-256 token storage. Missing legacy anchors fail closed.
          const value = ctx.body.refresh_token
          const digest = typeof value === 'string' && createHash('sha256').update(value).digest('base64url')
          const live = digest && await pool.query(`SELECT 1 FROM "oauthRefreshToken"
            WHERE token = $1 AND "authTime" <= clock_timestamp()
              AND "authTime" + $2 * interval '1 second' > clock_timestamp()`, [digest, remote.refreshTokenDays * 86_400])
          if (!live || !live.rowCount) throw new APIError('BAD_REQUEST', { error: 'invalid_grant', error_description: 'Authorize the application again.' })
        }
        const token = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret)
        if (token && (ctx.request || !token.startsWith('v2_'))) {
          // Retire legacy sessions and enforce the absolute deadline even on Better Auth routes.
          const activity = ctx.path === '/get-session' && ctx.request?.method === 'GET' &&
            ctx.headers?.get('x-aonida-activity') === '1' && ctx.headers.get('sec-fetch-site') === 'same-origin'
          await pool.query(`UPDATE "session" SET "updatedAt" = clock_timestamp(),
            "expiresAt" = CASE WHEN NOT $3::boolean OR "createdAt" > clock_timestamp() THEN to_timestamp(0)
              ELSE least("createdAt" + $2 * interval '1 second', clock_timestamp() + interval '1 hour') END
            WHERE token = $1 AND "expiresAt" > clock_timestamp()
              AND ($4::boolean OR NOT $3::boolean OR "createdAt" > clock_timestamp()
                OR "createdAt" + $2 * interval '1 second' <= clock_timestamp())`,
          [token, lifetime, token.startsWith('v2_'), Boolean(activity)])
        }
        if (ctx.path === '/email-otp/send-verification-otp' && ctx.body?.type !== (requireEmailCode ? 'email-verification' : 'sign-in')) {
          throw new APIError('BAD_REQUEST')
        }
        if (ctx.path === '/sign-in/email-otp') {
          return { context: { body: { ...ctx.body, otp: boundCode(ctx.getCookie(challengeCookie), ctx.body?.otp) } } }
        }
        if ((ctx.path === '/reset-password' || ctx.path === '/change-password') &&
          typeof ctx.body?.newPassword === 'string' && ctx.body.newPassword.length <= 128 && await blockedPassword(ctx.body.newPassword)) {
          throw new APIError('BAD_REQUEST', { code: 'PASSWORD_BLOCKED', message: chooseAnother })
        }
        if (!revocations.has(ctx.path)) return
        const password = ctx.body?.currentPassword
        if (!ctx.headers || typeof password !== 'string' || !password || password.length > 128) {
          throw new APIError('FORBIDDEN', { message: 'Confirm your current password.' })
        }
        await auth.api.verifyPassword({ headers: ctx.headers, body: { password } })
      }),
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      autoSignIn: false,
      requireEmailVerification: false,
      minPasswordLength,
      password: passwordCodec,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
      ...(recoveryEnabled ? {
        // Better Auth keeps the HTTP response generic for unknown accounts. Delivery is awaited by its background
        // callback runner; failures are reported without logging the address, URL, or recovery token.
        sendResetPassword: async ({ user, token }: { user: { name: string; email: string }; token: string }, _request?: Request) => {
          const resetUrl = `${base.origin}${dashboardPath}/reset-password#token=${encodeURIComponent(token)}`
          try {
            const result = await options.email!.sendTemplate({ kind: 'password-recovery', to: user.email, data: { name: user.name, url: resetUrl } })
            if (!result.accepted) throw new Error('Email adapter accepted no recipients.')
          } catch {
            try { await pool.query('DELETE FROM "verification" WHERE "identifier" = $1', [`reset-password:${token}`]) }
            catch { options.logger({ level: 'error', component: 'authentication', event: 'recovery-token.invalidated.failed', code: 'RECOVERY_TOKEN_INVALIDATION_FAILED' }) }
            options.logger({ level: 'error', component: 'authentication', event: 'recovery-email.failed', code: 'RECOVERY_EMAIL_FAILED' })
            throw new Error('Password recovery email could not be sent.')
          }
        },
      } : {}),
    },
    // API keys: hashed at rest, finite expiry, named, per-key rate limit, and never a session. The plugin's own HTTP
    // routes are disabled and not on the allow-list; keys are issued only by createCredential below.
    plugins: [
      ...(otpEnabled || requireEmailCode ? [emailOTP({
        disableSignUp: true,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: 'hashed',
        generateOTP: (_data, ctx) => {
          if (!ctx) throw new APIError('BAD_REQUEST')
          const challenge = randomBytes(16).toString('hex')
          ctx.setCookie(challengeCookie, challenge, { ...shared.advanced.defaultCookieAttributes, maxAge: 300 })
          return challenge + randomInt(100_000_000).toString().padStart(8, '0')
        },
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== (requireEmailCode ? 'email-verification' : 'sign-in')) throw new Error('This email OTP operation is not enabled.')
          try {
            const result = await options.email!.sendTemplate({ kind: 'email-otp', to: email, data: { otp: otp.slice(-8), expiresInMinutes: 5 } })
            if (!result.accepted) throw new Error('Email adapter accepted no recipients.')
          } catch {
            try { await pool.query('DELETE FROM "verification" WHERE "identifier" = $1', [`${type}-otp-${email}`]) }
            catch { options.logger({ level: 'error', component: 'authentication', event: 'otp.invalidated.failed', code: 'OTP_INVALIDATION_FAILED' }) }
            options.logger({ level: 'error', component: 'authentication', event: 'otp-email.failed', code: 'OTP_EMAIL_FAILED' })
            throw new Error('Sign-in code email could not be sent.')
          }
        },
      })] : []),
      apiKey({
      enableSessionForAPIKeys: false, enableMetadata: true, requireName: true, maximumNameLength: 32,
      defaultPrefix: 'tbd_', defaultKeyLength: 48, startingCharactersConfig: { shouldStore: true, charactersLength: 8 },
      apiKeyHeaders: apiKeyHeader,
      // Creation and Dashboard edits enforce whole-day choices. Keep Better Auth's internal minimum at one second so
      // rotation can preserve the original expiry when a key has less than one day remaining.
      keyExpiration: { defaultExpiresIn: null, disableCustomExpiresTime: false, minExpiresIn: 1 / 86_400, maxExpiresIn: 365 },
      rateLimit: { enabled: true, timeWindow: 60_000, maxRequests: 600 },
      }), ...remotePlugins(remote, dashboardPath, pool)],
    rateLimit: {
      enabled: true, storage: 'database', modelName: 'rate_limit', window: 60, max: 60,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        ...Object.fromEntries([...revocations].map(path => [path, { window: 60, max: 5 }])),
        '/change-password': { window: 60, max: 5 },
        '/request-password-reset': { window: 300, max: 3 },
        '/reset-password': { window: 300, max: 5 },
        ...(remote ? { '/oauth2/authorize': { window: 60, max: 30 }, '/oauth2/token': { window: 60, max: 30 }, '/oauth2/revoke': { window: 60, max: 30 } } : {}),
      },
    },
  })
  // The account and its password must never become visible separately.
  async function insertAccount(client: Pool | PoolClient, name: string, email: string, hash: string) {
    const id = randomBytes(24).toString('base64url')
    await client.query(`WITH principal AS (
      INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false) RETURNING id
    ) INSERT INTO auth.account (id, "userId", "accountId", "providerId", password, "updatedAt")
      SELECT $4, id, id, 'credential', $5, clock_timestamp() FROM principal`,
    [id, name, email, randomBytes(24).toString('base64url'), hash])
    return id
  }

  // Keep the authority bit private. Public identity consumers receive only frozen identity data.
  type Evidence = { identity: SessionIdentityResult; administrator: boolean }
  type Entry = { cookie: string | null; key: string | null; authorization: string | null; pending?: Promise<Evidence>; machine?: Promise<ActorResult> }
  const resolutions = new WeakMap<Request, Entry>()
  function entryFor(request: Request) {
    const cookie = request.headers.get('cookie')
    const key = request.headers.get(apiKeyHeader)
    const authorization = request.headers.get('authorization')
    const prior = resolutions.get(request)
    if (prior && prior.cookie === cookie && prior.key === key && prior.authorization === authorization) return prior
    const entry: Entry = { cookie, key, authorization }
    resolutions.set(request, entry)
    return entry
  }
  const isMissingRelation = (error: unknown) => typeof error === 'object' && error !== null && ((error as { code?: string }).code === '42P01' || (error as { code?: string }).code === '3F000')
  const sessionCookie = /(?:^|;\s*)(?:__Host-|__Secure-)?tbd\.session_token=/

  async function loadEvidence(headers: Headers): Promise<Evidence> {
    const denied = (status: 'unauthenticated' | 'forbidden' | 'unavailable') => ({ identity: { status }, administrator: false })
    try {
      if (!remote) {
        const session = await browser.read(headers)
        if (!session) return denied('unauthenticated')
        if (session.status !== 'active') return denied('forbidden')
        const user = Object.freeze({ id: session.userId, name: session.name, email: session.email })
        const identity = Object.freeze({ status: 'ok' as const, sessionId: session.id, user, setCookies: Object.freeze([]) })
        return { identity, administrator: session.granted === true }
      }
      const result = await auth.api.getSession({ headers, returnHeaders: true })
      const session = result.response
      if (!session) return denied('unauthenticated')
      const live = await pool.query(`SELECT u.status,
        EXISTS (SELECT 1 FROM auth.cms_administrators a WHERE a.user_id = u.user_id) AS granted
        FROM auth.session s LEFT JOIN auth.cms_users u ON u.user_id = s."userId"
        WHERE s.id = $1 AND s."userId" = $2 AND s."expiresAt" > clock_timestamp()
          AND s."updatedAt" BETWEEN s."createdAt" AND clock_timestamp()
            AND s."updatedAt" + interval '1 hour' > clock_timestamp() AND s."createdAt" + $3 * interval '1 second' > clock_timestamp()`,
      [session.session.id, session.user.id, lifetime])
      if (!live.rowCount) return denied('unauthenticated')
      if (live.rows[0].status !== 'active') return denied('forbidden')
      const user = Object.freeze({ id: session.user.id, name: session.user.name, email: session.user.email })
      const identity = Object.freeze({ status: 'ok' as const, sessionId: session.session.id, user,
        setCookies: Object.freeze(result.headers.getSetCookie()) })
      return { identity, administrator: live.rows[0].granted === true }
    } catch (error) {
      options.logger({ level: 'error', component: 'authentication', event: 'identity.failed', code: isMissingRelation(error) ? 'AUTH_SCHEMA_MISSING' : 'AUTH_UNAVAILABLE' })
      return denied('unavailable')
    }
  }

  function evidence(request: Request): Promise<Evidence> {
    const entry = entryFor(request)
    if (entry.key !== null) return Promise.resolve({ identity: { status: 'unauthenticated' }, administrator: false })
    return entry.pending ??= loadEvidence(new Headers(request.headers)).then(result => {
      if (result.identity.status !== 'ok') delete entry.pending
      return result
    })
  }

  async function resolveHuman(request: Request): Promise<HumanActorResult> {
    const { identity, administrator } = await evidence(request)
    if (identity.status !== 'ok') return { status: identity.status }
    if (!administrator) return { status: 'forbidden' }
    const actor = registerActor<HumanActor>({
      type: 'user', id: `user:${identity.user.id}`, name: identity.user.name, email: identity.user.email, superAdmin: true, permissions: [],
    })
    actorSessions.set(actor, identity.sessionId!)
    return { status: 'ok', setCookies: identity.setCookies, actor }
  }

  /** A verified browser session plus current server-side IAM grants; never accepts caller-supplied role claims. */
  async function resolveRoleActor(request: Request): Promise<HumanActorResult> {
    if (request.headers.has(apiKeyHeader) || !options.resolveUserAccess) return { status: 'forbidden' }
    try {
      const { identity: session } = await evidence(request)
      if (session.status !== 'ok') return { status: session.status }
      const access = await options.resolveUserAccess(session.user.id)
      if (access?.status !== 'active') return { status: 'forbidden' }
      const actor = registerActor<HumanActor>({
        type: 'user', id: `user:${session.user.id}`, name: session.user.name, email: session.user.email,
        superAdmin: access.superAdmin, permissions: [...access.permissions], roles: access.roles.map(role => role.id),
      })
      actorSessions.set(actor, session.sessionId!)
      return { status: 'ok', actor, setCookies: session.setCookies }
    } catch (error) {
      options.logger({ level: 'error', component: 'authentication', event: 'role-actor.failed', code: isMissingRelation(error) ? 'AUTH_SCHEMA_MISSING' : 'AUTH_UNAVAILABLE' })
      return { status: 'unavailable' }
    }
  }

  async function resolveMachine(key: string): Promise<ActorResult> {
    if (!keyPattern.test(key)) return { status: 'unauthenticated' }
    try {
      // Official verification: hash comparison, expiry, enabled flag and the per-key rate limit. Authorization is
      // decided natively afterwards from what the key records, never from caller-supplied claims.
      const result = await auth.api.verifyApiKey({ body: { key } })
      if (!result.valid || !result.key) return { status: /rate/i.test(result.error?.code ?? '') ? 'rate-limited' : 'unauthenticated' }
      // A credential is only as durable as the administrator who issued it: an issuer whose grant was removed (or who no
      // longer exists) takes the credential with them. No independent unmanaged service identities exist in this product.
      const issuer = result.key.referenceId
      if (!issuer || !(await pool.query(`SELECT 1 FROM auth.cms_administrators a JOIN auth.cms_users u ON u.user_id = a.user_id
        WHERE a.user_id = $1 AND u.status = 'active'`, [issuer])).rowCount) return { status: 'forbidden' }
      const metadata = typeof result.key.metadata === 'string' ? safeJson(result.key.metadata) : result.key.metadata
      const scope = (metadata && typeof metadata === 'object' ? metadata : {}) as { kind?: unknown; models?: unknown; locales?: unknown; contentGrants?: unknown; fieldGrants?: unknown }
      const fieldGrants = parseSecretFieldGrants(scope.fieldGrants)
      const access: MachineAccess = { permissions: parsePermissions(result.key.permissions, availablePermissions), models: parseScope(scope.models), locales: parseScope(scope.locales),
        ...(scope.kind === 'publishable' ? { content: parseContentGrants(scope.contentGrants) } : {}),
        ...(fieldGrants !== undefined ? { fields: fieldGrants } : {}) }
      const actor: MachineActor = registerActor({ type: 'machine', kind: scope.kind === 'publishable' ? 'publishable' : 'secret', id: `key:${result.key.id}`, name: result.key.name ?? 'credential', access })
      return { status: 'ok', setCookies: [], actor }
    } catch (error) {
      options.logger({ level: 'error', component: 'authentication', event: 'credential.failed', code: isMissingRelation(error) ? 'AUTH_SCHEMA_MISSING' : 'AUTH_UNAVAILABLE' })
      return { status: 'unavailable' }
    }
  }

  async function resolveActor(request: Request): Promise<ActorResult> {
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

  const remoteMcp = remote && decisions ? createRemote({ auth, pool, decisions, secret, remote, logger: options.logger, base, registerActor }) : undefined
  async function withCredentialMutationLock<T>(id: string, operation: () => Promise<T>): Promise<T | 'busy'> {
    const client = await pool.connect()
    let releaseError: Error | undefined
    let locked = false
    try {
      const result = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(hashtextextended($1, 17291)) AS locked', [id])
      locked = result.rows[0]?.locked === true
      if (!locked) return 'busy'
      return await operation()
    } finally {
      if (locked) {
        try { await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 17291))', [id]) }
        catch (error) { releaseError = error instanceof Error ? error : new Error('Failed to release credential mutation lock.') }
      }
      client.release(releaseError)
    }
  }
  return {
    recoveryEnabled,
    otpEnabled,
    requireEmailCode,
    emailDeliveryAvailable: options.email?.deliveryAvailable === true,
    minPasswordLength,
    /** Resolves a client address from the socket unless an explicitly trusted proxy header is configured. */
    resolveClientAddress(request: Request, socketAddress: string | undefined): string | undefined {
      return clientAddress(request, socketAddress)
    },
    /** Invite-token-gated account establishment; the ordinary sign-up HTTP route remains disabled. */
    async establishInvitedAccount(input: { readonly email: string; readonly firstName: string; readonly lastName: string; readonly password: string }): Promise<string> {
      const email = input.email.trim().toLowerCase()
      const firstName = input.firstName.trim()
      const lastName = input.lastName.trim()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
          !firstName || firstName.length > 120 || /[\r\n]/.test(input.firstName) ||
          !lastName || lastName.length > 120 || /[\r\n]/.test(input.lastName) ||
          input.password.length < minPasswordLength || input.password.length > 128) {
        throw new ProvisioningError('INVALID', `Use valid names and a password of ${minPasswordLength} to 128 characters.`)
      }
      if (await blockedPassword(input.password)) throw new ProvisioningError('INVALID', chooseAnother)
      const existing = await pool.query('SELECT id FROM "user" WHERE lower(email) = $1 LIMIT 1', [email])
      if (existing.rows[0]?.id) return String(existing.rows[0].id)
      try {
        return await insertAccount(pool, `${firstName} ${lastName}`, email, await passwordCodec.hash(input.password))
      } catch {
        // A concurrent valid invitation acceptance may have created the same identity.
        const raced = await pool.query('SELECT id FROM "user" WHERE lower(email) = $1 LIMIT 1', [email])
        if (raced.rows[0]?.id) return String(raced.rows[0].id)
        options.logger({ level: 'error', component: 'authentication', event: 'invitation.account.failed', code: 'INVITATION_ACCOUNT_FAILED' })
        throw new ProvisioningError('UNAVAILABLE', 'The invited account could not be established. Retry the invitation link.')
      }
    },
    async sendInvitationEmail(input: { readonly to: string; readonly token: string; readonly expiresAt: string }): Promise<void> {
      if (!options.email?.deliveryAvailable) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Configure a delivering Email adapter before sending invitations.')
      const link = new URL(`${dashboardPath}/`, base)
      link.hash = new URLSearchParams({ invitation: input.token }).toString()
      const result = await options.email.sendTemplate({ kind: 'invitation', to: input.to, data: { url: link.toString(), expiresAt: input.expiresAt } })
      if (!result.accepted) throw new Error('Email delivery was not accepted.')
    },
    /** A single statement retires all sessions visible at deletion, including expired rows. */
    async revokeUserSessions(userId: string): Promise<void> {
      await pool.query('DELETE FROM auth.session WHERE "userId" = $1', [userId])
    },
    /** Never fetch bearer material for administrative session inventory. */
    async listUserSessions(userId: string): Promise<readonly { id: string; createdAt: string; expiresAt: string; ipAddress: string | null; userAgent: string | null }[]> {
      const { rows } = await pool.query<{
        id: string; createdAt: Date; expiresAt: Date; ipAddress: string | null; userAgent: string | null
      }>(`SELECT id, "createdAt", "expiresAt", "ipAddress", "userAgent" FROM auth.session
        WHERE "userId" = $1 AND "expiresAt" > clock_timestamp() AND "updatedAt" BETWEEN "createdAt" AND clock_timestamp()
          AND "updatedAt" + interval '1 hour' > clock_timestamp()
          AND "createdAt" + $2 * interval '1 second' > clock_timestamp()
        ORDER BY "createdAt" DESC, id LIMIT 100`, [userId, lifetime])
      return rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString() }))
    },
    /** Check ownership and consume the same row atomically. */
    async revokeUserSession(userId: string, sessionId: string): Promise<boolean> {
      const result = await pool.query('DELETE FROM auth.session WHERE "userId" = $1 AND id = $2', [userId, sessionId])
      return result.rowCount === 1
    },
    /** Personal and project-default Dashboard layouts. Humans only; the Admin API authorizes every call. */
    layouts: createLayoutPreferences(pool),
    /** Present only when Remote MCP is enabled. */
    remote: remoteMcp,
    /** Resolved once per request and cached; the browser never supplies identity or authority. */
    actor(request: Request): Promise<ActorResult> {
      const entry = entryFor(request)
      if (entry.key === null) return resolveHuman(request)
      return entry.machine ??= resolveActor(request).then(result => {
        if (result.status !== 'ok') delete entry.machine
        return Object.freeze(result)
      })
    },
    /** Checks provenance without providing a way to issue or upgrade actors. */
    isTrustedActor(actor: unknown): actor is TrustedActor {
      return typeof actor === 'object' && actor !== null && trustedActors.has(actor)
    },
    /** Returns the verified non-secret session row identity for per-session features such as editor presence. */
    sessionId(actor: unknown): string | undefined {
      if (typeof actor !== 'object' || actor === null || !trustedActors.has(actor) || (actor as TrustedActor).type !== 'user') return undefined
      return actorSessions.get(actor as HumanActor)
    },
    /** Re-checks revocation and current credential grants for an already issued identity. It cannot issue from caller data. */
    async currentActor(actor: unknown): Promise<TrustedActor | undefined> {
      if (typeof actor !== 'object' || actor === null || !trustedActors.has(actor)) return undefined
      const trusted = actor as TrustedActor
      if (trusted.type === 'user') {
        const sessionId = actorSessions.get(trusted)
        if (!sessionId) return undefined
        const userId = trusted.id.replace(/^user:/, '')
        const current = await pool.query(`SELECT 1 FROM "session" s
          JOIN auth.cms_users u ON u.user_id = s."userId" AND u.status = 'active'
          WHERE s.id = $1 AND s."userId" = $2 AND s."expiresAt" > clock_timestamp()
            AND s."updatedAt" BETWEEN s."createdAt" AND clock_timestamp()
            AND s."updatedAt" + interval '1 hour' > clock_timestamp() AND s."createdAt" + $3 * interval '1 second' > clock_timestamp()
            AND (($4::boolean AND EXISTS (SELECT 1 FROM auth.cms_administrators a WHERE a.user_id = u.user_id))
              OR (NOT $4::boolean AND NOT EXISTS (SELECT 1 FROM auth.cms_administrators a WHERE a.user_id = u.user_id)))`, [sessionId, userId, lifetime, trusted.superAdmin])
        if (!current.rowCount) return undefined
        if (!options.resolveUserAccess) return trusted.superAdmin ? trusted : undefined
        const access = await options.resolveUserAccess(userId)
        if (!access || access.status !== 'active' || access.superAdmin !== trusted.superAdmin) return undefined
        const refreshed = registerActor<HumanActor>({ ...trusted, permissions: [...access.permissions], roles: access.roles.map(role => role.id) })
        actorSessions.set(refreshed, sessionId)
        return refreshed
      }
      if (trusted.type === 'machine') {
        const keyId = trusted.id.replace(/^key:/, '')
        const { rows } = await pool.query(`SELECT k."referenceId", k.name, k.permissions, k.metadata
          FROM apikey k JOIN auth.cms_administrators a ON a.user_id = k."referenceId"
          JOIN auth.cms_users u ON u.user_id = a.user_id AND u.status = 'active'
          WHERE k.id = $1 AND k.enabled = true AND (k."expiresAt" IS NULL OR k."expiresAt" > now())`, [keyId])
        const row = rows[0]
        if (!row?.referenceId) return undefined
        const metadata = (typeof row.metadata === 'string' ? safeJson(row.metadata) : row.metadata) as { kind?: unknown; models?: unknown; locales?: unknown; contentGrants?: unknown; fieldGrants?: unknown } | undefined
        const kind = metadata?.kind === 'publishable' ? 'publishable' : 'secret'
        const fieldGrants = parseSecretFieldGrants(metadata?.fieldGrants)
        return registerActor({
          type: 'machine', kind, id: trusted.id, name: typeof row.name === 'string' ? row.name : 'credential',
          access: { permissions: parsePermissions(row.permissions, availablePermissions), models: parseScope(metadata?.models), locales: parseScope(metadata?.locales),
            ...(kind === 'publishable' ? { content: parseContentGrants(metadata?.contentGrants) } : {}),
            ...(kind !== 'publishable' && fieldGrants !== undefined ? { fields: fieldGrants } : {}) },
        })
      }
      if (!remote) return undefined
      const userId = trusted.grantedBy.replace(/^user:/, '')
      const { rows } = await pool.query(`SELECT g.permissions, g.models, g.locales, oc.name, a.user_id IS NOT NULL AS administrator
        FROM mcp_grant g
        JOIN "oauthClient" oc ON oc."clientId" = g."clientId" AND oc.disabled IS NOT TRUE
        JOIN "oauthConsent" c ON c."userId" = g."userId" AND c."clientId" = g."clientId"
        JOIN auth.cms_users u ON u.user_id = g."userId" AND u.status = 'active'
        LEFT JOIN auth.cms_administrators a ON a.user_id = g."userId"
        WHERE g."userId" = $1 AND g."clientId" = $2 LIMIT 1`, [userId, trusted.clientId])
      const row = rows[0]
      if (!row || row.administrator !== true) return undefined
      const currentPermissions = new Set(parseGrantPermissions(row.permissions))
      const permissions = trusted.access.permissions.filter((permission): permission is Permission =>
        remote.permissions.includes(permission as Permission) && currentPermissions.has(permission as Permission))
      if (!permissions.length) return undefined
      return registerActor({ type: 'delegated', id: trusted.id, name: typeof row.name === 'string' && row.name ? row.name : 'application',
        clientId: trusted.clientId, grantedBy: trusted.grantedBy,
        access: { permissions, models: intersectScope(trusted.access.models, parseScope(row.models)), locales: intersectScope(trusted.access.locales, parseScope(row.locales)) } })
    },
    /** Browser session only. The Dashboard and account endpoints never accept an API key. */
    humanActor: resolveHuman,
    async sessionIdentity(request: Request): Promise<SessionIdentityResult> {
      return (await evidence(request)).identity
    },
    roleActor: resolveRoleActor,
    /** Forwards an allow-listed Better Auth request. The client address header is always set by the server. */
    async handle(request: Request, socketAddress: string | undefined): Promise<Response> {
      const path = new URL(request.url).pathname.replace(/^\/api\/auth/, '') || '/'
      const route = `${request.method} ${path}`
      if (!allowedRoutes.has(route) && !(recoveryEnabled && recoveryRoutes.has(route)) && !(otpEnabled && otpRoutes.has(route)) && !(requireEmailCode && route === 'POST /email-otp/send-verification-otp') && !(remote && remoteRoutes.has(route))) {
        return Response.json({ error: { code: 'NOT_FOUND', message: 'This authentication route is not available.' } }, { status: 404 })
      }
      const headers = new Headers(request.headers)
      headers.delete('x-tbd-client-ip')
      const address = clientAddress(request, socketAddress)
      if (address) headers.set('x-tbd-client-ip', address)
      if (path === '/reset-password' && new URL(request.url).search) {
        return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
      }
      if (!remote) return browser.handle(request, path, address)
      // A public client cannot authenticate itself. Require a new decision even
      // when the provider remembers an earlier grant for these scopes.
      if (route === 'GET /oauth2/authorize') {
        const url = new URL(request.url)
        const prompts = url.searchParams.getAll('prompt')
        if (prompts.length > 1 || prompts[0]?.split(' ').includes('none')) {
          return Response.json({ error: 'interaction_required' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
        }
        const requested = new Set(prompts[0]?.split(' ').filter(Boolean))
        requested.add('consent')
        url.searchParams.set('prompt', [...requested].join(' '))
        request = new Request(url, { headers, signal: request.signal })
      }
      const response = await auth.handler(new Request(request, { headers }))
      response.headers.set('Cache-Control', 'no-store')
      return response
    },
    /** Evidence for diagnostics and readiness. It never exposes users, sessions or secrets. */
    async status(): Promise<{ schema: 'available' | 'incompatible' | 'unavailable'; superAdmin: 'provisioned' | 'unprovisioned' | 'unknown' }> {
      try {
        // A single snapshot verifies SELECT access to every required table, even when empty.
        const result = await pool.query(`SELECT
          EXISTS (SELECT 1 FROM "user"), EXISTS (SELECT 1 FROM "session"),
          EXISTS (SELECT 1 FROM "account"), EXISTS (SELECT 1 FROM "verification"),
          EXISTS (SELECT 1 FROM rate_limit),
          ${remote ? `EXISTS (SELECT 1 FROM "oauthClient"), EXISTS (SELECT 1 FROM "oauthConsent"),
            EXISTS (SELECT 1 FROM mcp_grant), EXISTS (SELECT 1 FROM jwks),` : ''}
          EXISTS (SELECT 1 FROM auth.cms_administrators) AS provisioned`)
        return { schema: 'available', superAdmin: result.rows[0].provisioned ? 'provisioned' : 'unprovisioned' }
      } catch (error) { return { schema: isMissingRelation(error) || (error as { code?: string })?.code === '42703' ? 'incompatible' : 'unavailable', superAdmin: 'unknown' } }
    },
    async hasSuperAdmin(): Promise<boolean> {
      try { return Boolean((await pool.query('SELECT 1 FROM auth.cms_administrators LIMIT 1')).rowCount) }
      catch (error) { throw new ProvisioningError('UNAVAILABLE', isMissingRelation(error) ? 'The authentication schema is not migrated. Apply the migrations first.' : 'Authentication storage is unavailable.') }
    },
    /**
     * Creates the Super Admin. `beforeAccount` runs under the same lock and may initialize the project
     * first. Steps commit separately, so this is recoverable, not atomic: a failure after the user exists but
     * before the grant leaves an orphan user with no access, and a retry with the same email replaces it.
     * Only one Super Admin can ever exist (guarded by a lock and a unique index).
     */
    async provisionSuperAdmin(input: Provisioning, beforeAccount?: () => Promise<void>): Promise<void> {
      const name = input.name.trim()
      const email = input.email.trim().toLowerCase()
      if (!name || name.length > 120) throw new ProvisioningError('INVALID', 'Enter a name of up to 120 characters.')
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new ProvisioningError('INVALID', 'Enter a valid email address.')
      if (input.password.length < minPasswordLength || input.password.length > 128) throw new ProvisioningError('INVALID', `Use a password of ${minPasswordLength} to 128 characters.`)
      if (await blockedPassword(input.password)) throw new ProvisioningError('INVALID', chooseAnother)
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
        if ((await client.query('SELECT 1 FROM auth.cms_administrators LIMIT 1')).rowCount) throw new ProvisioningError('ALREADY_PROVISIONED', 'A Super Admin already exists. The setup credential no longer provisions accounts.')
        try { await beforeAccount?.() }
        catch (error) {
          if (error instanceof ProvisioningError) throw error
          options.logger({ level: 'error', component: 'authentication', event: 'provisioning.failed', code: 'PROJECT_INITIALIZATION_FAILED' })
          throw new ProvisioningError('UNAVAILABLE', 'Project initialization failed. Check project settings and model migrations before retrying setup.')
        }
        const hash = await passwordCodec.hash(input.password)
        await client.query('BEGIN')
        try {
          const userId = await insertAccount(client, name, email, hash)
          await client.query('INSERT INTO auth.cms_administrators (user_id, origin) VALUES ($1, $2)', [userId, 'first-administrator'])
          await client.query(`INSERT INTO auth.cms_users (user_id, first_name, last_name)
            VALUES ($1, $2, '') ON CONFLICT (user_id) DO NOTHING`, [userId, name.trim().slice(0, 120)])
          await client.query('COMMIT')
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        }
      } catch (error) {
        if (error instanceof ProvisioningError) throw error
        options.logger({ level: 'error', component: 'authentication', event: 'provisioning.failed', code: isMissingRelation(error) ? 'AUTH_SCHEMA_MISSING' : 'PROVISIONING_FAILED' })
        throw new ProvisioningError('UNAVAILABLE', isMissingRelation(error) ? 'The authentication schema is not migrated. Apply the migrations first.' : 'The Super Admin could not be created. Retry with the same setup credential.')
      } finally {
        try { if (locked) await client.query('SELECT pg_advisory_unlock($1)', [provisioningLock]) } finally { client.release() }
      }
    },
    /**
     * Issues a machine credential. The issuer owns the record (so deleting the issuer deletes it) but the credential
     * acts only as itself. The complete secret is returned here once; only its hash is stored.
     */
    async createCredential(issuerUserId: string, input: CredentialInput): Promise<{ readonly id: string; readonly secret: string }> {
      const kind = input.kind ?? 'secret'
      const name = input.name.trim()
      if (!name || name.length > 32) throw new RangeError('Name the credential with 1 to 32 characters.')
      if (input.expiresInDays !== null && (!Number.isInteger(input.expiresInDays) || input.expiresInDays < 1 || input.expiresInDays > 365)) throw new RangeError('A credential expires in 1 to 365 days, or never.')
      if (!input.permissions.length || input.permissions.some(permission => !availablePermissions.has(permission)) || new Set(input.permissions).size !== input.permissions.length) throw new RangeError('Grant only registered, unique permissions.')
      if (input.permissions.includes('content:draft') && !input.permissions.includes('content:read')) throw new RangeError('Draft Content API access also requires Content API reads.')
      const scope = (value: '*' | readonly string[]) => value === '*' || (Array.isArray(value) && value.length > 0 && value.length <= 100)
      if (!scope(input.models) || !scope(input.locales)) throw new RangeError('Name the permitted models and locales, or use all.')
      if (kind === 'publishable' && input.permissions.some(permission => permission !== 'content:read' && permission !== 'redirects:resolve')) throw new RangeError('Publishable keys may only grant Content API reads and redirect lookup.')
      if (kind === 'publishable' && (!input.contentGrants?.length || !input.permissions.includes('content:read'))) throw new RangeError('Publishable keys require explicit model, field and query grants.')
      if (kind === 'secret' && input.contentGrants !== undefined) throw new RangeError('Content API field grants belong to Publishable Keys.')
      if (kind === 'publishable' && input.fieldGrants !== undefined) throw new RangeError('Secret field grants belong to Secret Keys.')
      if (kind === 'secret' && input.fieldGrants === undefined) throw new RangeError('Secret Keys require an explicit field permission matrix.')
      const existing = await pool.query('SELECT count(*)::int AS count FROM apikey WHERE enabled = true AND ("expiresAt" IS NULL OR "expiresAt" > now())')
      if (Number(existing.rows[0]?.count) >= 200) throw new RangeError('Too many active credentials. Revoke unused keys first.')
      const grants: Record<string, string[]> = {}
      for (const permission of input.permissions) { const [resource, action] = permission.split(':') as [string, string]; (grants[resource] ??= []).push(action) }
      const created = await auth.api.createApiKey({ body: { name, ...(input.expiresInDays === null ? {} : { expiresIn: input.expiresInDays * 86_400 }),
        prefix: kind === 'publishable' ? 'pk_' : 'sk_', permissions: grants,
        metadata: { kind, models: input.models, locales: input.locales, ...(input.contentGrants ? { contentGrants: input.contentGrants } : {}), ...(input.fieldGrants ? { fieldGrants: input.fieldGrants } : {}) }, userId: issuerUserId } })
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
        const metadata = (typeof row.metadata === 'string' ? safeJson(row.metadata) : row.metadata) as { kind?: unknown; models?: unknown; locales?: unknown; contentGrants?: unknown; fieldGrants?: unknown } | undefined
        const expiresAt = row.expiresAt instanceof Date ? row.expiresAt : null
        return {
          id: String(row.id), kind: metadata?.kind === 'publishable' ? 'publishable' : 'secret', name: typeof row.name === 'string' ? row.name : 'credential', prefix: typeof row.start === 'string' ? row.start : null,
          status: row.enabled === false ? 'revoked' : expiresAt && expiresAt.getTime() <= now ? 'expired' : 'active',
          createdAt: (row.createdAt as Date).toISOString(), expiresAt: expiresAt?.toISOString() ?? null, lastUsedAt: row.lastRequest instanceof Date ? row.lastRequest.toISOString() : null,
          issuer: row.issuerId ? { id: String(row.issuerId), name: String(row.issuerName), email: String(row.issuerEmail) } : null,
          permissions: parsePermissions(row.permissions, availablePermissions), models: parseScope(metadata?.models), locales: parseScope(metadata?.locales),
          ...(metadata?.kind === 'publishable' ? { contentGrants: parseContentGrants(metadata.contentGrants) } : {}),
          ...(metadata?.kind !== 'publishable' && parseSecretFieldGrants(metadata?.fieldGrants) !== undefined ? { fieldGrants: parseSecretFieldGrants(metadata?.fieldGrants)! } : {}),
        }
      })
    },
    /** Disables a credential. Verification fails from the next request; work already authorized is not cancelled. */
    async revokeCredential(id: string): Promise<boolean | 'busy'> {
      return withCredentialMutationLock(id, async () => {
        const found = await pool.query('SELECT "referenceId" FROM apikey WHERE id = $1', [id])
        const owner = found.rows[0]?.referenceId as string | undefined
        if (!owner) return false
        await auth.api.updateApiKey({ body: { keyId: id, userId: owner, enabled: false } })
        options.logger({ level: 'info', component: 'authentication', event: 'credential.revoked', credentialId: id })
        return true
      })
    },
    async updateCredential(id: string, input: Omit<CredentialInput, 'kind'>): Promise<boolean | 'busy'> {
      return withCredentialMutationLock(id, async () => {
        const { rows } = await pool.query('SELECT "referenceId", metadata, enabled, "expiresAt" FROM apikey WHERE id = $1', [id])
        const row = rows[0]
        const owner = row?.referenceId as string | undefined
        if (!owner) return false
        const expiresAt = row.expiresAt instanceof Date ? row.expiresAt : row.expiresAt ? new Date(String(row.expiresAt)) : null
        if (row.enabled === false || expiresAt && expiresAt.getTime() <= Date.now()) return false
        const metadata = (typeof row.metadata === 'string' ? safeJson(row.metadata) : row.metadata) as { kind?: unknown } | undefined
        const kind = metadata?.kind === 'publishable' ? 'publishable' : 'secret'
        const name = input.name.trim()
        if (!name || name.length > 32 || input.expiresInDays !== null && (!Number.isInteger(input.expiresInDays) || input.expiresInDays < 1 || input.expiresInDays > 365)) throw new RangeError('Use a name and a valid expiry from 1 to 365 days, or never.')
        if (!input.permissions.length || input.permissions.some(permission => !availablePermissions.has(permission)) || new Set(input.permissions).size !== input.permissions.length) throw new RangeError('Grant only registered, unique permissions.')
        if (input.permissions.includes('content:draft') && !input.permissions.includes('content:read')) throw new RangeError('Draft Content API access also requires Content API reads.')
        if (kind === 'publishable' && input.permissions.some(permission => permission !== 'content:read' && permission !== 'redirects:resolve')) throw new RangeError('Publishable keys may only grant Content API reads and redirect lookup.')
        if (kind === 'publishable' && (!input.contentGrants?.length || !input.permissions.includes('content:read'))) throw new RangeError('Publishable keys require explicit model, field and query grants.')
        if (kind === 'secret' && input.contentGrants !== undefined) throw new RangeError('Content API field grants belong to Publishable Keys.')
        if (kind === 'publishable' && input.fieldGrants !== undefined) throw new RangeError('Secret field grants belong to Secret Keys.')
        const scope = (value: '*' | readonly string[]) => value === '*' || Array.isArray(value) && value.length > 0 && value.length <= 100
        if (!scope(input.models) || !scope(input.locales)) throw new RangeError('Name the permitted models and locales, or use all.')
        const grants: Record<string, string[]> = {}
        for (const permission of input.permissions) { const [resource, action] = permission.split(':') as [string, string]; (grants[resource] ??= []).push(action) }
        await auth.api.updateApiKey({ body: { keyId: id, userId: owner, name, expiresIn: input.expiresInDays === null ? null : input.expiresInDays * 86_400,
          permissions: grants, metadata: { ...((metadata && typeof metadata === 'object') ? metadata : {}), kind, models: input.models, locales: input.locales,
            ...(input.contentGrants ? { contentGrants: input.contentGrants } : {}), ...(input.fieldGrants ? { fieldGrants: input.fieldGrants } : {}) } } })
        return true
      })
    },
    async rotateCredential(id: string): Promise<{ readonly id: string; readonly secret: string } | undefined | 'busy'> {
      return withCredentialMutationLock(id, async () => {
        const { rows } = await pool.query('SELECT "referenceId", name, "expiresAt", permissions, metadata FROM apikey WHERE id = $1 AND enabled = true', [id])
        const row = rows[0]
        if (!row?.referenceId) return undefined
        const metadata = (typeof row.metadata === 'string' ? safeJson(row.metadata) : row.metadata) as { kind?: unknown; models?: unknown; locales?: unknown; contentGrants?: unknown; fieldGrants?: unknown } | undefined
        const expiresAt = row.expiresAt instanceof Date ? row.expiresAt : row.expiresAt ? new Date(String(row.expiresAt)) : null
        if (expiresAt && expiresAt.getTime() <= Date.now()) return undefined
        const expirySeconds = expiresAt ? Math.floor((expiresAt.getTime() - Date.now()) / 1000) : null
        if (expirySeconds !== null && expirySeconds < 1) return undefined
        const grants = parsePermissions(row.permissions, availablePermissions)
        const kind = metadata?.kind === 'publishable' ? 'publishable' : 'secret'
        const replacementPermissions: Record<string, string[]> = {}
        for (const permission of grants) { const [resource, action] = permission.split(':') as [string, string]; (replacementPermissions[resource] ??= []).push(action) }
        const replacement = await auth.api.createApiKey({ body: { name: typeof row.name === 'string' ? row.name : 'rotated key',
          ...(expirySeconds === null ? {} : { expiresIn: expirySeconds }), prefix: kind === 'publishable' ? 'pk_' : 'sk_', permissions: replacementPermissions,
          metadata: { ...((metadata && typeof metadata === 'object') ? metadata : {}), kind }, userId: String(row.referenceId) } })
        const created = { id: replacement.id, secret: replacement.key }
        try {
          const updated = await pool.query('UPDATE apikey SET enabled = false WHERE id = $1 AND enabled = true', [id])
          if (updated.rowCount !== 1) throw new Error('The previous key could not be revoked.')
        } catch (error) {
          // The replacement has not been issued. A failed UPDATE may also reject disabling it.
          await pool.query('DELETE FROM apikey WHERE id = $1 AND "referenceId" = $2', [created.id, row.referenceId])
          throw error
        }
        options.logger({ level: 'info', component: 'authentication', event: 'credential.revoked', credentialId: id })
        return created
      })
    },
    /** Trusted-operator password reset: authority is shell access to the database and server secret. Revokes all sessions. */
    async operatorResetPassword(email: string, password: string): Promise<void> {
      if (password.length < minPasswordLength || password.length > 128) throw new Error(`Use a password of ${minPasswordLength} to 128 characters.`)
      if (await blockedPassword(password)) throw new ProvisioningError('INVALID', chooseAnother)
      const account = await pool.query<{ id: string; email: string }>(
        'SELECT id, email FROM auth."user" WHERE email = $1', [email.trim().toLowerCase()])
      const found = account.rows[0]
      if (!found) throw new Error('No such user.')
      const userId = found.id
      const hash = await passwordCodec.hash(password)
      if (authorizeRecovery) {
        let approved = false
        try { approved = await authorizeRecovery({ userId, email: found.email }) }
        catch { /* Do not expose proofing service errors or proof material to the CLI. */ }
        if (approved !== true) throw new Error('Operator recovery requires fresh identity proof for this account.')
      }
      // Never hold a connection during proofing. Recheck the approved account under lock.
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const locked = await client.query('SELECT id FROM auth."user" WHERE id = $1 AND email = $2 FOR UPDATE', [userId, found.email])
        if (locked.rowCount !== 1) throw new Error('Recovery account changed.')
        const updated = await client.query(`UPDATE auth.account SET password = $2, "updatedAt" = clock_timestamp()
          WHERE "userId" = $1 AND "providerId" = 'credential'`, [userId, hash])
        if (updated.rowCount === 0) {
          await client.query(`INSERT INTO auth.account (id, "userId", "accountId", "providerId", password, "updatedAt")
            VALUES ($1, $2, $2, 'credential', $3, clock_timestamp())`, [randomBytes(24).toString('hex'), userId, hash])
        } else if (updated.rowCount !== 1) throw new Error('Ambiguous recovery account.')
        await client.query(`DELETE FROM auth.verification WHERE (identifier LIKE 'reset-password:%' AND value = $1)
          OR identifier IN ($2, $3, 'recovery:' || $1, 'mailbox:' || $1)`, [userId, `sign-in-otp-${found.email}`, `email-verification-otp-${found.email}`])
        await client.query('DELETE FROM auth.session WHERE "userId" = $1', [userId])
        await client.query('COMMIT')
      } catch {
        await client.query('ROLLBACK')
        throw new Error('Account recovery could not be confirmed. Reconcile the account before retrying.')
      } finally { client.release() }
    },
    async close(): Promise<void> { await Promise.all([pool.end(), decisions?.end()]) },
  }
}

export type Authentication = ReturnType<typeof createAuthentication>
/** What the HTTP layer needs. A fixture harness may supply its own; the server always passes the real one. */
export type AdminAuthentication = Pick<Authentication, 'remote' | 'layouts' | 'actor' | 'isTrustedActor' | 'currentActor' | 'sessionId' | 'humanActor' | 'listCredentials' | 'createCredential' | 'updateCredential' | 'rotateCredential' | 'revokeCredential' | 'handle' | 'status' | 'recoveryEnabled' | 'otpEnabled' | 'minPasswordLength' | 'provisionSuperAdmin' | 'establishInvitedAccount' | 'revokeUserSessions' | 'listUserSessions' | 'revokeUserSession' | 'resolveClientAddress'> & Partial<Pick<Authentication, 'requireEmailCode' | 'sessionIdentity' | 'roleActor' | 'emailDeliveryAvailable' | 'sendInvitationEmail'>>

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

interface ValidatedRemote {
  readonly resource: string
  readonly url: URL
  readonly permissions: readonly Permission[]
  readonly accessTokenSeconds: number
  readonly refreshTokenDays: number
}

/** Fail closed: Remote MCP is only enabled with a canonical resource on this server's origin and a sound policy. */
function validateRemote(remote: RemoteMcpOptions, base: URL, production: boolean): ValidatedRemote {
  let url: URL
  try { url = new URL(remote.resource) } catch { throw new Error('Remote MCP requires an absolute resource URL.') }
  if (url.origin !== base.origin) throw new Error('The Remote MCP resource must be on the same origin as the authentication base URL.')
  if (url.pathname === '/' || url.search || url.hash || url.username || url.password) throw new Error('The Remote MCP resource must be a path such as /mcp, without query, fragment or credentials.')
  if (production && url.protocol !== 'https:') throw new Error('Production Remote MCP requires an https resource.')
  const permissions = remote.permissions ?? knownPermissions.filter(permission => permission !== 'configuration:write')
  if (!permissions.length || new Set(permissions).size !== permissions.length || permissions.some(permission => !isPermission(permission))) throw new Error('Remote MCP permissions must be a non-empty list of known, unique permissions.')
  const accessTokenSeconds = remote.accessTokenSeconds ?? 900
  const refreshTokenDays = remote.refreshTokenDays ?? 14
  if (!Number.isInteger(accessTokenSeconds) || accessTokenSeconds < 60 || accessTokenSeconds > 3600) throw new Error('Remote MCP access tokens last 60 to 3600 seconds.')
  if (!Number.isInteger(refreshTokenDays) || refreshTokenDays < 1 || refreshTokenDays > 90) throw new Error('Remote MCP refresh tokens last 1 to 90 days.')
  return { resource: url.href, url, permissions, accessTokenSeconds, refreshTokenDays }
}

/**
 * Better Auth's official JWT and MCP (OAuth provider) plugins. Client registration is administrator-only through
 * the application authentication setup below: anonymous dynamic registration and Client ID Metadata Documents stay disabled (a safe
 * metadata transport is not established on Bun), so no discovery document advertises them. Session JWTs and ID tokens
 * are not issued for this purpose: the `/token` route is disabled and `openid` is not offered.
 */
function remotePlugins(remote: ValidatedRemote | undefined, dashboardPath: string, pool: Pool): never[] {
  if (!remote) return []
  const administrator = async (userId: string | undefined) => userId !== undefined && Boolean((await pool.query(`SELECT 1 FROM auth.cms_administrators a JOIN auth.cms_users u ON u.user_id = a.user_id
    WHERE a.user_id = $1 AND u.status = 'active'`, [userId])).rowCount)
  return [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      resource: remote.resource,
      loginPage: `${dashboardPath}/`,
      consentPage: `${dashboardPath}/oauth/consent`,
      scopes: [...remote.permissions, 'offline_access'],
      grantTypes: ['authorization_code', 'refresh_token'],
      accessTokenExpiresIn: remote.accessTokenSeconds,
      refreshTokenExpiresIn: remote.refreshTokenDays * 86_400,
      // Strict rotation: a refresh token used twice is rejected, so a leaked one cannot be replayed silently.
      refreshTokenReuseInterval: 0,
      codeExpiresIn: 60,
      // The only resource is the MCP endpoint, so per-client resource links add nothing.
      enforcePerClientResources: false,
      allowDynamicClientRegistration: false,
      allowUnauthenticatedClientRegistration: false,
      clientPrivileges: ({ user }) => administrator(user?.id),
      resourcePrivileges: () => false,
    }),
  ] as never[]
}

interface RemoteApi {
  oauth2Consent(input: { headers: Headers; body: { accept: boolean; scope?: string; oauth_query: string } }): Promise<{ url?: string }>
  createOAuthClient(input: { headers: Headers; body: Record<string, unknown> }): Promise<{ client_id: string }>
}
type RemoteAuth = Parameters<typeof requireMcpAuth>[0] & { handler(request: Request): Promise<Response>; api: RemoteApi }

const mcpLimiter = attemptLimiter(600, 60_000)

function createRemote(context: { auth: unknown; pool: Pool; decisions: Pool; secret: string; remote: ValidatedRemote; logger: Logger; base: URL; registerActor<T extends TrustedActor>(actor: T): T }) {
  const { pool, remote, secret, logger } = context
  const auth = context.auth as RemoteAuth
  const resourcePath = remote.url.pathname.replace(/\/$/, '')
  const protectedResourcePath = `/.well-known/oauth-protected-resource${resourcePath}`
  const metadataUrl = `${remote.url.origin}${protectedResourcePath}`
  // Authorization server issuer is the Better Auth base (origin plus /api/auth): its metadata sits at the path-inserted URL.
  const authorizationServerPath = '/.well-known/oauth-authorization-server/api/auth'
  const jsonRpcError = (status: number, message: string, headers: Record<string, string> = {}) => Response.json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }, { status, headers: { 'cache-control': 'no-store', ...headers } })

  async function resolveGrant(claims: { sub?: unknown; azp?: unknown; scope?: unknown }): Promise<{ status: 'ok'; actor: DelegatedActor } | { status: 'revoked' } | { status: 'forbidden' } | { status: 'unavailable' }> {
    const userId = typeof claims.sub === 'string' ? claims.sub : undefined
    const clientId = typeof claims.azp === 'string' ? claims.azp : undefined
    if (!userId || !clientId) return { status: 'revoked' }
    try {
      // The token proves who and which client; this row decides what is still allowed, right now. Each condition is
      // independently revocable: the grant, the consent, the application and the administrator's own authority.
        const { rows } = await pool.query(`SELECT g.permissions, g.models, g.locales, oc.name, a.user_id IS NOT NULL AS administrator
        FROM mcp_grant g
        JOIN "oauthClient" oc ON oc."clientId" = g."clientId" AND oc.disabled IS NOT TRUE
        JOIN "oauthConsent" c ON c."userId" = g."userId" AND c."clientId" = g."clientId"
        JOIN auth.cms_users u ON u.user_id = g."userId" AND u.status = 'active'
        LEFT JOIN auth.cms_administrators a ON a.user_id = g."userId"
        WHERE g."userId" = $1 AND g."clientId" = $2 LIMIT 1`, [userId, clientId])
      const row = rows[0]
      if (!row) return { status: 'revoked' }
      if (row.administrator !== true) return { status: 'forbidden' }
      const tokenScopes = new Set(typeof claims.scope === 'string' ? claims.scope.split(' ') : Array.isArray(claims.scope) ? claims.scope.filter((item): item is string => typeof item === 'string') : [])
      const granted = parseGrantPermissions(row.permissions)
      // verified token scopes ∩ persisted grant ∩ installation policy; the administrator check above is the fourth bound.
      const permissions = granted.filter(permission => tokenScopes.has(permission) && remote.permissions.includes(permission))
      if (!permissions.length) return { status: 'forbidden' }
      return { status: 'ok', actor: context.registerActor({ type: 'delegated', id: `grant:${clientId}:${userId}`, name: typeof row.name === 'string' && row.name ? row.name : 'application', clientId, grantedBy: `user:${userId}`, access: { permissions, models: parseScope(row.models), locales: parseScope(row.locales) } }) }
    } catch (error) {
      logger({ level: 'error', component: 'authentication', event: 'grant.failed', code: isMissingRelationError(error) ? 'AUTH_SCHEMA_MISSING' : 'AUTH_UNAVAILABLE' })
      return { status: 'unavailable' }
    }
  }

  async function describe(oauthQuery: string): Promise<AuthorizationRequest | undefined> {
    if (oauthQuery.length > 8192 || !(await verifyOAuthQueryParams(oauthQuery, secret))) return undefined
    const query = new URLSearchParams(oauthQuery)
    const clientId = query.get('client_id')
    if (!clientId) return undefined
    const client = (await pool.query('SELECT name, "redirectUris", disabled FROM "oauthClient" WHERE "clientId" = $1', [clientId])).rows[0]
    if (!client || client.disabled === true) return undefined
    const scopes = (query.get('scope') ?? '').split(/\s+/).filter(Boolean)
    const hosts = new Set<string>()
    for (const uri of Array.isArray(client.redirectUris) ? client.redirectUris : []) { try { hosts.add(new URL(String(uri)).host) } catch { /* the registration is validated; ignore a malformed historical value */ } }
    const resources = query.getAll('resource')
    return {
      clientId, clientName: typeof client.name === 'string' && client.name ? client.name : 'Unnamed application', redirectHosts: [...hosts],
      requested: scopes.filter((scope): scope is Permission => isPermission(scope) && remote.permissions.includes(scope)),
      offlineAccess: scopes.includes('offline_access'),
      resourceMatches: resources.length === 1 && resources[0] === remote.resource,
      available: remote.permissions,
    }
  }

  const loopback = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
  const asApplication = (rows: readonly Record<string, unknown>[]): ManagementApplication[] => {
    const byId = new Map<string, { id: string; name: string; redirectUris: string[]; registeredAt: string; grants: ManagementApplication['grants'][number][] }>()
    for (const row of rows) {
      const id = String(row.id)
      let application = byId.get(id)
      if (!application) {
        application = { id, name: typeof row.name === 'string' && row.name ? row.name : 'Unnamed application', redirectUris: Array.isArray(row.redirectUris) ? row.redirectUris.map(String) : [], registeredAt: (row.registeredAt as Date).toISOString(), grants: [] }
        byId.set(id, application)
      }
      if (row.userId) application.grants.push({ administrator: { id: String(row.userId), name: String(row.userName), email: String(row.userEmail) }, permissions: parseGrantPermissions(row.permissions), models: parseScope(row.models), locales: parseScope(row.locales), offlineAccess: row.offlineAccess === true, grantedAt: (row.grantedAt as Date).toISOString() })
    }
    return [...byId.values()]
  }
  const applicationQuery = `SELECT oc."clientId" AS id, oc.name, oc."redirectUris", oc."createdAt" AS "registeredAt",
      g."userId", g.permissions, g.models, g.locales, g."offlineAccess", g."createdAt" AS "grantedAt", u.name AS "userName", u.email AS "userEmail"
    FROM "oauthClient" oc
    LEFT JOIN mcp_grant g ON g."clientId" = oc."clientId" AND EXISTS (SELECT 1 FROM "oauthConsent" c WHERE c."userId" = g."userId" AND c."clientId" = g."clientId")
    LEFT JOIN "user" u ON u.id = g."userId"`

  return {
    resource: remote.resource,
    permissions: remote.permissions,
    /** Absolute paths of the two discovery documents the application server must expose at the root. */
    discoveryPaths: [protectedResourcePath, authorizationServerPath] as const,
    /** Serves only the two discovery documents, through the provider. Everything else is refused. */
    async discovery(request: Request): Promise<Response> {
      const path = new URL(request.url).pathname
      if ((request.method !== 'GET' && request.method !== 'HEAD') || (path !== protectedResourcePath && path !== authorizationServerPath)) return new Response(null, { status: 404 })
      return auth.handler(request)
    },
    /**
     * Verifies the bearer access token with Better Auth (signature, issuer, audience = this resource, expiry, authorized
     * party) and then resolves the live grant. The handler receives a delegated actor only after both succeed. A browser
     * session or an API key is never accepted here.
     */
    async protect(request: Request, handler: (actor: DelegatedActor) => Promise<Response>): Promise<Response> {
      const verified = requireMcpAuth(auth, async (_request, claims) => {
        const resolved = await resolveGrant(claims)
        if (resolved.status === 'revoked') return jsonRpcError(401, 'The authorization was revoked. Authorize the application again.', { 'www-authenticate': `Bearer error="invalid_token", error_description="The authorization is no longer valid", resource_metadata="${metadataUrl}"` })
        if (resolved.status === 'forbidden') return jsonRpcError(403, 'The grant no longer allows access.')
        if (resolved.status === 'unavailable') return jsonRpcError(503, 'Authorization is unavailable.')
        if (!mcpLimiter(resolved.actor.id)) return jsonRpcError(429, 'The application exceeded its rate limit.', { 'retry-after': '60' })
        return handler(resolved.actor)
      }, { resource: remote.resource, challengeScopes: ['schema:read', 'documents:read'] })
      return verified(request)
    },
    /** The facts of a signed authorization request, or undefined when the signature, expiry or client is not valid. */
    describeAuthorization: describe,
    /**
     * Stage the bounds before local provider consent, but expose them to existing tokens only after success.
     * The provider revalidates the signed request and issues the
     * authorization code only for the scopes passed here, which are the intersection of what was requested, what the
     * administrator selected and what this installation allows.
     */
    async decideAuthorization(headers: Headers, administrator: HumanActor, input: ConsentInput): Promise<{ readonly url: string }> {
      const request = await describe(input.oauthQuery)
      if (!request) throw new ConsentError('INVALID_REQUEST', 'This authorization request is no longer valid. Start again from the application.')
      if (!input.accept) {
        const denied = await auth.api.oauth2Consent({ headers, body: { accept: false, oauth_query: input.oauthQuery } })
        if (!denied.url) throw new ConsentError('INVALID_REQUEST', 'The application could not be notified.')
        return { url: denied.url }
      }
      if (!request.resourceMatches) throw new ConsentError('INVALID_REQUEST', 'This request does not target this MCP server.')
      const granted = [...new Set(input.permissions)].filter(permission => request.requested.includes(permission))
      if (!granted.length) throw new ConsentError('NOTHING_GRANTED', 'Select at least one requested permission.')
      const offlineAccess = input.offlineAccess && request.offlineAccess
      const userId = administrator.id.replace(/^user:/, '')
      const client = await context.decisions.connect()
      const pair = [userId, request.clientId]
      const key = [JSON.stringify(pair)]
      let locked = false
      try {
        const lock = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(hashtextextended($1, 17292)) AS locked', key)
        locked = lock.rows[0]?.locked === true
        if (!locked) throw new ConsentError('INVALID_REQUEST', 'Another decision for this application is in progress.')
        const previous = (await client.query('SELECT permissions, models, locales, "offlineAccess" FROM mcp_grant WHERE "userId" = $1 AND "clientId" = $2', pair)).rows[0]
        const save = (permissions: unknown, models: unknown, locales: unknown, offline: boolean) => client.query(
          `INSERT INTO mcp_grant ("userId", "clientId", permissions, models, locales, "offlineAccess") VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6)
           ON CONFLICT ("userId", "clientId") DO UPDATE SET permissions = EXCLUDED.permissions, models = EXCLUDED.models, locales = EXCLUDED.locales, "offlineAccess" = EXCLUDED."offlineAccess", "updatedAt" = clock_timestamp()`,
          [...pair, JSON.stringify(permissions), JSON.stringify(models), JSON.stringify(locales), offline])
        // The provider commits independently. Keep only the intersection durable across a crash or lost response.
        const consentVersion = async () => (await client.query(
          'SELECT id, xmin::text AS version FROM "oauthConsent" WHERE "userId" = $1 AND "clientId" = $2 ORDER BY id', pair)).rows
        const before = previous && await consentVersion()
        if (previous) {
          const prior = parseGrantPermissions(previous.permissions)
          await save(granted.filter(permission => prior.includes(permission)), intersectScope(parseScope(previous.models), input.models),
            intersectScope(parseScope(previous.locales), input.locales), previous.offlineAccess && offlineAccess)
        }
        let accepted
        try {
          accepted = await auth.api.oauth2Consent({ headers, body: { accept: true, scope: [...granted, ...(offlineAccess ? ['offline_access'] : [])].join(' '), oauth_query: input.oauthQuery } })
          if (!accepted.url) throw new ConsentError('INVALID_REQUEST', 'The authorization could not be completed.')
        } catch (error) {
          if (previous && JSON.stringify(before) === JSON.stringify(await consentVersion())) {
            await save(previous.permissions, previous.models, previous.locales, previous.offlineAccess)
          }
          throw error
        }
        await save(granted, input.models, input.locales, offlineAccess)
        logger({ level: 'info', component: 'authentication', event: 'grant.created', clientId: request.clientId })
        return { url: accepted.url }
      } finally {
        let released = false
        try {
          if (locked) await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 17292))', key)
          released = true
        } finally { client.release(!released) }
      }
    },
    async listApplications(): Promise<readonly ManagementApplication[]> {
      return asApplication((await pool.query(`${applicationQuery} ORDER BY oc."createdAt" DESC, g."createdAt" LIMIT 500`)).rows)
    },
    /** A public client (PKCE, no secret) created by an administrator. Registration confers no access: consent still decides. */
    async registerApplication(headers: Headers, input: ManagementApplicationRegisterInput): Promise<ManagementApplication> {
      const name = input.name.trim()
      if (!name || name.length > 64) throw new RangeError('Name the application with 1 to 64 characters.')
      if (!input.redirectUris.length || input.redirectUris.length > 5) throw new RangeError('Register 1 to 5 redirect URIs.')
      let native = false
      for (const value of input.redirectUris) {
        let uri: URL
        try { uri = new URL(value) } catch { throw new RangeError('Redirect URIs must be absolute URLs.') }
        // Better Auth accepts HTTP loopback callbacks only for native public clients.
        if (uri.protocol === 'http:') native = true
        if (uri.hash || uri.username || uri.password || !(uri.protocol === 'https:' || (uri.protocol === 'http:' && loopback(uri.hostname)))) throw new RangeError('Redirect URIs must use https (http only for localhost), without credentials or a fragment.')
      }
      if (Number((await pool.query('SELECT count(*)::int AS count FROM "oauthClient"')).rows[0]?.count) >= 50) throw new RangeError('Too many applications. Remove unused ones first.')
      const created = await auth.api.createOAuthClient({ headers, body: {
        application_type: native ? 'native' : 'web',
        client_name: name, redirect_uris: [...input.redirectUris], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      } }).catch((error: unknown) => {
        if (error instanceof APIError && error.status === 'BAD_REQUEST') {
          throw new RangeError('Check the registered redirect URIs. Use HTTPS for remote hosts or HTTP for exact loopback addresses (localhost, 127.0.0.1 or [::1]).')
        }
        throw error
      })
      logger({ level: 'info', component: 'authentication', event: 'application.registered', clientId: created.client_id })
      const found = asApplication((await pool.query(`${applicationQuery} WHERE oc."clientId" = $1`, [created.client_id])).rows)[0]
      if (!found) throw new Error('The application was registered but could not be read back.')
      return found
    },
    /** Deleting the client cascades to its consents, grants and refresh tokens. Existing access tokens stop working at once. */
    async removeApplication(id: string): Promise<boolean> {
      const removed = await pool.query('DELETE FROM "oauthClient" WHERE "clientId" = $1', [id])
      if (removed.rowCount) logger({ level: 'info', component: 'authentication', event: 'application.removed', clientId: id })
      return Boolean(removed.rowCount)
    },
  }
}

function isMissingRelationError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined
  return code === '42P01' || code === '3F000'
}
