import { normalizePagination } from '../content/pagination.js'
import { OperationError } from "aonida/errors"
import type { RedirectDatabaseOperations, RedirectListQuery, RedirectRecord, RedirectRecordInput, RedirectScopeInput, RedirectScopeRecord } from './persistence.js'

export type RedirectPathOptions<TDocument extends Record<string, unknown> = Record<string, unknown>> =
  | { readonly path: string; readonly paths?: never; readonly getPath?: never; readonly localePrefixes?: Readonly<Record<string, string>> }
  | { readonly path?: never; readonly paths: Readonly<Record<string, string>>; readonly getPath?: never; readonly localePrefixes?: Readonly<Record<string, string>> }
  | { readonly path?: never; readonly paths?: never; readonly getPath: (context: { readonly document: TDocument; readonly locale?: string }) => string | null; readonly localePrefixes?: Readonly<Record<string, string>> }

export type RedirectModelPathOptions = RedirectPathOptions | { readonly scopes: Readonly<Record<string, RedirectPathOptions>> }

export interface RedirectsConfiguration {
  /** Model and singleton IDs mapped to explicit scope paths. Legacy direct path options use the `default` scope. */
  readonly paths?: Readonly<Record<string, RedirectModelPathOptions>>
  /** @deprecated Put prefixes on each scope's path options; retained for legacy default-scope mappings. */
  readonly localePrefixes?: Readonly<Record<string, string>>
}

export const MAX_REDIRECT_CHAIN_HOPS = 1000

export class RedirectValidationError extends Error {
  constructor(message: string, readonly presentationKey: `modules.redirects.${string}` = 'modules.redirects.invalidPath') { super(message); this.name = 'RedirectValidationError' }
}

function hasUnsafeCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code === 0x5c || code < 0x20 || code === 0x7f) return true
  }
  return false
}

function looksLikeHostname(segment: string): boolean {
  return segment.includes('.') && segment !== '.' && segment !== '..' && /^[a-z\d.-]+$/i.test(segment)
}

