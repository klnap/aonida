import type { Paginated, PaginationInput } from '@aonida/sdk/contracts'
import { normalizePagination, pageMetadata } from './pagination.js'
import { roleFieldScope, roleReadPermission } from '../auth/index.js'
import type { OperationContext } from './types.js'
import { fail, OperationError } from "aonida/errors"
import { isDocumentId } from 'aonida/models/identity'
import { canonicalLocaleCode, effectiveModelLocales } from '../localization/localization.js'
import type { LocalizationDatabaseOperations } from "aonida/database"
import type { CompiledField, CompiledSchema } from "aonida/models/schema"
import type { Model } from 'aonida/models/types'

export type SearchWeight = 'high' | 'medium' | 'low'
export interface ModelSearch {
  /** A list assigns normal weight, with high weight retained for the title and slug. */
  readonly fields?: readonly string[] | Readonly<Record<string, SearchWeight | false>>
  readonly titleField?: string
  readonly filename?: boolean
}
export type SearchPathStep = { readonly field: string } | { readonly each: true } | { readonly block: string }
export interface CompiledSearchField {
  readonly path: string
  readonly steps: readonly SearchPathStep[]
  readonly localized: boolean
  readonly weight: SearchWeight
  readonly exact?: boolean
  readonly prose: boolean
  readonly primary: boolean
}
export interface CompiledModelSearch {
  readonly titleField?: string
  readonly fields: readonly CompiledSearchField[]
  readonly filename: boolean
}

export const searchFilename = '@filename'

