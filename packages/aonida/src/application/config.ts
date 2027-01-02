import { normalizeModule } from '../models/module-definition.js'
import { provisionCache } from '../database/postgres/content-cache.js'
import { legacyDeadline, validateExclusions } from '../../../modules/auth/password-policy.js'
import { validateOutboxOptions } from '../../../modules/content/postgres/outbox.js'
import { checkKeys, unknownDeclaration } from '../declaration-checks.js'
import { resolve } from 'node:path'
import type { AppDefinition } from 'aonida/internal'
import type { AuthenticationEmailConfig } from '@aonida/modules/auth/email'
import type { PostgresOptions } from 'aonida/database/postgres'
import { compileAppSchema } from './app-services.js'
import { validateEmailAdapter } from '../providers/email/index.js'
import { ConfigurationError } from '../errors.js'

export interface AppConfig extends Omit<AppDefinition, 'database' | 'dashboard' | 'inactiveModules'> {
  readonly database: {
    readonly url: string
    /** Stable private scope for tracked tag-assignment receipts. Unique per App sharing a database and identical across its replicas. */
    readonly receiptScope?: string
    /** Maximum connections in this application instance’s PostgreSQL pool. Defaults to five. */
    readonly maxConnections?: number
    /** Application-owned migration directory, relative to the project root. */
    readonly migrations?: string
  }
  /** Absolute application-relative prefix for HTTP APIs. Defaults to /api. */
  readonly api?: { readonly path?: string }
  readonly dashboard?: AppDefinition['dashboard'] & {
    /** Browser routes and static assets. Defaults to /dashboard. */
    readonly path?: string
    /** Path to the browser module that exports the Dashboard extension configuration. */
    readonly entry?: string
    /** Application stylesheet importing aonida/dashboard.css. */
    readonly styles?: string
    /** Application favicon path relative to the project root. */
    readonly favicon?: string
    readonly developerTools?: {
      readonly search?: boolean
      readonly queryPlayground?: boolean
      readonly editorialFeed?: boolean
    }
  }
  readonly administration?: { readonly readOnly?: boolean }
  readonly delivery?: { readonly localAssetIds?: readonly string[]; readonly outbox?: Omit<NonNullable<PostgresOptions['outbox']>, 'logger'> }
  readonly authentication?: {
    readonly signInMethods?: readonly import('../../../modules/auth/interactive-sign-in.js').SignInMethod[]
    readonly identityProviders?: Readonly<Record<string, import('../../../modules/auth/authentication.js').IdentityProvider>>
    readonly baseURL?: string
    readonly trustedOrigins?: readonly string[]
    readonly secret?: string
    /** Authentication-owned branding, translations, locale resolution, and template overrides. */
    readonly email?: AuthenticationEmailConfig
    /** Defaults to enabled when a delivering email adapter is configured. */
    readonly passwordRecovery?: boolean
    /** Additional exclusions as lowercase SHA-256 of exact UTF-8 input. */
    readonly blockedPasswordSha256?: readonly string[]
    /** Operator replacement. Must retain every bundled exclusion. */
    readonly passwordBlocklistSha256?: readonly string[]
    /** Enable padded Pwned Passwords range checks on new passwords. */
    readonly checkBreachedPasswords?: boolean
    /** Fixed ISO UTC upgrade deadline for legacy credentials, at most 30 days ahead. */
    readonly legacyPasswordUntil?: string
    /** Optional email-code sign-in; disabled by default. */
    readonly emailOtp?: boolean
    /** Require a password and mailbox confirmation together. Disables email-only recovery. */
    readonly requireEmailCode?: boolean
    /** Consume a fresh enrollment-equivalent identity approval before operator recovery. Required in combined mode. */
    readonly authorizePasswordRecovery?: (account: { readonly userId: string; readonly email: string }) => Promise<boolean>
    readonly trustedProxyHeader?: string
  }
  /** Remote authorization is disabled. Use local MCP over stdio. */
  readonly remoteMcp?: never
}

