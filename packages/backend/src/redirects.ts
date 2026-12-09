import { OperationError } from './errors.js'
import type { RedirectDatabaseOperations, RedirectListQuery, RedirectRecord, RedirectRecordInput } from './database/types.js'
import type { Module, RedirectPathOptions, RedirectsConfiguration } from './types.js'

export const MAX_REDIRECT_CHAIN_HOPS = 1000
const graphLockKey = 'aonida:redirect-rule-graph'

export class RedirectValidationError extends Error {
  constructor(message: string) { super(message); this.name = 'RedirectValidationError' }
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
  if (!trimmed) throw new RedirectValidationError('A source and destination path are required.')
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
  if (normalized.includes('#')) throw new RedirectValidationError('A redirect source cannot contain a fragment.')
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
  if (sourcePath === destinationPath) throw new RedirectValidationError('A redirect cannot point to itself.')
  if (input.statusCode !== 301 && input.statusCode !== 302) throw new RedirectValidationError('Redirect status must be 301 or 302.')
  return { sourcePath, destinationPath, statusCode: input.statusCode }
}

function asRedirectFailure(error: unknown): never {
  if (error instanceof RedirectValidationError) throw new OperationError('INVALID_OPERATION', error.message)
  throw error
}

function requireStore(store: RedirectDatabaseOperations | undefined): RedirectDatabaseOperations {
  if (!store) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'The configured database adapter does not provide Redirects storage.')
  return store
}

async function assertGraph(store: RedirectDatabaseOperations, source: string, destination: string, enabled: boolean, excludeId?: string): Promise<void> {
  if (!enabled) return
  const sourceKey = redirectRequestKey(source)
  let current = redirectRequestKey(destination)
  if (current === sourceKey) throw new RedirectValidationError('The enabled redirect would create a cycle.')
  const visited = new Set<string>()
  let hops = 1
  for (;;) {
    if (hops > MAX_REDIRECT_CHAIN_HOPS) throw new RedirectValidationError(`Redirect chain cannot be verified beyond ${MAX_REDIRECT_CHAIN_HOPS} hops.`)
    if (visited.has(current)) throw new RedirectValidationError('The destination already enters a cyclic redirect chain.')
    visited.add(current)
    const rule = await store.findBySource(current)
    if (!rule || !rule.enabled || rule.id === excludeId) return
    const next = redirectRequestKey(rule.destinationPath)
    if (next === sourceKey) throw new RedirectValidationError('The enabled redirect would create a cycle.')
    current = next
    hops++
  }
}

function asRecordInput(input: Omit<RedirectRecordInput, 'sourcePath' | 'destinationPath' | 'statusCode'> & { sourcePath: string; destinationPath: string; statusCode: number }): RedirectRecordInput {
  const path = validateInput(input)
  const notes = input.notes?.trim()
  if (notes !== undefined && [...notes].length > 2000) throw new RedirectValidationError('Editorial notes must be 2,000 characters or fewer.')
  return { ...path, enabled: input.enabled, origin: input.origin, ...(notes ? { notes } : {}) }
}

export interface RedirectResolveResult { readonly destinationPath: string; readonly statusCode: 301 | 302 }
export interface RedirectAPI {
  list(input: RedirectListQuery): Promise<{ readonly items: readonly RedirectRecord[]; readonly total: number }>
  resolve(path: string): Promise<RedirectResolveResult | null>
  create(input: Omit<RedirectRecordInput, 'origin'>): Promise<RedirectRecord>
  update(id: string, input: Omit<RedirectRecordInput, 'origin'> & { readonly expectedUpdatedAt: string }): Promise<RedirectRecord>
  delete(id: string): Promise<boolean>
}