export function assertRelativeRedirectPath(value: string): void {
  if ([...value].length > 4096) throw new RedirectValidationError('Redirect paths must be 4,096 characters or fewer.')
  if (hasUnsafeCharacters(value)) throw new RedirectValidationError('Paths must not contain backslashes or control characters.')
  const trimmed = value.trim()
  if (!trimmed) throw new RedirectValidationError('A source and destination path are required.', 'modules.redirects.pathRequired')
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed) || trimmed.startsWith('//')) {
    throw new RedirectValidationError('Paths must be site-relative; protocols and hostnames are not allowed.')
  }
  const pathOnly = trimmed.split(/[?#]/, 1)[0] ?? ''
  const firstSegment = pathOnly.replace(/^\/+/, '').split('/')[0] ?? ''
  if (!trimmed.startsWith('/') && firstSegment && looksLikeHostname(firstSegment)) {
    throw new RedirectValidationError('Paths must be site-relative; protocols and hostnames are not allowed.')
  }
}

/** Payload reference normalization: trim, collapse slashes, resolve literal and encoded dot segments, strip trailing slash. */
export function normalizeRelativeRedirectPath(value: string): string {
  assertRelativeRedirectPath(value)
  const trimmed = value.trim()
  const boundary = trimmed.search(/[?#]/)
  const suffix = boundary < 0 ? '' : trimmed.slice(boundary)
  let path = boundary < 0 ? trimmed : trimmed.slice(0, boundary)
  if (!path.startsWith('/')) path = `/${path}`
  path = path.replace(/\/{2,}/g, '/')
  const segments: string[] = []
  for (const segment of path.slice(1).split('/')) {
    if (segment === '.' || /^%2e$/i.test(segment)) continue
    if (/^(?:\.\.|\.%2e|%2e\.|%2e%2e)$/i.test(segment)) { segments.pop(); continue }
    segments.push(segment)
  }
  path = `/${segments.join('/')}`
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
  return `${path || '/'}${suffix}`
}

export function normalizeRedirectSourcePath(value: string): string {
  const normalized = normalizeRelativeRedirectPath(value)
  if (normalized.includes('#')) throw new RedirectValidationError('A redirect source cannot contain a fragment.', 'modules.redirects.sourceFragment')
  return normalized
}

/** The key a browser request presents: URL-serialized path and exact query, without a fragment. */
export function redirectRequestKey(value: string): string {
  const { pathname, search } = new URL(normalizeRelativeRedirectPath(value), 'http://redirect.invalid')
  return pathname + search
}

function validateInput(input: { sourcePath: string; destinationPath: string; statusCode: number }): { sourcePath: string; destinationPath: string; statusCode: 301 | 302 } {
  const sourcePath = normalizeRedirectSourcePath(input.sourcePath)
  const destinationPath = normalizeRelativeRedirectPath(input.destinationPath)
  if (sourcePath === destinationPath) throw new RedirectValidationError('A redirect cannot point to itself.', 'modules.redirects.selfReference')
  if (input.statusCode !== 301 && input.statusCode !== 302) throw new RedirectValidationError('Redirect status must be 301 or 302.', 'modules.redirects.invalidStatus')
  return { sourcePath, destinationPath, statusCode: input.statusCode }
}

function asRedirectFailure(error: unknown): never {
  if (error instanceof RedirectValidationError) throw new OperationError('INVALID_OPERATION', error.message, { presentation: { key: error.presentationKey } })
  throw error
}

function requireStore(store: RedirectDatabaseOperations | undefined): RedirectDatabaseOperations {
  if (!store) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'The configured database adapter does not provide Redirects storage.')
  return store
}

async function assertGraph(store: RedirectDatabaseOperations, scopeId: string, source: string, destination: string, enabled: boolean, excludeId?: string): Promise<void> {
  if (!enabled) return
  const sourceKey = redirectRequestKey(source)
  let current = redirectRequestKey(destination)
  if (current === sourceKey) throw new RedirectValidationError('The enabled redirect would create a cycle.', 'modules.redirects.redirectCycle')
  const visited = new Set<string>()
  let hops = 1
  for (;;) {
    if (hops > MAX_REDIRECT_CHAIN_HOPS) throw new RedirectValidationError(`Redirect chain cannot be verified beyond ${MAX_REDIRECT_CHAIN_HOPS} hops.`, 'modules.redirects.graphLimit')
    if (visited.has(current)) throw new RedirectValidationError('The destination already enters a cyclic redirect chain.', 'modules.redirects.redirectCycle')
    visited.add(current)
    const rule = await store.findGraphTarget(scopeId, current)
    if (!rule || !rule.enabled || rule.id === excludeId) return
    const next = redirectRequestKey(rule.destinationPath)
    if (next === sourceKey) throw new RedirectValidationError('The enabled redirect would create a cycle.', 'modules.redirects.redirectCycle')
    current = next
    hops++
  }
}

function asRecordInput(input: Omit<RedirectRecordInput, 'sourcePath' | 'destinationPath' | 'statusCode'> & { sourcePath: string; destinationPath: string; statusCode: number }): RedirectRecordInput {
  const path = validateInput(input)
  const notes = input.notes?.trim()
  if (notes !== undefined && [...notes].length > 2000) throw new RedirectValidationError('Editorial notes must be 2,000 characters or fewer.', 'modules.redirects.notesTooLong')
  return { ...path, scopeId: input.scopeId, enabled: input.enabled, origin: input.origin, ...(notes ? { notes } : {}) }
}

export interface RedirectResolveResult { readonly destinationPath: string; readonly statusCode: 301 | 302 }
export interface RedirectScopeAPI {
  list(): Promise<readonly RedirectScopeRecord[]>
  create(input: RedirectScopeInput): Promise<RedirectScopeRecord>
  update(id: string, input: Omit<RedirectScopeInput, 'key'> & { readonly expectedUpdatedAt: string }): Promise<RedirectScopeRecord>
  delete(id: string): Promise<boolean>
}
export interface RedirectAPI {
  list(input: RedirectListQuery, actorId?: string): Promise<import('@aonida/sdk/contracts').Paginated<RedirectRecord, import('@aonida/sdk/contracts').PaginationInput>>
  readonly scopes: RedirectScopeAPI
  resolve(path: string): Promise<RedirectResolveResult | null>
  resolve(input: { readonly scope: string; readonly path: string }): Promise<RedirectResolveResult | null>
  create(input: Omit<RedirectRecordInput, 'origin' | 'scopeId'> & { readonly scopeKey?: string }): Promise<RedirectRecord>
  update(id: string, input: Omit<RedirectRecordInput, 'origin' | 'scopeId'> & { readonly expectedUpdatedAt: string }): Promise<RedirectRecord>
  delete(id: string): Promise<boolean>
}

export function createRedirectAPI(database: { transaction<T>(callback: (tx: { redirects?: RedirectDatabaseOperations; outbox?: import('../content/public/outbox.js').TransactionalOutbox }) => Promise<T>): Promise<T>; redirects?: RedirectDatabaseOperations }, enabled: boolean, configuration: RedirectsConfiguration = {},
  options?: { pagination?: import('@aonida/sdk/contracts').PaginationConfig; cursorSecret?: string }): RedirectAPI | undefined {
  if (!enabled) return undefined
  const list = ({ pagination, ...filters }: RedirectListQuery, actorId?: string) => requireStore(database.redirects).list({
    ...filters, window: { plan: normalizePagination(pagination, options?.pagination, 100),
      secret: options?.cursorSecret, binding: { operation: 'redirects', actorId, filters } },
  })
  const configuredScopes = new Set(Object.values(configuration.paths ?? {}).flatMap(paths => modelPathEntries(paths).map(([key]) => key)))
  const resolve = async (input: string | { readonly scope: string; readonly path: string }): Promise<RedirectResolveResult | null> => {
    const scope = typeof input === 'string' ? 'default' : input.scope
    const path = typeof input === 'string' ? input : input.path
    try {
      const result = await requireStore(database.redirects).resolve(scope, redirectRequestKey(path))
      if (!result.scopeFound) throw new OperationError('OPERATION_NOT_FOUND', `Redirect scope "${scope}" was not found.`)
      return result.redirect
    }
    catch (error) { return asRedirectFailure(error) }
  }
  const mutate = <T>(work: (store: RedirectDatabaseOperations, tx: { redirects?: RedirectDatabaseOperations; outbox?: import('../content/public/outbox.js').TransactionalOutbox }) => Promise<T>) => database.transaction(async tx => {
    const store = requireStore(tx.redirects)
    if (!await store.isReadCommitted()) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Redirect graph writes require PostgreSQL READ COMMITTED transactions.')
    await store.lockGraph()
    return work(store, tx)
  })
  return {
    list,
    resolve,
    scopes: {
      list: () => requireStore(database.redirects).listScopes(),
      async create(input) {
        try {
          validateScopeInput(input)
          return await mutate(async store => {
            if (await store.findScopeByKey(input.key)) throw new RedirectValidationError(`Redirect scope key "${input.key}" is already in use.`, 'modules.redirects.duplicateScopeKey')
            return store.createScope({ key: input.key, name: input.name.trim(), ...(input.description?.trim() ? { description: input.description.trim() } : {}) })
          })
        } catch (error) { return asRedirectFailure(error) }
      },
      async update(id, input) {
        try {
          validateScopeDetails(input)
          return await database.transaction(async tx => {
            const store = requireStore(tx.redirects)
            const current = await store.findScopeById(id)
            if (!current) throw new OperationError('OPERATION_NOT_FOUND', `Redirect scope "${id}" was not found.`)
            if (current.updatedAt !== input.expectedUpdatedAt) throw new OperationError('CONCURRENCY_CONFLICT', 'This redirect scope changed. Reload it before saving.')
            const saved = await store.updateScope(id, { name: input.name.trim(), ...(input.description?.trim() ? { description: input.description.trim() } : {}) }, input.expectedUpdatedAt)
            if (!saved) throw new OperationError('CONCURRENCY_CONFLICT', 'This redirect scope changed. Reload it before saving.')
            return saved
          })
        } catch (error) { return asRedirectFailure(error) }
      },
      async delete(id) {
        return mutate(async store => {
          const scope = await store.findScopeById(id)
          if (!scope) return false
          if (scope.key === 'default') throw new OperationError('INVALID_OPERATION', 'The default redirect scope cannot be deleted because it preserves the legacy unscoped lookup contract.', { presentation: { key: 'modules.redirects.scopeDefault' } })
          if (configuredScopes.has(scope.key)) throw new OperationError('INVALID_OPERATION', `Redirect scope "${scope.key}" is configured for automatic content paths. Remove that path configuration before deleting the scope.`, { presentation: { key: 'modules.redirects.scopeConfigured' } })
          if (await store.countScopeRules(id)) throw new OperationError('INVALID_OPERATION', `Redirect scope "${scope.key}" still contains rules. Delete or move those rules before deleting the scope.`, { presentation: { key: 'modules.redirects.scopeHasRules' } })
          return store.deleteScope(id)
        })
      },
    },
    async create(input) {
      try {
        const scopeKey = input.scopeKey ?? 'default'
        const normalized = asRecordInput({ ...input, origin: 'manual', scopeId: '' })
        return await mutate(async (store, tx) => {
          const scope = await store.findScopeByKey(scopeKey)
          if (!scope) throw new OperationError('OPERATION_NOT_FOUND', `Redirect scope "${scopeKey}" was not found.`)
          const scoped = { ...normalized, scopeId: scope.id }
          if (await store.findBySource(scope.id, scoped.sourcePath)) throw new RedirectValidationError('A redirect already exists for this source path in this scope.', 'modules.redirects.duplicateSource')
          await assertGraph(store, scope.id, scoped.sourcePath, scoped.destinationPath, scoped.enabled)
          const created = await store.create(scoped)
          await emitRedirectChange(tx.outbox, created, null, created)
          return created
        })
      } catch (error) { return asRedirectFailure(error) }
    },
    async update(id, input) {
      try {
        const normalized = asRecordInput({ ...input, origin: 'manual', scopeId: '' })
        return await mutate(async (store, tx) => {
          const currentRecord = await store.findById(id)
          if (!currentRecord) throw new OperationError('OPERATION_NOT_FOUND', `Redirect "${id}" was not found.`)
          const current = await store.findBySource(currentRecord.scopeId, normalized.sourcePath)
          if (current && current.id !== id) throw new RedirectValidationError('A redirect already exists for this source path.', 'modules.redirects.duplicateSource')
          await assertGraph(store, currentRecord.scopeId, normalized.sourcePath, normalized.destinationPath, normalized.enabled, id)
          if (currentRecord.updatedAt !== input.expectedUpdatedAt) throw new OperationError('CONCURRENCY_CONFLICT', 'This redirect changed. Reload it before saving.')
          const saved = await store.update(id, { ...normalized, scopeId: currentRecord.scopeId }, input.expectedUpdatedAt)
          if (!saved) throw new OperationError('CONCURRENCY_CONFLICT', 'This redirect changed. Reload it before saving.')
          await emitRedirectChange(tx.outbox, saved, currentRecord, saved)
          return saved
        })
      } catch (error) { return asRedirectFailure(error) }
    },
    async delete(id) {
      return mutate(async (store, tx) => {
        const existing = await store.findById(id)
        if (!existing) return false
        const removed = await store.delete(id)
        if (removed) await emitRedirectChange(tx.outbox, existing, existing, null)
        return removed
      })
    },
  }
}

export function validateRedirectConfiguration(configuration: RedirectsConfiguration, modelMap: ReadonlyMap<string, { readonly publishing: boolean; readonly localization?: string; readonly fields?: readonly { readonly path: string }[] }>): void {
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)) throw new OperationError('INVALID_CONFIG', 'Redirects configuration must be an object.')
  if (configuration.paths !== undefined && (!configuration.paths || typeof configuration.paths !== 'object' || Array.isArray(configuration.paths))) throw new OperationError('INVALID_CONFIG', 'Redirects paths must be an object keyed by model ID.')
  for (const [model, pathDefinition] of Object.entries(configuration.paths ?? {})) {
    const entry = modelMap.get(model)
    if (!entry || !entry.publishing) throw new OperationError('INVALID_CONFIG', `Automatic redirects for "${model}" require a registered publishing model.`)
    for (const [scope, pathOptions] of modelPathEntries(pathDefinition)) {
      if (!/^[a-z][a-z0-9-]{0,62}$/.test(scope)) throw new OperationError('INVALID_CONFIG', `Invalid redirect scope key "${scope}" at redirects.paths.${model}.`)
      validatePathOptions(pathOptions, `redirects.paths.${model}.${scope}`, entry.fields ? collectPathFields(entry.fields) : undefined, entry.localization !== 'none')
      validatePrefixes(pathOptions.localePrefixes, `redirects.paths.${model}.${scope}.localePrefixes`)
    }
  }
  validatePrefixes(configuration.localePrefixes, 'redirects.localePrefixes')
}

