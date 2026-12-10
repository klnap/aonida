import { resolve } from 'node:path'
import type { Config, Permission } from '@aonida/runtime'
import type { AuthenticationEmailConfig } from '@aonida/modules/auth/email'
import type { PostgresOptions } from '@aonida/runtime/postgres'

export type OutboxDelivery = NonNullable<PostgresOptions['outbox']>

export interface ApplicationConfig extends Omit<Config, 'database' | 'dashboard'> {
  readonly database: {
    readonly url: string
    /** Application-owned migration directory, relative to the project root. */
    readonly migrations?: string
  }
  readonly dashboard?: Config['dashboard'] & {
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
  readonly delivery?: { readonly localAssetIds?: readonly string[]; readonly outbox?: OutboxDelivery }
  readonly authentication?: {
    readonly baseURL?: string
    readonly trustedOrigins?: readonly string[]
    readonly secret?: string
    /** Authentication-owned branding, translations, locale resolution, and template overrides. */
    readonly email?: AuthenticationEmailConfig
    /** Defaults to enabled when a delivering email adapter is configured. */
    readonly passwordRecovery?: boolean
    /** Optional Better Auth email-code sign-in; disabled by default. */
    readonly emailOtp?: boolean
    readonly trustedProxyHeader?: string
  }
  readonly remoteMcp?: {
    readonly resource: string
    readonly permissions?: readonly Permission[]
  }
}

export function defineConfig(config: ApplicationConfig): ApplicationConfig {
  if (!Array.isArray(config?.models)) throw new TypeError('aonida.config.ts must define a models array.')
  return config
}

export function migrationOptions(config: ApplicationConfig, root: string) {
  if (!config.database || typeof config.database.url !== 'string' || !config.database.url.trim()) {
    throw new TypeError('Set DATABASE_URL and pass it as database.url in aonida.config.ts.')
  }
  let protocol: string
  try { protocol = new URL(config.database.url).protocol }
  catch { throw new TypeError('database.url must be a PostgreSQL connection URL.') }
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') throw new TypeError('database.url must use postgres:// or postgresql://.')
  return { url: config.database.url, folder: resolve(root, config.database.migrations ?? 'migrations') }
}