export function compileModelSearch(model: Model, fields: readonly CompiledField[], contributions: readonly string[], administrative = false): CompiledModelSearch | undefined {
  const dashboard = model.admin?.search
  if (administrative && dashboard === false) return undefined
  const exclusions = dashboard ? dashboard.exclude : undefined
  const known = new Set<string>()
  const available = new Map<string, Omit<CompiledSearchField, 'weight' | 'primary'>>()
  function visit(children: readonly CompiledField[], prefix = '', steps: readonly SearchPathStep[] = []): void {
    for (const field of children) {
      const path = prefix ? `${prefix}.${field.name}` : field.name
      known.add(path)
      if (field.encrypted && field.type !== "group" || !field.trackChanges || /password|passwd|secret|credential|token|apiKey|accessKey|privateKey|storageKey|databaseUrl|internalUrl|sessionId|recoveryCode|backupCode|otp|encryptionKey|authHash|signingKey|keyMaterial|connectionString|passphrase|sessionKey|refreshKey|salt$|hash$/i.test(field.name.replace(/[_-]/g, ''))) continue
      if (administrative && field.admin?.condition) continue
      const next = [...steps, { field: field.name }]
      if (field.type === 'group') visit(field.fields ?? [], path, next)
      else if (field.type === 'array') visit(field.fields ?? [], path, [...next, { each: true }])
      else if (field.type === 'blocks') for (const block of field.blocks ?? []) {
        visit(block.fields, `${path}.${block.id}`, [...next, { each: true }, { block: block.id }])
      }
      else if (administrative && ['integer', 'number', 'decimal', 'bigInteger', 'date', 'datetime', 'identifier', 'email', 'url', 'select', 'slug'].includes(field.type)) {
        const exact = ['integer', 'number', 'decimal', 'bigInteger', 'date', 'datetime'].includes(field.type)
        available.set(path, { path, steps: next, localized: field.localized, prose: false, ...(exact && { exact }) })
      } else if ((field.type === 'text' || field.type === 'textarea' || field.type === 'slug' || field.searchText) && field.dataType === 'string' || field.type === 'richText' && field.dataType === 'richText') {
        if (available.has(path)) fail('INVALID_MODEL', `Search path "${model.id}.${path}" is ambiguous.`)
        available.set(path, { path, steps: next, localized: field.localized, prose: field.type === 'richText' })
      }
    }
  }
  visit(fields)
  const invalid = (path: string) => fail('INVALID_MODEL', `Model "${model.id}" has an invalid or ineligible search field "${path}".`)
  if (!administrative) for (const path of contributions) if (!available.has(path)) invalid(path)
  if (administrative) {
    if (dashboard !== undefined && (!dashboard || typeof dashboard !== 'object' || Array.isArray(dashboard) ||
      Object.keys(dashboard).some(key => key !== 'exclude'))) invalid('dashboard.search')
    if (exclusions !== undefined && (!Array.isArray(exclusions) || new Set(exclusions).size !== exclusions.length ||
      exclusions.some(path => !known.has(path) && !(path === searchFilename && 'upload' in model && model.upload)))) invalid('dashboard.search.exclude')
    const excluded = new Set(exclusions || [])
    const primaryFields = fields.filter(field => available.has(field.name) && ['text', 'textarea', 'slug'].includes(field.type))
    const preferred = model.useAsTitle ?? (model.search && model.search.titleField)
    const title = primaryFields.find(field => field.name === preferred) ?? primaryFields.find(field => ['title', 'name', 'label'].includes(field.name)) ?? primaryFields[0]
    const selected = [...available.values()].filter(field => ![...excluded].some(path => field.path === path || field.path.startsWith(path + '.')))
    return {
      ...(title && !excluded.has(title.name) ? { titleField: title.name } : {}),
      fields: selected.map(field => {
        const primary = field.path === title?.name || field.path === 'slug'
        return { ...field, primary, weight: primary ? 'high' : field.prose ? 'low' : 'medium' }
      }),
      filename: 'upload' in model && Boolean(model.upload) && !excluded.has(searchFilename),
    }
  }
  if (model.search === false) return undefined
  const options = model.search
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !['fields', 'titleField', 'filename'].includes(key)))) invalid('search')
  const upload = 'upload' in model && Boolean(model.upload)
  if (options?.filename !== undefined && (!upload || typeof options.filename !== 'boolean')) invalid('filename')
  const primaryFields = fields.filter(field => {
    const candidate = available.get(field.name)
    return candidate && !candidate.prose && (field.type === 'text' || field.type === 'textarea' || field.type === 'slug' || field.name === options?.titleField)
  })
  const titleField = options?.titleField ?? primaryFields.find(field => field.name === model.useAsTitle)?.name ?? primaryFields.find(field => ['title', 'name', 'label'].includes(field.name))?.name ?? primaryFields[0]?.name
  if (titleField !== undefined && !primaryFields.some(field => field.name === titleField)) invalid(String(titleField))
  const slug = primaryFields.find(field => field.name === 'slug')?.name
  const primary = (path: string) => path === titleField || path === slug
  const selected = new Map<string, SearchWeight>()
  const declarations = options?.fields
  if (declarations !== undefined && (!declarations || typeof declarations !== 'object')) invalid('fields')
  if (declarations === undefined) {
    for (const path of [titleField, slug, ...contributions]) if (path) selected.set(path, primary(path) ? 'high' : 'medium')
  } else {
    const entries = Array.isArray(declarations)
      ? declarations.map(path => [path, primary(path) ? 'high' : 'medium'] as const)
      : Object.entries(declarations)
    const seen = new Set<string>()
    for (const [path, weight] of entries) {
      if (!available.has(path) || seen.has(path) || weight !== false && weight !== 'high' && weight !== 'medium' && weight !== 'low') invalid(String(path))
      seen.add(path)
      if (weight !== false) selected.set(path, weight)
    }
    for (const path of contributions) if (!seen.has(path)) selected.set(path, primary(path) ? 'high' : 'medium')
  }
  if (selected.size > 64) invalid('more than 64 configured search fields')
  return {
    ...(titleField && selected.has(titleField) ? { titleField } : {}),
    fields: [...selected].map(([path, weight]) => ({ ...available.get(path)!, weight, primary: primary(path) })),
    filename: upload && options?.filename !== false,
  }
}

/** Enforced in PostgreSQL before matching, ranking and limiting. Missing grants deny access. */
export function administrativeFields(model: CompiledSchema['models'][number], models: CompiledSchema['models'], context?: OperationContext) {
  const search = model.adminSearch
  if (!search) return []
  const authorization = context?.authorization
  if (context?.actor && !authorization) return []
  const restricted = authorization && !authorization.superAdmin
  const grants = restricted && context?.actor?.type === 'user'
    ? roleFieldScope(model, models, authorization.permissions) : restricted ? authorization.permissions : undefined
  const paths = search.fields.filter(field => {
    if (!grants) return true
    let path = ''
    let block: string | undefined
    for (const step of field.steps) {
      if ('block' in step) block = step.block
      if ('field' in step) {
        path = path ? path + '.' + step.field : step.field
        if (!roleReadPermission(model.id, path, grants, block)) return false
      }
    }
    return true
  }).map(field => field.path)
  if (search.filename && !restricted) paths.push(searchFilename)
  return paths
}