export function modelPathEntries(definition: RedirectModelPathOptions): readonly (readonly [string, RedirectPathOptions])[] {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) throw new OperationError('INVALID_CONFIG', 'A redirect path definition must be an object.')
  if ('scopes' in definition) {
    if (['path', 'paths', 'getPath', 'localePrefixes'].some(key => Object.hasOwn(definition, key))) throw new OperationError('INVALID_CONFIG', 'A scoped redirect path definition can contain only a scopes map.')
    if (!definition.scopes || typeof definition.scopes !== 'object' || Array.isArray(definition.scopes) || Object.keys(definition.scopes).length === 0) {
      throw new OperationError('INVALID_CONFIG', 'Scoped redirect paths must name at least one scope.')
    }
    return Object.entries(definition.scopes)
  }
  return [['default', definition]]
}

function validatePrefixes(prefixes: Readonly<Record<string, string>> | undefined, path: string): void {
  if (prefixes !== undefined && (!prefixes || typeof prefixes !== 'object' || Array.isArray(prefixes))) throw new OperationError('INVALID_CONFIG', `Locale prefixes at ${path} must be an object.`)
  for (const [locale, prefix] of Object.entries(prefixes ?? {})) {
    if (!/^[A-Za-z0-9-]{2,64}$/.test(locale) || typeof prefix !== 'string' || (prefix !== '' && (!prefix.startsWith('/') || prefix.startsWith('//') || /[?#\\\x00-\x1f\x7f]/.test(prefix)))) {
      throw new OperationError('INVALID_CONFIG', `Invalid locale prefix at ${path} for "${locale}".`)
    }
  }
}

function validatePathOptions(options: RedirectPathOptions, path: string, fieldPaths?: readonly string[], localizable = true): void {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new OperationError('INVALID_CONFIG', `Invalid redirect path options at ${path}.`)
  const modes = ['path', 'paths', 'getPath'].filter(key => Object.hasOwn(options, key) && (options as unknown as Record<string, unknown>)[key] !== undefined)
  if (modes.length !== 1) throw new OperationError('INVALID_CONFIG', `Exactly one path, paths, or getPath option is required at ${path}.`)
  if ('paths' in options && (!options.paths || typeof options.paths !== 'object' || Array.isArray(options.paths) || !Object.keys(options.paths).length)) {
    throw new OperationError('INVALID_CONFIG', `Locale path mappings at ${path}.paths must not be empty.`)
  }
  const templates = 'path' in options ? [options.path] : 'paths' in options ? Object.entries(options.paths).map(([locale, value]) => {
    if (!/^[A-Za-z0-9-]{2,64}$/.test(locale)) throw new OperationError('INVALID_CONFIG', `Invalid locale at ${path}.paths.`)
    if (typeof value !== 'string') throw new OperationError('INVALID_CONFIG', `Invalid locale path at ${path}.paths.${locale}.`)
    return value
  }) : []
  for (const template of templates) {
    if (typeof template !== 'string' || !isValidTemplate(template)) throw new OperationError('INVALID_CONFIG', `Invalid site-relative path template at ${path}.`)
    if (fieldPaths && [...template.matchAll(/\[([A-Za-z_][A-Za-z0-9_.]*)\]/g)].some(([, field]) => !fieldPaths.includes(field!))) {
      throw new OperationError('INVALID_CONFIG', `Path template at ${path} references a field path that is not registered on its model.`)
    }
  }
  if ('paths' in options && !localizable) throw new OperationError('INVALID_CONFIG', `${path}.paths requires a localized model.`)
  if ('getPath' in options && typeof options.getPath !== 'function') throw new OperationError('INVALID_CONFIG', `${path}.getPath must be a function.`)
  validatePrefixes(options.localePrefixes, `${path}.localePrefixes`)
}

type PathField = { readonly path: string; readonly type?: string; readonly fields?: readonly PathField[] }
function collectPathFields(fields: readonly PathField[]): string[] {
  return fields.flatMap(field => [field.path, ...(field.type === 'group' && field.fields ? collectPathFields(field.fields) : [])])
}

function isValidTemplate(template: string): boolean {
  return template.startsWith('/') && !template.startsWith('//') && !/[?#\\\x00-\x1f\x7f]/.test(template) &&
    !template.replace(/\[([A-Za-z_][A-Za-z0-9_.]*)\]/g, '').includes('[') && !template.replace(/\[([A-Za-z_][A-Za-z0-9_.]*)\]/g, '').includes(']')
}

function getPathValue(document: Record<string, unknown>, path: string, locale?: string): unknown {
  let value: unknown = document
  for (const part of path.split('.')) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, part)) return undefined
    value = (value as Record<string, unknown>)[part]
  }
  if (locale && value && typeof value === 'object' && !Array.isArray(value)) value = (value as Record<string, unknown>)[locale]
  return value
}

export function resolveConfiguredPath(options: RedirectPathOptions | undefined, document: Record<string, unknown>, locale: string | undefined, prefixes?: Readonly<Record<string, string>>): string | undefined {
  if (!options) return undefined
  if ('getPath' in options) {
    const value = options.getPath({ document, ...(locale ? { locale } : {}) })
    return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : undefined
  }
  const template = 'paths' in options ? locale ? options.paths[locale] : undefined : options.path
  if (!template || !isValidTemplate(template)) return undefined
  let resolved = template.replace(/\[([A-Za-z_][A-Za-z0-9_.]*)\]/g, (_match, field: string) => {
    const value = getPathValue(document, field, locale)
    return (typeof value === 'string' && value || typeof value === 'number' && Number.isFinite(value)) ? encodeURIComponent(String(value)) : '\0'
  })
  if (resolved.includes('\0')) return undefined
  if (prefixes) {
    if (!locale || !Object.hasOwn(prefixes, locale)) return undefined
    const prefix = prefixes[locale]!
    resolved = resolved === '/' ? prefix || '/' : `${prefix}${resolved}`
  }
  return resolved
}

/** Computes a publication transition without inventing a path for missing localized values. */
export function configuredRedirectTransition(options: RedirectPathOptions, before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined, locale: string | undefined, prefixes?: Readonly<Record<string, string>>): { readonly sourcePath: string; readonly destinationPath: string } | null {
  if (!before || !after) return null
  const previous = resolveConfiguredPath(options, before, locale, prefixes)
  const current = resolveConfiguredPath(options, after, locale, prefixes)
  if (!previous || !current) return null
  const sourcePath = normalizeRedirectSourcePath(previous)
  const destinationPath = normalizeRelativeRedirectPath(current)
  return redirectRequestKey(sourcePath) === redirectRequestKey(destinationPath) ? null : { sourcePath, destinationPath }
}

/** Automatic ownership semantics from payload-redirect: manual rules are immutable to the publisher. */
export interface AutomaticRedirectTransition { readonly scopeId: string; readonly sourcePath: string; readonly destinationPath: string }

/** Resolve every configured scope before writing the publication batch in the caller's transaction. */
export async function persistPublicationRedirects(
  configuration: RedirectsConfiguration | undefined,
  db: Pick<import('aonida/database').DatabaseTransaction, 'redirects' | 'outbox'>,
  model: string,
  transitions: readonly { readonly locale?: string; readonly before?: Record<string, unknown>; readonly after?: Record<string, unknown> }[],
): Promise<void> {
  const automaticPaths = configuration?.paths?.[model]
  if (!automaticPaths) return
  const store = db.redirects
  if (!store) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'The configured database adapter does not provide Redirects storage.')
  if (!await store.isReadCommitted()) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Automatic redirects require PostgreSQL READ COMMITTED transactions.')
  const changes: AutomaticRedirectTransition[] = []
  for (const [scopeKey, pathOptions] of [...modelPathEntries(automaticPaths)].sort(([left], [right]) => left.localeCompare(right))) {
    const scope = await store.findScopeByKey(scopeKey)
    if (!scope) throw new OperationError('INVALID_CONFIG', `Automatic redirects for "${model}" reference unknown redirect scope "${scopeKey}". Create the scope in Dashboard before publishing this content.`)
    const prefixes = pathOptions.localePrefixes ?? (scopeKey === 'default' ? configuration?.localePrefixes : undefined)
    for (const transition of transitions) {
      const change = configuredRedirectTransition(pathOptions, transition.before, transition.after, transition.locale, prefixes)
      if (change) changes.push({ scopeId: scope.id, ...change })
    }
  }
  await persistAutomaticRedirectBatch(store, changes, db.outbox)
}