function deploymentPath(option: string, value: string | undefined, fallback: string): string {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?$/.test(value) ||
      /^\/health(?:\/|$)/i.test(value)) {
    const received = typeof value !== 'string' ? typeof value
      : value.includes('@') ? '[redacted]' : JSON.stringify(value.split(/[?#]/, 1)[0])
    throw new ConfigurationError(`${option} must be an absolute path of unambiguous segments outside /health. Received ${received}.`)
  }
  return value.replace(/\/$/, '')
}

export function deploymentPaths(input: Pick<AppConfig, 'dashboard' | 'api'>) {
  const apiPath = deploymentPath('api.path', input.api?.path, '/api')
  const dashboardPath = deploymentPath('dashboard.path', input.dashboard?.path, '/dashboard')
  const apiPrefix = apiPath.toLowerCase() + '/'
  const dashboardPrefix = dashboardPath.toLowerCase() + '/'
  if (apiPrefix.startsWith(dashboardPrefix) || dashboardPrefix.startsWith(apiPrefix)) {
    throw new ConfigurationError(`api.path "${apiPath}" and dashboard.path "${dashboardPath}" must not overlap.`)
  }
  if (dashboardPrefix.startsWith('/api/')) {
    throw new ConfigurationError(`dashboard.path "${dashboardPath}" conflicts with the reserved /api namespace.`)
  }
  return { apiPath, dashboardPath }
}

// A CLI import may pass a Config result through normalization again. Preserve
// the difference between an omitted database and an explicitly empty URL.
const offlineDatabase = Object.freeze({ url: '' })

type Adapter = import('../providers/storage/types.js').StorageAdapter
type Providers = NonNullable<AppConfig['providers']>
type ConfigInput = Omit<AppConfig, 'models' | 'providers' | 'database'> & {
  readonly database?: AppConfig['database']
  readonly models?: AppConfig['models']
  readonly providers?: Omit<Providers, 'storage'> & { readonly storage?: Adapter | Providers['storage'] }
}
type ConfiguredModules<C> = C extends { readonly modules: infer T extends readonly unknown[] }
  ? Omit<C, 'modules'> & { readonly modules: { [K in keyof T]: T[K] extends () => infer R ? R : T[K] } } : C
type Normalized<C> = C extends { providers: infer P extends { storage: infer S extends Adapter } }
  ? Omit<C, 'providers'> & { providers: Omit<P, 'storage'> & { storage: { default: S } } } : C
type Mount<T, Default extends string> = T extends { readonly path: infer Path extends string }
  ? Omit<T, 'path'> & { readonly path: Path extends `${infer Base}/` ? Base : Path }
  : T extends object ? T & { readonly path: 'path' extends keyof T ? string : Default } : { readonly path: Default }
type ResolvedConfig<C extends ConfigInput> = Omit<Normalized<ConfiguredModules<C>>, 'api' | 'dashboard'> & {
  readonly api: Mount<C['api'], '/api'> & NonNullable<AppConfig['api']>
  readonly dashboard: Mount<C['dashboard'], '/dashboard'> & NonNullable<AppConfig['dashboard']>
  readonly database: AppConfig['database']
  readonly models: C extends { readonly models: infer Models } ? Models : readonly []
}
export function Config<const Config extends ConfigInput>(
  input: Config & Record<Exclude<keyof Config, keyof ConfigInput>, never>,
): ResolvedConfig<Config>
export function Config(input: ConfigInput) {
  if (!input || typeof input !== 'object') throw new ConfigurationError('app.config.ts requires a default configuration export.')
  checkKeys(input, 'config', {
    defaults: true, extensions: true, encryption: true, models: true, modules: true, database: true, providers: true, presentation: true,
    media: true, dashboard: true, api: true, accessManagement: true, initialization: true,
    translationDrift: true, localization: true, pagination: true, contentAPI: true, translation: true,
    logger: true, telemetry: true, administration: true, delivery: true, authentication: true,
    remoteMcp: true,
  })
  if (input.telemetry !== undefined && typeof input.telemetry !== 'function')
    throw new ConfigurationError('Configure telemetry as an event export function.')
  if (input.database !== undefined) checkKeys(input.database, 'database', { url: true, migrations: true, maxConnections: true, receiptScope: true })
  if (input.presentation !== undefined) {
    checkKeys(input.presentation, 'presentation', { url: true, secret: true, share: true, breakpoints: true })
    if (typeof input.presentation.url !== 'string') throw new ConfigurationError('presentation.url is required when Presentation is enabled.')
    let frontend: URL
    try { frontend = new URL(input.presentation.url) }
    catch { throw new ConfigurationError('presentation.url must be an absolute HTTP(S) origin.') }
    if (!['http:', 'https:'].includes(frontend.protocol) || frontend.origin !== input.presentation.url.replace(/\/$/, '') ||
      frontend.username || frontend.password || frontend.pathname !== '/' || frontend.search || frontend.hash)
      throw new ConfigurationError('presentation.url must be an absolute HTTP(S) origin.')
    const presentationSecrets = typeof input.presentation.secret === 'string' ? [input.presentation.secret] : input.presentation.secret
    if (!Array.isArray(presentationSecrets) || presentationSecrets.length < 1 || presentationSecrets.length > 2 ||
      presentationSecrets.some(secret => typeof secret !== 'string' || secret.length < 24))
      throw new ConfigurationError('presentation.secret must contain one or two secrets of at least 24 characters.')
    if (input.presentation.share !== undefined) {
      checkKeys(input.presentation.share, 'presentation.share', { ttl: true })
      if (input.presentation.share.ttl !== undefined && !/^\d+[smhd]$/.test(input.presentation.share.ttl))
        throw new ConfigurationError('presentation.share.ttl must be a duration such as 24h.')
    }
    if (input.presentation.breakpoints !== undefined && (!Array.isArray(input.presentation.breakpoints) ||
      input.presentation.breakpoints.length === 0 || input.presentation.breakpoints.some(value => !Number.isSafeInteger(value) || value < 1)))
      throw new ConfigurationError('presentation.breakpoints must contain positive integer widths.')
  }
  if (input.defaults !== undefined) {
    checkKeys(input.defaults, 'defaults', { models: true, model: true, presentation: true })
    checkFlags(input.defaults, 'defaults', ['presentation'])
  }
  if (input.authentication !== undefined) checkKeys(input.authentication, 'authentication', {
    baseURL: true, trustedOrigins: true, secret: true, email: true,
    passwordRecovery: true, blockedPasswordSha256: true, passwordBlocklistSha256: true, checkBreachedPasswords: true, legacyPasswordUntil: true,
    signInMethods: true, identityProviders: true, emailOtp: true, requireEmailCode: true, authorizePasswordRecovery: true, trustedProxyHeader: true,
  })
  if (input.providers !== undefined) checkKeys(input.providers, 'providers', { queue: true, cache: true, storage: true, translation: true, email: true, upload: true })
  if (input.providers?.queue !== undefined && typeof input.providers.queue?.start !== 'function')
    throw new ConfigurationError('providers.queue requires a worker transport with start().')
  if (input.api !== undefined) checkKeys(input.api, 'api', { path: true })
  if (input.dashboard !== undefined) checkKeys(input.dashboard, 'dashboard', { path: true, i18n: true, entry: true, styles: true, favicon: true, developerTools: true })
  if (input.dashboard?.developerTools !== undefined) checkKeys(input.dashboard.developerTools, 'dashboard.developerTools', {
    search: true, queryPlayground: true, editorialFeed: true,
  })
  if (input.administration !== undefined) checkKeys(input.administration, 'administration', { readOnly: true })
  if (input.delivery !== undefined) checkKeys(input.delivery, 'delivery', { localAssetIds: true, outbox: true })
  if (input.delivery?.outbox !== undefined) {
    try { validateOutboxOptions(input.delivery.outbox) }
    catch {
      unknownDeclaration('INVALID_CONFIG', 'Check the Outbox source URL, targets, dispatcher and timeout.', 'delivery.outbox', '', [])
    }
  }
  if (input.remoteMcp !== undefined) unknownDeclaration('INVALID_CONFIG', 'Disable remoteMcp and use local MCP over stdio.', 'remoteMcp', '', [])
  if (input.media !== undefined) checkKeys(input.media, 'media', { serverProcessor: true })
  if (input.accessManagement !== undefined) checkKeys(input.accessManagement, 'accessManagement', { userFields: true })
  if (input.initialization !== undefined) checkKeys(input.initialization, 'initialization', { projectName: true, locale: true })
  if (input.translationDrift !== undefined) checkKeys(input.translationDrift, 'translationDrift', { sourceLocale: true })
  checkFlags(input.authentication, 'authentication', ['passwordRecovery', 'checkBreachedPasswords', 'emailOtp', 'requireEmailCode'])
  try {
    validateExclusions(input.authentication?.blockedPasswordSha256, input.authentication?.passwordBlocklistSha256)
    legacyDeadline(input.authentication?.legacyPasswordUntil)
  } catch (error) {
    if (error instanceof TypeError) throw new ConfigurationError(error.message)
    throw error
  }
  const header = input.authentication?.trustedProxyHeader
  if (header !== undefined && (typeof header !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(header))) {
    throw new ConfigurationError('authentication.trustedProxyHeader must be an HTTP header name.')
  }
  checkFlags(input.administration, 'administration', ['readOnly'])
  checkFlags(input.dashboard?.developerTools, 'dashboard.developerTools', ['search', 'queryPlayground', 'editorialFeed'])
  const { apiPath, dashboardPath } = deploymentPaths(input)
  const { providers, ...rest } = input
  const email = validateEmailAdapter(providers?.email)
  if (input.authentication?.requireEmailCode && (!email?.adapter?.delivers || typeof input.authentication.authorizePasswordRecovery !== 'function' ||
    input.authentication.emailOtp || input.authentication.passwordRecovery)) {
    throw new ConfigurationError('Combined login requires email delivery and operator proofing without alternative authentication paths.')
  }
  const stores = providers?.storage
  if (stores != null && typeof stores !== 'object') throw new ConfigurationError('Invalid storage provider configuration.')
  const normalized = stores && 'put' in stores && typeof stores.put === 'function'
    ? { default: stores as Adapter } : stores as Providers['storage']
  if (input.modules !== undefined && !Array.isArray(input.modules)) throw new ConfigurationError('AppConfig.modules must be an array.')
  const config = { ...rest,
    ...(input.presentation ? { presentation: { ...input.presentation, url: new URL(input.presentation.url).origin } } : {}),
    api: { path: apiPath }, dashboard: { ...input.dashboard, path: dashboardPath },
    database: input.database ?? (process.env.DATABASE_URL ? { url: process.env.DATABASE_URL } : offlineDatabase),
    ...(input.modules && { modules: input.modules.map(normalizeModule) }), models: input.models === undefined ? [] : input.models,
    ...(providers && { providers: { ...providers, storage: normalized } as Providers }) } satisfies AppConfig
  if (!config || typeof config !== 'object' || !Array.isArray(config.models)) throw new ConfigurationError('app.config.ts must define a models array.')
  for (const adapter of Object.values(config.providers?.storage ?? {})) {
    if (!adapter || typeof adapter.id !== 'string' || !adapter.id || typeof adapter.put !== 'function' ||
        typeof adapter.get !== 'function' || typeof adapter.stat !== 'function' || typeof adapter.delete !== 'function') {
      throw new ConfigurationError('Invalid storage provider configuration.')
    }
  }
  if (config.database !== offlineDatabase) migrationOptions(config, process.cwd())
  compileAppSchema(config)
  return config
}

export function requireProductionLogin(config: AppConfig) {
  if (config.authentication?.requireEmailCode !== true) {
    throw new ConfigurationError('Production login requires authentication.requireEmailCode: true, a delivering email provider and authentication.authorizePasswordRecovery.')
  }
}

function checkFlags<T extends object>(options: T | undefined, section: string, keys: (keyof T & string)[]) {
  if (!options) return
  for (const key of keys) {
    if (options[key] !== undefined && typeof options[key] !== 'boolean') {
      throw new ConfigurationError(`${section}.${key} must be a boolean.`)
    }
  }
}

export function migrationOptions(config: AppConfig, root: string) {
  if (!config.database || typeof config.database.url !== 'string' || !config.database.url.trim()) {
    throw new ConfigurationError('Set DATABASE_URL and pass it as database.url in app.config.ts.')
  }
  const { maxConnections } = config.database
  if (maxConnections !== undefined && (!Number.isSafeInteger(maxConnections) || maxConnections < 1)) {
    throw new ConfigurationError('database.maxConnections must be a positive integer.')
  }
  if (config.database.migrations !== undefined && (typeof config.database.migrations !== 'string' || !config.database.migrations.trim())) {
    throw new ConfigurationError('database.migrations must be a non-empty directory path.')
  }
  if (config.database.receiptScope !== undefined && (typeof config.database.receiptScope !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(config.database.receiptScope))) {
    throw new ConfigurationError('database.receiptScope must be a non-empty stable identifier of at most 128 characters.')
  }
  let protocol: string
  try { protocol = new URL(config.database.url).protocol }
  catch { throw new ConfigurationError('database.url must be a PostgreSQL connection URL.') }
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') throw new ConfigurationError('database.url must use postgres:// or postgresql://.')
  return { url: config.database.url, folder: resolve(root, config.database.migrations ?? 'migrations') }
}

/** Explicit maintenance operation. Stop writers and apply model migrations first. */
export async function prepareContentCache(config: AppConfig): Promise<void> {
  await provisionCache(config.database.url, compileAppSchema(config))
}