export interface SearchGrant {
  readonly model: string
  readonly fields: readonly string[]
  readonly matchIdentity: boolean
  /** Explicit whole-model access or an allowlist of logical IDs. An empty list denies the model. */
  readonly ids: 'all' | readonly string[]
}
export interface ApplicationSearchInput<Name extends string = string> {
  readonly highlight?: boolean
  readonly query: string
  readonly model?: Name | readonly Name[]
  readonly stage?: 'draft' | 'published'
  readonly locale?: string
  readonly pagination?: PaginationInput
  readonly signal?: AbortSignal
}
export type ApplicationSearchResult<Name extends string = string, P = PaginationInput> = Paginated<{
  readonly model: Name
  readonly meta?: { readonly highlights: import('@aonida/sdk/contracts').SearchHighlights }
  readonly data: Omit<ContentSearchHit, 'tier' | 'relevance' | 'model'>
}, P>

export interface GroupOptions {
  readonly pagination?: PaginationInput
  readonly where?: import('./types.js').Where
  readonly sort?: string | readonly string[]
  readonly select?: Readonly<Record<string, true>>
}
export interface GroupSearchInput extends Omit<ApplicationSearchInput, 'model'> {
  readonly groupBy: 'model'
  readonly model: Readonly<Record<string, GroupOptions>>
}
export interface GroupSearchResult {
  readonly meta?: { readonly highlights: Readonly<Partial<Record<string, readonly import('@aonida/sdk/contracts').SearchHighlights[]>>> }
  readonly results: Readonly<Record<string, readonly import('./types.js').LocalDocument[]>>
  readonly pagination: Readonly<Record<string, import('./types.js').FindResult['pagination']>>
}

export interface ContentSearchInput {
  readonly query: string
  readonly stage: 'draft' | 'published'
  readonly locale?: string
  readonly allLocales?: boolean
  readonly scope?: 'all' | 'media' | { readonly model: string }
  readonly visibility: { readonly grants: readonly SearchGrant[]; readonly actor?: OperationContext['actor']; readonly authorization?: OperationContext['authorization'] }
  readonly pagination?: PaginationInput
  readonly signal?: AbortSignal
}
export interface ContentSearchHit {
  readonly kind: 'document' | 'singleton' | 'media'
  readonly model: string
  readonly id: string
  readonly title: string
  readonly locale?: string
  readonly tier: number
  readonly relevance: number
}
export type ContentSearchResult = Paginated<ContentSearchHit, PaginationInput>
export interface SearchDatabaseInput {
  readonly query: string
  readonly exactId?: string
  readonly stage: ContentSearchInput['stage']
  readonly locales: readonly string[]
  /** Effective registered locale set per model for this operation. */
  readonly modelLocales: Readonly<Record<string, readonly string[]>>
  readonly allLocales: boolean
  readonly grants: readonly SearchGrant[]
  readonly window: import('aonida/database/postgres/pagination').WindowRequest
  readonly signal?: AbortSignal
}
export type SearchDatabase = (input: SearchDatabaseInput) => Promise<ContentSearchResult>

