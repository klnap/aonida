import { signInMethods, type SignInMethod } from './interactive-sign-in.js'
import { authDiagnostics } from './diagnostics.js'
import { browserSessions } from './browser-sessions.js'
import { createPasswordCodec, passwordScreen } from './password.js'
import { randomBytes } from 'node:crypto'
import { machineKeys } from './machine-keys.js'
import { Pool, type PoolClient } from 'pg'
import { permissions as knownPermissions } from './authorization.js'
import { OperationError } from 'aonida/errors'
import { createLayoutPreferences } from './layout-preferences.js'
import type { ManagementCredential } from './management-contracts.js'
import type { AuthenticationEmailService } from './email.js'
import type { HumanActor, MachineActor, TrustedActor } from 'aonida/contracts/actor'
import type { Logger } from 'aonida/logging'
import type { MachineAccess, PublishableModelGrant, SecretFieldGrant } from './authorization.js'

/**
 * Aonida owns passwords, sessions and cookies.
 * This module turns a valid session into a human actor (checked
 * against the framework’s administrator grant) and a verified API key into a machine actor that acts as itself with
 * exactly the permissions, models and locales recorded on the key. Applications supply configuration, the HTTP
 * host and this module's transactional email service, which delegates delivery to the application email provider. Nothing here is imported
 * by the Framework, the public Content API or browser bundles.
 *
 * The application owns the shared pool. Standalone callers use a module-owned pool with an isolated search path.
 */
export interface IdentityProvider {
  /** Verify external evidence. Never return an actor or a permission grant. */
  verify(request: Request): Promise<string | undefined>
  /** Explicit host mapping to a pre-existing, signed local session. */
  session(subject: string): Promise<Request | undefined>
}

export interface AuthenticationOptions {
  readonly signInMethods?: readonly SignInMethod[]
  readonly identityProviders?: Readonly<Record<string, IdentityProvider>>
  readonly databaseUrl: string
  /** Stable origin of this application, for example http://127.0.0.1:4173. Never derived from request headers. */
  readonly baseURL: string
  /** Exact origins allowed to send credentialed state-changing requests (the Dashboard origins). */
  readonly trustedOrigins: readonly string[]
  /** Compiled Framework, model, field and module capabilities available to machine credentials. */
  readonly availablePermissions?: readonly string[]
  readonly secret?: string | undefined
  readonly production: boolean
  /** Path where the Dashboard is served, used to build password-reset links. */
  readonly dashboardPath?: string
  /** Public API prefix. Internal browser authentication routes remain canonical. */
  readonly apiPath?: string
  /** May shorten the human session deadline, never extend it beyond one day. */
  readonly sessionDays?: number
  /** Authentication-owned message service. Password recovery is disabled when its delivery adapter does not deliver. */
  readonly email?: AuthenticationEmailService
  /** Defaults to enabled when email delivery is configured, matching the Access Suite recovery default. */
  readonly passwordRecovery?: boolean
  /** Additional exclusions as lowercase SHA-256 of exact UTF-8 input. */
  readonly blockedPasswordSha256?: readonly string[]
  /** Operator replacement. Must retain every bundled exclusion. */
  readonly passwordBlocklistSha256?: readonly string[]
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
  /** Reserved for configuration diagnostics. Remote authorization is unavailable. */
  readonly remote?: never
}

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
const allowedRoutes = new Set(['POST /sign-in/email', 'POST /sign-out', 'GET /get-session', 'GET /list-sessions', 'POST /revoke-session', 'POST /revoke-sessions', 'POST /revoke-other-sessions', 'POST /change-password'])
const otpRoutes = new Set(['POST /email-otp/send-verification-otp', 'POST /sign-in/email-otp'])
const recoveryRoutes = new Set(['POST /request-password-reset', 'POST /reset-password'])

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
function parseScope(value: unknown): '*' | string[] {
  if (value === '*') return '*'
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item.length <= 128) ? value.slice(0, 100) : []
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