export async function persistAutomaticRedirectBatch(store: RedirectDatabaseOperations, transitions: readonly AutomaticRedirectTransition[], outbox?: import('../content/public/outbox.js').TransactionalOutbox): Promise<readonly ('created' | 'skipped' | 'updated')[]> {
  if (!transitions.length) return []
  await store.lockGraph()
  const results: Array<'created' | 'skipped' | 'updated'> = []
  for (const transition of transitions) results.push(await persistAutomaticRedirectLocked(store, transition.scopeId, transition.sourcePath, transition.destinationPath, outbox))
  return results
}

export async function persistAutomaticRedirect(store: RedirectDatabaseOperations, scopeId: string, sourcePath: string, destinationPath: string, outbox?: import('../content/public/outbox.js').TransactionalOutbox): Promise<'created' | 'skipped' | 'updated'> {
  await store.lockGraph()
  return persistAutomaticRedirectLocked(store, scopeId, sourcePath, destinationPath, outbox)
}

async function persistAutomaticRedirectLocked(store: RedirectDatabaseOperations, scopeId: string, sourcePath: string, destinationPath: string, outbox?: import('../content/public/outbox.js').TransactionalOutbox): Promise<'created' | 'skipped' | 'updated'> {
  try {
    const source = normalizeRedirectSourcePath(sourcePath)
    const destination = normalizeRelativeRedirectPath(destinationPath)
    const existing = await store.findBySource(scopeId, source)
    if (existing) {
      const identical = existing.origin === 'automatic' && existing.destinationPath === destination && existing.statusCode === 301 && existing.enabled
      if (identical || existing.origin === 'manual') return 'skipped'
      await assertGraph(store, scopeId, source, destination, true, existing.id)
      const updated = await store.update(existing.id, { scopeId, sourcePath: source, destinationPath: destination, statusCode: 301, enabled: true, origin: 'automatic' })
      if (updated) await emitRedirectChange(outbox, updated, existing, updated)
      return 'updated'
    }
    await assertGraph(store, scopeId, source, destination, true)
    const created = await store.create({ scopeId, sourcePath: source, destinationPath: destination, statusCode: 301, enabled: true, origin: 'automatic' })
    await emitRedirectChange(outbox, created, null, created)
    return 'created'
  } catch (error) {
    return asRedirectFailure(error)
  }
}