export function createContentSearch(schema: CompiledSchema, execute: SearchDatabase | undefined, localization: LocalizationDatabaseOperations | undefined, options?: import('./public/types.js').ContentAPIOptions) {
  return async (input: ContentSearchInput): Promise<ContentSearchResult> => {
    input.signal?.throwIfAborted()
    if (typeof input.query !== 'string' || input.query.length > 120 || input.query.includes('\0') ||
        (input.query.match(/[\p{L}\p{M}\p{N}]+/gu)?.length ?? 0) > 16) {
      fail('QUERY_VALIDATION_ERROR', 'Enter at most 120 characters and 16 search terms.')
    }
    if (input.stage !== 'draft' && input.stage !== 'published') fail('QUERY_VALIDATION_ERROR', 'Invalid search perspective.')
    const state = await localization?.read()
    if (!state?.initialized || !state.defaultLocale) throw new OperationError('PROJECT_NOT_INITIALIZED', 'Initialize the project before searching content.')
    let explicitLocale: string | undefined
    if (input.locale !== undefined) {
      try { explicitLocale = canonicalLocaleCode(input.locale) }
      catch { fail('INVALID_LOCALIZATION', 'Search locale is invalid.') }
      if (!state.locales.some(item => item.code === explicitLocale)) fail('INVALID_LOCALIZATION', 'Search locale is not registered.')
    }
    const scope = input.scope && typeof input.scope === 'object' ? input.scope.model : undefined
    if (input.scope !== undefined && input.scope !== 'all' && input.scope !== 'media' && (typeof scope !== 'string' || !scope)) {
      fail('QUERY_VALIDATION_ERROR', 'Invalid search scope.')
    }
    const eligible = schema.models.filter(model => model.adminSearch && (input.stage === 'draft' || model.publishing))
    const grants = new Map(input.visibility.grants.map(grant => [grant.model, grant]))
    let scoped = eligible.filter(model => grants.has(model.id) && (scope !== undefined ? model.id === scope : input.scope !== 'media' || model.upload))
    if (scope !== undefined && !scoped.length) fail('QUERY_VALIDATION_ERROR', 'The requested search scope is unavailable.')
    const effective = new Map(scoped.map(model => [model.id, effectiveModelLocales(model, state)]))
    if (explicitLocale && scope !== undefined) {
      const model = scoped[0]!
      if (model.localization !== 'none' && !effective.get(model.id)!.includes(explicitLocale)) fail('INVALID_LOCALIZATION', `Locale "${explicitLocale}" is not available for model "${model.id}".`)
    }
    if (!explicitLocale && !input.allLocales && scope !== undefined) {
      const model = scoped[0]!
      if (model.localization !== 'none' && !effective.get(model.id)!.includes(state.defaultLocale)) {
        throw new OperationError('INVALID_LOCALIZATION', `The global default locale is not available for model "${model.id}". Choose an explicit locale.`, { errorReason: 'localeRequired' })
      }
    }
    const requestedByModel = new Map<string, readonly string[]>()
    for (const model of scoped) {
      if (model.localization === 'none') { requestedByModel.set(model.id, []); continue }
      const allowed = effective.get(model.id)!
      const requested = input.allLocales ? allowed : [explicitLocale ?? state.defaultLocale].filter(locale => allowed.includes(locale))
      requestedByModel.set(model.id, requested)
    }
    if (scope !== undefined && scoped[0]!.localization !== 'none' && requestedByModel.get(scoped[0]!.id)!.length === 0) {
      fail('INVALID_LOCALIZATION', `Locale "${explicitLocale ?? state.defaultLocale}" is not available for model "${scoped[0]!.id}".`)
    }
    if (input.scope !== 'media' && scope === undefined) {
      scoped = scoped.filter(model => model.localization === 'none' || requestedByModel.get(model.id)!.length > 0)
    }
    const modelLocales = Object.fromEntries(scoped.map(model => [model.id, requestedByModel.get(model.id) ?? []]))
    const locales = [...new Set(scoped.flatMap(model => modelLocales[model.id] ?? []))]
    if (scoped.length > 512 || locales.length > 64 || scoped.reduce((total, model) => {
      const { ids } = grants.get(model.id)!
      return total + (ids === 'all' ? 0 : ids.length)
    }, 0) > 2048) {
      throw new OperationError('SEARCH_INCOMPLETE', 'Search scope exceeds supported limits. Narrow the scope or choose one locale.')
    }
    if ('limit' in input || 'page' in input) fail('QUERY_VALIDATION_ERROR', 'Use pagination to provide page and limit.')
    const plan = normalizePagination(input.pagination, options?.pagination, 50)
    const effectiveGrants = scoped.flatMap(model => {
      const grant = grants.get(model.id)!
      const search = model.adminSearch!
      const fields = [...search.fields.map(field => field.path), ...(search.filename ? [searchFilename] : [])].filter(path => grant.fields.includes(path))
      if (grant.ids.length === 0 || !fields.length && grant.matchIdentity !== true) return []
      return [{ model: model.id, fields, matchIdentity: grant.matchIdentity === true, ids: grant.ids }]
    })
    const query = input.query.trim()
    if (!/[\p{L}\p{N}]/u.test(query) || !effectiveGrants.length) return { results: [], pagination: pageMetadata(plan, 0, { total: 0, prev: false, next: false }) }
    if (!execute) throw new OperationError('SEARCH_UNAVAILABLE', 'The configured adapter does not provide content search.')
    return execute({ query, stage: input.stage, locales, modelLocales, allLocales: input.allLocales === true, grants: effectiveGrants,
      window: { plan, secret: options?.cursorSecret, binding: { operation: 'search', query, stage: input.stage, modelLocales,
        allLocales: input.allLocales === true, grants: effectiveGrants, actor: input.visibility.actor, authorization: input.visibility.authorization } },
      ...(isDocumentId(query) ? { exactId: query } : {}),
      ...(input.signal ? { signal: input.signal } : {}) })
  }
}