export function createRedirectAPI(database: { transaction<T>(callback: (tx: { redirects?: RedirectDatabaseOperations; outbox?: import('./content/outbox.js').TransactionalOutbox }) => Promise<T>): Promise<T>; redirects?: RedirectDatabaseOperations }, enabled: boolean): RedirectAPI | undefined {
  if (!enabled) return undefined
  const list = (input: RedirectListQuery) => requireStore(database.redirects).list(input)
  const resolve = async (path: string): Promise<RedirectResolveResult | null> => {
    try { return await requireStore(database.redirects).resolve(redirectRequestKey(path)) }
    catch (error) { return asRedirectFailure(error) }
  }
  const mutate = <T>(work: (store: RedirectDatabaseOperations, tx: { redirects?: RedirectDatabaseOperations; outbox?: import('./content/outbox.js').TransactionalOutbox }) => Promise<T>) => database.transaction(async tx => {
    const store = requireStore(tx.redirects)
    if (!await store.isReadCommitted()) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Redirect graph writes require PostgreSQL READ COMMITTED transactions.')
    await store.lockGraph()
    return work(store, tx)
  })
  return {
    list,
    resolve,
    async create(input) {
      try {
        const normalized = asRecordInput({ ...input, origin: 'manual' })
        return await mutate(async (store, tx) => {
          if (await store.findBySource(normalized.sourcePath)) throw new RedirectValidationError('A redirect already exists for this source path.')
          await assertGraph(store, normalized.sourcePath, normalized.destinationPath, normalized.enabled)
          const created = await store.create(normalized)
          await emitRedirectChange(tx.outbox, created, null, created)
          return created
        })
      } catch (error) { return asRedirectFailure(error) }
    },
    async update(id, input) {
      try {
        const normalized = asRecordInput({ ...input, origin: 'manual' })
        return await mutate(async (store, tx) => {
          const current = await store.findBySource(normalized.sourcePath)
          if (current && current.id !== id) throw new RedirectValidationError('A redirect already exists for this source path.')
          const currentRecord = await store.findById(id)
          if (!currentRecord) throw new OperationError('OPERATION_NOT_FOUND', `Redirect "${id}" was not found.`)
          await assertGraph(store, normalized.sourcePath, normalized.destinationPath, normalized.enabled, id)
          if (currentRecord.updatedAt !== input.expectedUpdatedAt) throw new OperationError('CONCURRENCY_CONFLICT', 'This redirect changed. Reload it before saving.')
          const saved = await store.update(id, normalized, input.expectedUpdatedAt)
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

export function redirectsModule(configuration: RedirectsConfiguration = {}): Module {
  return { id: 'redirects', redirects: configuration, permissions: [
    { id: 'redirects:read', resource: 'redirects', action: 'read', label: 'Read redirects', group: 'redirects' },
    { id: 'redirects:create', resource: 'redirects', action: 'create', label: 'Create redirects', group: 'redirects' },
    { id: 'redirects:update', resource: 'redirects', action: 'update', label: 'Update redirects', group: 'redirects' },
    { id: 'redirects:delete', resource: 'redirects', action: 'delete', label: 'Delete redirects', group: 'redirects' },
    { id: 'redirects:resolve', resource: 'redirects', action: 'resolve', label: 'Resolve redirects', group: 'redirects' },
  ], dashboardTranslations: { en: {
    title: 'Redirects', create: 'Create redirect', edit: 'Edit redirect', source: 'Source path', destination: 'Destination path',
    status: 'Status', origin: 'Origin', enabled: 'Enabled', updated: 'Updated', actions: 'Actions', save: 'Save redirect', cancel: 'Cancel',
    notes: 'Editorial notes', preview: 'Preview', sourcePlaceholder: '/old-path', destinationPlaceholder: '/new-path',
    relativeOnly: 'Redirect destinations must be site-relative paths.', ownership: 'Editing an automatic rule changes its ownership to manual.',
    noRules: 'No redirects yet', noMatches: 'No matching redirects', search: 'Search redirects', statusFilter: 'Filter by status',
    originFilter: 'Filter by origin', enabledFilter: 'Filter by enabled state', allStatuses: 'All statuses', allOrigins: 'All origins',
    allEnabled: 'Enabled and disabled', manual: 'Manual', automatic: 'Automatic', permanent: 'Permanent', temporary: 'Temporary',
    delete: 'Delete', deleteTitle: 'Delete redirect?', deleteSelected: 'Delete {{count}} selected redirect rules?',
    deleteSelectedButton: 'Delete selected ({{count}})', bulkOutcome: '{{deleted}} deleted; {{unknown}} need review. No uncertain request was retried.',
    previewEmpty: 'Enter both paths to preview the redirect.', originLabel: 'Origin: {{origin}}', disabled: 'Disabled', yes: 'Yes',
    of: 'of', results: 'redirects', pages: 'pages', previous: 'Previous', next: 'Next',
    readPermission: 'Read redirect rules', createPermission: 'Create manual redirects', updatePermission: 'Update redirects',
    deletePermission: 'Delete redirects', resolvePermission: 'Resolve redirects',
  } } }
}

export function validateRedirectConfiguration(configuration: RedirectsConfiguration, modelMap: ReadonlyMap<string, { readonly publishing: boolean; readonly localization?: string; readonly fields?: readonly { readonly path: string }[] }>): void {
  for (const [model, pathOptions] of Object.entries(configuration.paths ?? {})) {
    const entry = modelMap.get(model)
    if (!entry || !entry.publishing) throw new OperationError('INVALID_CONFIG', `Automatic redirects for "${model}" require a registered publishing model.`)
    validatePathOptions(pathOptions, `redirects.paths.${model}`, entry.fields ? collectPathFields(entry.fields) : undefined, entry.localization !== 'none')
  }
  for (const [locale, prefix] of Object.entries(configuration.localePrefixes ?? {})) {
    if (!/^[A-Za-z0-9-]{2,64}$/.test(locale) || (prefix !== '' && (!prefix.startsWith('/') || prefix.startsWith('//') || /[?#\\\x00-\x1f\x7f]/.test(prefix)))) {
      throw new OperationError('INVALID_CONFIG', `Invalid locale prefix for "${locale}".`)
    }
  }
}

function validatePathOptions(options: RedirectPathOptions, path: string, fieldPaths?: readonly string[], localizable = true): void {
  const templates = 'path' in options ? [options.path] : 'paths' in options ? Object.entries(options.paths).map(([locale, value]) => {
    if (!/^[A-Za-z0-9-]{2,64}$/.test(locale)) throw new OperationError('INVALID_CONFIG', `Invalid locale at ${path}.paths.`)
    return value
  }) : []
  for (const template of templates) {
    if (!isValidTemplate(template)) throw new OperationError('INVALID_CONFIG', `Invalid site-relative path template at ${path}.`)
    if (fieldPaths && [...template.matchAll(/\[([A-Za-z_][A-Za-z0-9_.]*)\]/g)].some(([, field]) => !fieldPaths.includes(field!))) {
      throw new OperationError('INVALID_CONFIG', `Path template at ${path} references a field path that is not registered on its model.`)
    }
  }
  if ('paths' in options && !localizable) throw new OperationError('INVALID_CONFIG', `${path}.paths requires a localized model.`)
  if ('getPath' in options && typeof options.getPath !== 'function') throw new OperationError('INVALID_CONFIG', `${path}.getPath must be a function.`)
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

/** Automatic ownership semantics from payload-redirect: manual rules are immutable to the publisher. */
export async function persistAutomaticRedirect(store: RedirectDatabaseOperations, sourcePath: string, destinationPath: string, outbox?: import('./content/outbox.js').TransactionalOutbox): Promise<'created' | 'skipped' | 'updated'> {
  try {
    const source = normalizeRedirectSourcePath(sourcePath)
    const destination = normalizeRelativeRedirectPath(destinationPath)
    await store.lockGraph()
    const existing = await store.findBySource(source)
    if (existing) {
      const identical = existing.origin === 'automatic' && existing.destinationPath === destination && existing.statusCode === 301 && existing.enabled
      if (identical || existing.origin === 'manual') return 'skipped'
      await assertGraph(store, source, destination, true, existing.id)
      const updated = await store.update(existing.id, { sourcePath: source, destinationPath: destination, statusCode: 301, enabled: true, origin: 'automatic' })
      if (updated) await emitRedirectChange(outbox, updated, existing, updated)
      return 'updated'
    }
    await assertGraph(store, source, destination, true)
    const created = await store.create({ sourcePath: source, destinationPath: destination, statusCode: 301, enabled: true, origin: 'automatic' })
    await emitRedirectChange(outbox, created, null, created)
    return 'created'
  } catch (error) {
    return asRedirectFailure(error)
  }
}

export async function emitRedirectChange(outbox: import('./content/outbox.js').TransactionalOutbox | undefined, identity: RedirectRecord, before: RedirectRecord | null, after: RedirectRecord | null): Promise<void> {
  if (!outbox) return
  const project = (record: RedirectRecord | null) => record ? ({ sourcePath: record.sourcePath, destinationPath: record.destinationPath, statusCode: record.statusCode, enabled: record.enabled, origin: record.origin }) : null
  await outbox.append([{ specversion: '1.0', id: crypto.randomUUID(), source: outbox.source, type: 'tbd.cms.redirect.changed.v1',
    time: new Date().toISOString(), subject: `redirect/${identity.id}`,
    data: { change: before === null ? 'created' : after === null ? 'removed' : 'updated', before: project(before), after: project(after) } }])
}