export async function emitRedirectChange(outbox: import('../content/public/outbox.js').TransactionalOutbox | undefined, identity: RedirectRecord, before: RedirectRecord | null, after: RedirectRecord | null): Promise<void> {
  if (!outbox) return
  const project = (record: RedirectRecord | null) => record ? ({ scopeId: record.scopeId, scopeKey: record.scopeKey, sourcePath: record.sourcePath, destinationPath: record.destinationPath, statusCode: record.statusCode, enabled: record.enabled, origin: record.origin }) : null
  await outbox.append([{ specversion: '1.0', id: crypto.randomUUID(), source: outbox.source, type: 'tbd.cms.redirect.changed.v1',
    time: new Date().toISOString(), subject: `redirect/${identity.id}`,
    data: { change: before === null ? 'created' : after === null ? 'removed' : 'updated', before: project(before), after: project(after) } }])
}

function validateScopeInput(input: RedirectScopeInput, includeKey = true): void {
  if (includeKey && (typeof input.key !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(input.key))) throw new RedirectValidationError('Scope keys must start with a lowercase letter and contain only lowercase letters, digits, or hyphens (63 characters maximum).', 'modules.redirects.invalidScopeKey')
  validateScopeDetails(input)
}

function validateScopeDetails(input: Pick<RedirectScopeInput, 'name' | 'description'>): void {
  if (typeof input.name !== 'string' || !input.name.trim() || [...input.name.trim()].length > 120) throw new RedirectValidationError('Scope names are required and limited to 120 characters.', 'modules.redirects.invalidScopeName')
  if (input.description !== undefined && (typeof input.description !== 'string' || [...input.description.trim()].length > 500)) throw new RedirectValidationError('Scope descriptions are limited to 500 characters.', 'modules.redirects.invalidScopeDescription')
}