export function createAuthentication(options: AuthenticationOptions, applicationPool?: Pool) {
  // Actor identity belongs to this Authentication instance. A structural object supplied by a caller is never
  // promoted into the trusted set, and frozen actors cannot have their authority changed after verification.
  if (options.remote !== undefined) throw new OperationError('INVALID_CONFIG', 'Disable remoteMcp and use local MCP over stdio.')
  const methods = signInMethods(options.signInMethods)
  const providers = new Map(Object.entries(options.identityProviders ?? {}).map(([name, provider]) => {
    if (!/^[a-z][a-z0-9-]*$/.test(name) || typeof provider?.verify !== 'function' || typeof provider.session !== 'function')
      throw new Error('Invalid host identity provider.')
    return [name, { verify: provider.verify.bind(provider), session: provider.session.bind(provider) }] as const
  }))
  const trustedActors = new WeakSet<object>()
  const names = new WeakMap<object, Readonly<{ firstName?: string; lastName?: string }>>()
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
  const record = authDiagnostics(options.logger)
  const passwordCodec = createPasswordCodec(options.legacyPasswordUntil, record)
  const blockedPassword = passwordScreen(base.hostname, options.blockedPasswordSha256, options.checkBreachedPasswords, options.passwordBlocklistSha256)
  const chooseAnother = 'Choose a different password without common or site-specific terms.'
  if (options.production && (base.protocol !== 'https:' || !options.trustedOrigins.length)) throw new Error('Production authentication requires an https base URL and explicit trusted origins.')
  let secret = options.secret
  if (!secret) {
    if (options.production) throw new OperationError('INVALID_CONFIG', 'Production authentication requires AONIDA_AUTH_SECRET (at least 32 random characters).')
    // Development only: sessions end when the process restarts.
    secret = randomBytes(32).toString('base64url')
    options.logger({ level: 'warn', component: 'authentication', event: 'ephemeral-secret', message: 'AONIDA_AUTH_SECRET is not set; using a development-only secret. Sessions end on restart.' })
  } else if (secret.length < 32) throw new OperationError('INVALID_CONFIG', 'AONIDA_AUTH_SECRET must contain at least 32 characters.')

  const requireEmailCode = options.requireEmailCode === true
  const authorizeRecovery = options.authorizePasswordRecovery
  if (requireEmailCode) {
    if (!options.email?.deliveryAvailable || options.passwordRecovery || options.emailOtp) {
      throw new Error('Password plus email code requires delivery and cannot be combined with passwordless sign-in, email-only recovery or Remote MCP.')
    }
    if (typeof authorizeRecovery !== 'function') {
      throw new Error('Password plus email code requires an operator identity proofing policy (authorizePasswordRecovery).')
    }
    // A session signed under the ordinary policy cannot become a combined-factor session.
    secret = 'aonida:password-and-code:v1:' + secret
  }
  const connection = { connectionString: options.databaseUrl, connectionTimeoutMillis: 10_000, options: '-c search_path=public,pg_temp' }
  const owned = applicationPool ? undefined : new Pool({ ...connection, max: 3 })
  const pool = owned ?? applicationPool!
  // pg evicts disconnected idle clients. Without a listener its pool error would
  // become an uncaught process exception before the next request can reconnect.
  const connectionLost = () => options.logger({ level: 'error', component: 'authentication',
    event: 'database.connection_lost', code: 'DATABASE_CONNECTION_LOST' } as const)
  pool.on('error', connectionLost)
  const dashboardPath = options.dashboardPath ?? '/dashboard'
  const authPath = (options.apiPath ?? '/api') + '/auth'
  const recoveryEnabled = !requireEmailCode && options.email?.deliveryAvailable === true && options.passwordRecovery !== false
  const otpEnabled = options.email?.deliveryAvailable === true && options.emailOtp === true
  const browser = browserSessions({ options, methods, pool, secret, lifetime, password: passwordCodec, blocked: blockedPassword, minLength: minPasswordLength,
  })
  const keys = machineKeys(pool)
  // The account and its password must never become visible separately.
  async function insertAccount(client: Pool | PoolClient, name: string, email: string, hash: string) {
    const id = randomBytes(24).toString('base64url')
    await client.query(`WITH principal AS (
      INSERT INTO public."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false) RETURNING id
    ) INSERT INTO public.account (id, "userId", "accountId", "providerId", password, "updatedAt")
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
      const session = await browser.read(headers)
      if (!session) return denied('unauthenticated')
      if (session.status !== 'active') return denied('forbidden')
      const user = Object.freeze({ id: session.userId, name: session.name, email: session.email })
      names.set(user, Object.freeze({
        ...(session.firstName && { firstName: session.firstName }),
        ...(session.lastName && { lastName: session.lastName }),
      }))
      const identity = Object.freeze({ status: 'ok' as const, sessionId: session.id, user, setCookies: Object.freeze([]) })
      return { identity, administrator: session.granted === true }
    } catch (error) {
      options.logger({ level: 'error', component: 'authentication', event: 'identity.failed', code: isMissingRelation(error) ? 'AUTH_SCHEMA_MISSING' : 'AUTH_UNAVAILABLE' })
      return denied('unavailable')
    }
  }

  function evidence(request: Request): Promise<Evidence> {
    const entry = entryFor(request)
    if (entry.key !== null) return Promise.resolve({ identity: { status: 'unauthenticated' }, administrator: false })
    if (entry.pending) record('identity.reused')
    return entry.pending ??= loadEvidence(new Headers(request.headers)).then(result => {
      if (result.identity.status !== 'ok') delete entry.pending
      record(result.identity.status === 'ok' ? 'identity.loaded' : 'identity.denied')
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
    names.set(actor, names.get(identity.user) ?? {})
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
      names.set(actor, names.get(session.user) ?? {})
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
      const result = await keys.verify(key)
      if (!result.valid || !result.key) return { status: /rate/i.test(result.error?.code ?? '') ? 'rate-limited' : 'unauthenticated' }
      // A credential is only as durable as the administrator who issued it: an issuer whose grant was removed (or who no
      // longer exists) takes the credential with them. No independent unmanaged service identities exist in this product.
      const issuer = result.key.referenceId
      if (!issuer || !(await pool.query(`SELECT 1 FROM public.cms_administrators a JOIN public.cms_users u ON u.user_id = a.user_id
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

  async function withCredentialMutationLock<T>(id: string, operation: (client: PoolClient) => Promise<T>): Promise<T | 'busy'> {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 17291)) AS locked', [id])
      const value = result.rows[0]?.locked ? await operation(client) : 'busy'
      await client.query('COMMIT')
      return value
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally { client.release() }
  }
  return {
    recoveryEnabled,
    signInMethods: Object.freeze([...methods.values()].map(({ id, label }) => Object.freeze({ id, label }))),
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
      const existing = await pool.query('SELECT id FROM public."user" WHERE lower(email) = $1 LIMIT 1', [email])
      if (existing.rows[0]?.id) return String(existing.rows[0].id)
      try {
        return await insertAccount(pool, `${firstName} ${lastName}`, email, await passwordCodec.hash(input.password))
      } catch {
        // A concurrent valid invitation acceptance may have created the same identity.
        const raced = await pool.query('SELECT id FROM public."user" WHERE lower(email) = $1 LIMIT 1', [email])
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
      await pool.query('DELETE FROM public.session WHERE "userId" = $1', [userId])
      record('sessions.revoked')
    },
    /** Never fetch bearer material for administrative session inventory. */
    async listUserSessions(userId: string): Promise<readonly { id: string; createdAt: string; expiresAt: string; ipAddress: string | null; userAgent: string | null }[]> {
      const { rows } = await pool.query<{
        id: string; createdAt: Date; expiresAt: Date; ipAddress: string | null; userAgent: string | null
      }>(`SELECT id, "createdAt", "expiresAt", "ipAddress", "userAgent" FROM public.session
        WHERE "userId" = $1 AND "expiresAt" > clock_timestamp() AND "updatedAt" BETWEEN "createdAt" AND clock_timestamp()
          AND "updatedAt" + interval '1 hour' > clock_timestamp()
          AND "createdAt" + $2 * interval '1 second' > clock_timestamp()
        ORDER BY "createdAt" DESC, id LIMIT 100`, [userId, lifetime])
      return rows.map(row => ({ ...row, createdAt: new Date(row.createdAt).toISOString(), expiresAt: new Date(row.expiresAt).toISOString() }))
    },
    /** Check ownership and consume the same row atomically. */
    async revokeUserSession(userId: string, sessionId: string): Promise<boolean> {
      const result = await pool.query('DELETE FROM public.session WHERE "userId" = $1 AND id = $2', [userId, sessionId])
      if (result.rowCount === 1) record('session.revoked')
      return result.rowCount === 1
    },
    /** Personal and project-default Dashboard layouts. Humans only; the Admin API authorizes every call. */
    layouts: createLayoutPreferences(pool),
    /** Present only when Remote MCP is enabled. */
    /** Resolved once per request and cached; the browser never supplies identity or authority. */
    async external(request: Request, name: string): Promise<HumanActorResult> {
      const provider = providers.get(name)
      if (!provider || request.headers.has(apiKeyHeader) || request.headers.has('cookie')) return { status: 'forbidden' }
      const subject = await provider.verify(request)
      if (typeof subject !== 'string' || !subject.trim()) return { status: 'unauthenticated' }
      const session = await provider.session(subject)
      if (!session) return { status: 'unauthenticated' }
      const result = await resolveRoleActor(new Request(session.url, { headers: session.headers }))
      if (result.status !== 'ok') return result
      // External claims never mint an administrator or export local session material.
      if (result.actor.superAdmin) return { status: 'forbidden' }
      return { status: 'ok', actor: result.actor, setCookies: [] }
    },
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
        const current = await pool.query(`SELECT 1 FROM public."session" s
          JOIN public.cms_users u ON u.user_id = s."userId" AND u.status = 'active'
          WHERE s.id = $1 AND s."userId" = $2 AND s."expiresAt" > clock_timestamp()
            AND s."updatedAt" BETWEEN s."createdAt" AND clock_timestamp()
            AND s."updatedAt" + interval '1 hour' > clock_timestamp() AND s."createdAt" + $3 * interval '1 second' > clock_timestamp()
            AND (($4::boolean AND EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.user_id))
              OR (NOT $4::boolean AND NOT EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.user_id)))`, [sessionId, userId, lifetime, trusted.superAdmin])
        if (!current.rowCount) return undefined
        if (!options.resolveUserAccess) return trusted.superAdmin ? trusted : undefined
        let access
        try {
          access = await options.resolveUserAccess(userId)
        } catch {
          options.logger({ level: 'error', component: 'authentication', event: 'role-refresh.failed', code: 'AUTH_UNAVAILABLE' })
          return undefined
        }
        if (!access || access.status !== 'active' || access.superAdmin !== trusted.superAdmin) return undefined
        const refreshed = registerActor<HumanActor>({ ...trusted, permissions: [...access.permissions], roles: access.roles.map(role => role.id) })
        names.set(refreshed, names.get(trusted) ?? {})
        actorSessions.set(refreshed, sessionId)
        return refreshed
      }
      if (trusted.type === 'machine') {
        const keyId = trusted.id.replace(/^key:/, '')
        const { rows } = await pool.query(`SELECT k."referenceId", k.name, k.permissions, k.metadata
          FROM public.apikey k JOIN public.cms_administrators a ON a.user_id = k."referenceId"
          JOIN public.cms_users u ON u.user_id = a.user_id AND u.status = 'active'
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
      // Historical delegated identities have no current authorization provider.
      return undefined
    },
    /** Browser session only. The Dashboard and account endpoints never accept an API key. */
    profileNames: (actor: HumanActor) => names.get(actor),
    humanActor: resolveHuman,
    async sessionIdentity(request: Request): Promise<SessionIdentityResult> {
      return (await evidence(request)).identity
    },
    roleActor: resolveRoleActor,
    /** Dispatches allow-listed browser requests. The client address header is always set by the server. */
    async handle(request: Request, socketAddress: string | undefined): Promise<Response> {
      const pathname = new URL(request.url).pathname
      const path = pathname.startsWith(authPath + '/') ? pathname.slice(authPath.length) : pathname.replace(/^\/api\/auth/, '') || '/'
      const route = `${request.method} ${path}`
      const interactive = methods.size > 0 && (route === 'POST /sign-in/interactive' || route === 'GET /sign-in/interactive/callback')
      if (!interactive && !allowedRoutes.has(route) && !(recoveryEnabled && recoveryRoutes.has(route)) && !(otpEnabled && otpRoutes.has(route)) && !(requireEmailCode && route === 'POST /email-otp/send-verification-otp')) {
        return Response.json({ error: { code: 'NOT_FOUND', message: 'This authentication route is not available.' } }, { status: 404 })
      }
      const address = clientAddress(request, socketAddress)
      if (path === '/reset-password' && new URL(request.url).search) {
        return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
      }
      const response = await browser.handle(request, path, address)
      if (response.status === 429) record('rate.denied')
      return response
    },
    /** Evidence for diagnostics and readiness. It never exposes users, sessions or secrets. */
    async status(): Promise<{ schema: 'available' | 'incompatible' | 'unavailable'; superAdmin: 'provisioned' | 'unprovisioned' | 'unknown' }> {
      try {
        // A single snapshot verifies SELECT access to every required table, even when empty.
        const result = await pool.query(`SELECT
          EXISTS (SELECT 1 FROM public."user"), EXISTS (SELECT 1 FROM public."session"),
          EXISTS (SELECT 1 FROM public."account"), EXISTS (SELECT 1 FROM public."verification"),
          EXISTS (SELECT 1 FROM public.rate_limit),
          EXISTS (SELECT 1 FROM public.cms_administrators) AS provisioned`)
        return { schema: 'available', superAdmin: result.rows[0].provisioned ? 'provisioned' : 'unprovisioned' }
      } catch (error) { return { schema: isMissingRelation(error) || (error as { code?: string })?.code === '42703' ? 'incompatible' : 'unavailable', superAdmin: 'unknown' } }
    },
    async hasSuperAdmin(): Promise<boolean> {
      try { return Boolean((await pool.query('SELECT 1 FROM public.cms_administrators LIMIT 1')).rowCount) }
      catch (error) { throw new ProvisioningError('UNAVAILABLE', isMissingRelation(error) ? 'The authentication schema is not migrated. Apply the migrations first.' : 'Authentication storage is unavailable.') }
    },
    /**
     * Creates the Super Admin. `beforeAccount` runs under the same lock and may initialize the project
     * first. Project initialization commits separately. The user, password, grant and profile commit together.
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
        if ((await client.query('SELECT 1 FROM public.cms_administrators LIMIT 1')).rowCount) throw new ProvisioningError('ALREADY_PROVISIONED', 'A Super Admin already exists. The setup credential no longer provisions accounts.')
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
          await client.query('INSERT INTO public.cms_administrators (user_id, origin) VALUES ($1, $2)', [userId, 'first-administrator'])
          await client.query(`INSERT INTO public.cms_users (user_id, first_name, last_name)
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
      const existing = await pool.query('SELECT count(*)::int AS count FROM public.apikey WHERE enabled = true AND ("expiresAt" IS NULL OR "expiresAt" > now())')
      if (Number(existing.rows[0]?.count) >= 200) throw new RangeError('Too many active credentials. Revoke unused keys first.')
      const grants: Record<string, string[]> = {}
      for (const permission of input.permissions) { const [resource, action] = permission.split(':') as [string, string]; (grants[resource] ??= []).push(action) }
      const created = await keys.issue({ name, ...(input.expiresInDays === null ? {} : { expiresIn: input.expiresInDays * 86_400 }),
        prefix: kind === 'publishable' ? 'pk_' : 'sk_', permissions: grants,
        metadata: { kind, models: input.models, locales: input.locales, ...(input.contentGrants ? { contentGrants: input.contentGrants } : {}), ...(input.fieldGrants ? { fieldGrants: input.fieldGrants } : {}) }, userId: issuerUserId })
      options.logger({ level: 'info', component: 'authentication', event: 'credential.created', credentialId: created.id })
      return { id: created.id, secret: created.key }
    },
    /** Safe metadata only. The stored hash is never selected. */
    async listCredentials(): Promise<readonly ManagementCredential[]> {
      const { rows } = await pool.query(`SELECT k.id, k.name, k.start, k.enabled, k."expiresAt", k."createdAt", k."lastRequest", k.permissions, k.metadata,
        u.id AS "issuerId", u.name AS "issuerName", u.email AS "issuerEmail"
        FROM public.apikey k LEFT JOIN public."user" u ON u.id = k."referenceId" ORDER BY k."createdAt" DESC LIMIT 200`)
      const now = Date.now()
      return rows.map((row): ManagementCredential => {
        const metadata = (typeof row.metadata === 'string' ? safeJson(row.metadata) : row.metadata) as { kind?: unknown; models?: unknown; locales?: unknown; contentGrants?: unknown; fieldGrants?: unknown } | undefined
        const expiresAt = row.expiresAt == null ? null : new Date(row.expiresAt)
        return {
          id: String(row.id), kind: metadata?.kind === 'publishable' ? 'publishable' : 'secret', name: typeof row.name === 'string' ? row.name : 'credential', prefix: typeof row.start === 'string' ? row.start : null,
          status: row.enabled === false ? 'revoked' : expiresAt && expiresAt.getTime() <= now ? 'expired' : 'active',
          createdAt: new Date(row.createdAt).toISOString(), expiresAt: expiresAt?.toISOString() ?? null, lastUsedAt: row.lastRequest == null ? null : new Date(row.lastRequest).toISOString(),
          issuer: row.issuerId ? { id: String(row.issuerId), name: String(row.issuerName), email: String(row.issuerEmail) } : null,
          permissions: parsePermissions(row.permissions, availablePermissions), models: parseScope(metadata?.models), locales: parseScope(metadata?.locales),
          ...(metadata?.kind === 'publishable' ? { contentGrants: parseContentGrants(metadata.contentGrants) } : {}),
          ...(metadata?.kind !== 'publishable' && parseSecretFieldGrants(metadata?.fieldGrants) !== undefined ? { fieldGrants: parseSecretFieldGrants(metadata?.fieldGrants)! } : {}),
        }
      })
    },
    /** Disables a credential. Verification fails from the next request; work already authorized is not cancelled. */
    async revokeCredential(id: string): Promise<boolean | 'busy'> {
      return withCredentialMutationLock(id, async client => {
        const result = await client.query('UPDATE public.apikey SET enabled = false, "updatedAt" = clock_timestamp() WHERE id = $1 AND enabled', [id])
        if (result.rowCount !== 1) return false
        options.logger({ level: 'info', component: 'authentication', event: 'credential.revoked', credentialId: id })
        return true
      })
    },
    async updateCredential(id: string, input: Omit<CredentialInput, 'kind'>): Promise<boolean | 'busy'> {
      return withCredentialMutationLock(id, async client => {
        const { rows } = await client.query('SELECT "referenceId", metadata, enabled, "expiresAt" FROM public.apikey WHERE id = $1', [id])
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
        const updated = await client.query(`UPDATE public.apikey SET name = $2, permissions = $3, metadata = $4,
          "expiresAt" = clock_timestamp() + $5 * interval '24 hours', "updatedAt" = clock_timestamp()
          WHERE id = $1 AND enabled AND ("expiresAt" IS NULL OR "expiresAt" > clock_timestamp())`,
        [id, name, JSON.stringify(grants), JSON.stringify({ ...metadata, kind, models: input.models, locales: input.locales,
          ...(input.contentGrants ? { contentGrants: input.contentGrants } : {}), ...(input.fieldGrants ? { fieldGrants: input.fieldGrants } : {}) }), input.expiresInDays])
        return updated.rowCount === 1
      })
    },
    async rotateCredential(id: string): Promise<{ readonly id: string; readonly secret: string } | undefined | 'busy'> {
      return withCredentialMutationLock(id, async client => {
        const { rows } = await client.query('SELECT "referenceId", name, "expiresAt", permissions, metadata FROM public.apikey WHERE id = $1 AND enabled = true', [id])
        const row = rows[0]
        if (!row?.referenceId) return undefined
        const metadata = (typeof row.metadata === 'string' ? safeJson(row.metadata) : row.metadata) as { kind?: unknown; models?: unknown; locales?: unknown; contentGrants?: unknown; fieldGrants?: unknown } | undefined
        const expiresAt = row.expiresAt instanceof Date ? row.expiresAt : row.expiresAt ? new Date(String(row.expiresAt)) : null
        if (expiresAt && expiresAt.getTime() <= Date.now()) return undefined
        const kind = metadata?.kind === 'publishable' ? 'publishable' : 'secret'
        const replacement = await keys.issue({ name: row.name ?? 'rotated key', prefix: kind === 'publishable' ? 'pk_' : 'sk_',
          permissions: {}, metadata: {}, userId: String(row.referenceId) }, client)
        // Keep the exact expiry and grants, including restrictions unknown to this runtime.
        const updated = await client.query(`WITH retired AS (
          UPDATE public.apikey SET enabled = false, "updatedAt" = clock_timestamp()
          WHERE id = $1 AND enabled AND ("expiresAt" IS NULL OR "expiresAt" > clock_timestamp())
          RETURNING "expiresAt", permissions, metadata, "rateLimitMax", "rateLimitTimeWindow"
        ) UPDATE public.apikey k SET "expiresAt" = r."expiresAt", permissions = r.permissions, metadata = r.metadata,
          "rateLimitMax" = r."rateLimitMax", "rateLimitTimeWindow" = r."rateLimitTimeWindow"
          FROM retired r WHERE k.id = $2`, [id, replacement.id])
        if (updated.rowCount !== 1) throw new Error('The previous key could not be revoked.')
        const created = { id: replacement.id, secret: replacement.key }
        options.logger({ level: 'info', component: 'authentication', event: 'credential.revoked', credentialId: id })
        return created
      })
    },
    /** Trusted-operator password reset: authority is shell access to the database and server secret. Revokes all sessions. */
    async operatorResetPassword(email: string, password: string): Promise<void> {
      if (password.length < minPasswordLength || password.length > 128) throw new Error(`Use a password of ${minPasswordLength} to 128 characters.`)
      if (await blockedPassword(password)) throw new ProvisioningError('INVALID', chooseAnother)
      const account = await pool.query<{ id: string; email: string }>(
        'SELECT id, email FROM public."user" WHERE email = $1', [email.trim().toLowerCase()])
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
        const locked = await client.query('SELECT id FROM public."user" WHERE id = $1 AND email = $2 FOR UPDATE', [userId, found.email])
        if (locked.rowCount !== 1) throw new Error('Recovery account changed.')
        const updated = await client.query(`UPDATE public.account SET password = $2, "updatedAt" = clock_timestamp()
          WHERE "userId" = $1 AND "providerId" = 'credential'`, [userId, hash])
        if (updated.rowCount === 0) {
          await client.query(`INSERT INTO public.account (id, "userId", "accountId", "providerId", password, "updatedAt")
            VALUES ($1, $2, $2, 'credential', $3, clock_timestamp())`, [randomBytes(24).toString('hex'), userId, hash])
        } else if (updated.rowCount !== 1) throw new Error('Ambiguous recovery account.')
        await client.query(`DELETE FROM public.verification WHERE (identifier LIKE 'reset-password:%' AND value = $1)
          OR identifier IN ($2, $3, 'recovery:' || $1, 'mailbox:' || $1)`, [userId, `sign-in-otp-${found.email}`, `email-verification-otp-${found.email}`])
        await client.query('DELETE FROM public.session WHERE "userId" = $1', [userId])
        await client.query('COMMIT')
      } catch {
        await client.query('ROLLBACK')
        throw new Error('Account recovery could not be confirmed. Reconcile the account before retrying.')
      } finally { client.release() }
    },
    async close(): Promise<void> {
      if (!owned) pool.off('error', connectionLost)
      await owned?.end()
    },
  }
}

export type Authentication = ReturnType<typeof createAuthentication>
/** What the HTTP layer needs. A fixture harness may supply its own; the server always passes the real one. */
export type AdminAuthentication = Pick<Authentication, 'layouts' | 'actor' | 'isTrustedActor' | 'currentActor' | 'sessionId' | 'humanActor' | 'listCredentials' | 'createCredential' | 'updateCredential' | 'rotateCredential' | 'revokeCredential' | 'handle' | 'status' | 'recoveryEnabled' | 'otpEnabled' | 'minPasswordLength' | 'provisionSuperAdmin' | 'establishInvitedAccount' | 'revokeUserSessions' | 'listUserSessions' | 'revokeUserSession' | 'resolveClientAddress'> & Partial<Pick<Authentication, 'signInMethods' | 'requireEmailCode' | 'sessionIdentity' | 'roleActor' | 'emailDeliveryAvailable' | 'sendInvitationEmail'>>

/** In-process, per-instance limiter for the setup endpoints. */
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
