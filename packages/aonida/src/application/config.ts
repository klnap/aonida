import { normalizeModule } from '../models/module-definition.js'
import { provisionCache } from '../database/postgres/content-cache.js'
import { security } from './security.js'
import { validateOutboxOptions } from '../../../modules/content/postgres/outbox.js'
import { checkKeys, unknownDeclaration } from '../declaration-checks.js'
import { resolve } from 'node:path'
import type { AppDefinition, Permission } from 'aonida/internal'
import type { AuthenticationOptions } from '@aonida/modules/auth'
import type { PostgresOptions } from 'aonida/database/postgres'
import { compileAppSchema } from './app-services.js'
import { validateEmailAdapter } from '../providers/email/index.js'
import { ConfigurationError } from '../errors.js'

export interface AppConfig extends Omit<AppDefinition, 'database' | 'dashboard' | 'inactiveModules'> {
  readonly database: {
    readonly url: string
    /** Application-owned migration directory, relative to the project root. */
    readonly migrations?: string
  }
  readonly dashboard?: AppDefinition['dashboard'] & {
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
  readonly authentication?: AuthenticationOptions
  readonly remoteMcp?: {
    readonly resource: string
    readonly permissions?: readonly Permission[]
  }
}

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
export function Config<const Config extends ConfigInput>(
  input: Config & Record<Exclude<keyof Config, keyof ConfigInput>, never>,
): Normalized<ConfiguredModules<Config>> & { readonly database: AppConfig['database']; readonly models: Config extends { readonly models: infer Models } ? Models : readonly [] }
export function Config(input: ConfigInput): AppConfig {
  if (!input || typeof input !== 'object') throw new ConfigurationError('app.config.ts requires a default configuration export.')
  checkKeys(input, 'config', {
    encryption: true, models: true, modules: true, database: true, providers: true,
    media: true, dashboard: true, accessManagement: true, initialization: true,
    translationDrift: true, localization: true, pagination: true, contentAPI: true, translation: true,
    logger: true, administration: true, delivery: true, authentication: true,
    remoteMcp: true,
  })
  if (input.database !== undefined) checkKeys(input.database, 'database', { url: true, migrations: true })
  if (input.authentication !== undefined) checkKeys(input.authentication, 'authentication', security.auth.policy.keys)
  if (input.providers !== undefined) checkKeys(input.providers, 'providers', { cache: true, storage: true, translation: true, email: true, upload: true })
  if (input.dashboard !== undefined) checkKeys(input.dashboard, 'dashboard', { i18n: true, entry: true, styles: true, favicon: true, developerTools: true })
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
  if (input.remoteMcp !== undefined) checkKeys(input.remoteMcp, 'remoteMcp', { resource: true, permissions: true })
  if (input.media !== undefined) checkKeys(input.media, 'media', { serverProcessor: true })
  if (input.accessManagement !== undefined) checkKeys(input.accessManagement, 'accessManagement', { userFields: true })
  if (input.initialization !== undefined) checkKeys(input.initialization, 'initialization', { projectName: true, locale: true })
  if (input.translationDrift !== undefined) checkKeys(input.translationDrift, 'translationDrift', { sourceLocale: true })
  security.auth.policy.validate(input.authentication)
  checkFlags(input.administration, 'administration', ['readOnly'])
  checkFlags(input.dashboard?.developerTools, 'dashboard.developerTools', ['search', 'queryPlayground', 'editorialFeed'])
  const { providers, ...rest } = input
  const email = validateEmailAdapter(providers?.email)
  security.auth.policy.validateLogin(input.authentication, Boolean(email?.adapter?.delivers), Boolean(input.remoteMcp))
  const stores = providers?.storage
  if (stores != null && typeof stores !== 'object') throw new ConfigurationError('Invalid storage provider configuration.')
  const normalized = stores && 'put' in stores && typeof stores.put === 'function'
    ? { default: stores as Adapter } : stores as Providers['storage']
  if (input.modules !== undefined && !Array.isArray(input.modules)) throw new ConfigurationError('AppConfig.modules must be an array.')
  const config: AppConfig = { ...rest, database: input.database === undefined ? { url: process.env.DATABASE_URL ?? '' } : input.database, ...(input.modules && { modules: input.modules.map(normalizeModule) }), models: input.models === undefined ? [] : input.models,
    ...(providers && { providers: { ...providers, storage: normalized } as Providers }) }
  if (!config || typeof config !== 'object' || !Array.isArray(config.models)) throw new ConfigurationError('app.config.ts must define a models array.')
  for (const adapter of Object.values(config.providers?.storage ?? {})) {
    if (!adapter || typeof adapter.id !== 'string' || !adapter.id || typeof adapter.put !== 'function' ||
        typeof adapter.get !== 'function' || typeof adapter.stat !== 'function' || typeof adapter.delete !== 'function') {
      throw new ConfigurationError('Invalid storage provider configuration.')
    }
  }
  migrationOptions(config, process.cwd())
  compileAppSchema(config)
  return config
}

export function requireProductionLogin(config: AppConfig) {
  security.auth.policy.requireProductionLogin(config.authentication)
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
  if (config.database.migrations !== undefined && (typeof config.database.migrations !== 'string' || !config.database.migrations.trim())) {
    throw new ConfigurationError('database.migrations must be a non-empty directory path.')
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
