import { canReadLocalComputation } from '../computation.js'
import { allowsPublicMedia, resolvePublicMediaUrl } from './media-delivery.js'
import { isDocumentId } from 'aonida/models/identity'
import type { ContentAssetRecord } from './database.js'
import { OperationError } from "aonida/errors"
import type { CompiledField, CompiledSchema } from "aonida/models/schema"
import type { RichTextFeatureDefinition } from 'aonida/models/types'
import type { JsonValue } from 'aonida/models'
import { cursorContext, decodeCursor, encodeCursor } from 'aonida/execution/pagination-cursor'
import type { CursorKey } from 'aonida/execution/pagination-cursor'
import { readDependencies } from './cache.js'
import { contentFieldUsage } from './database.js'
import type { ContentDatabase, ContentQuery, ContentQueryResult } from './database.js'
import type { LocalizationDatabaseOperations } from "aonida/database"
import { createContentQueryPlan, resolveContentPlanLocales } from './plan.js'
import { createPublicProjection } from './projection.js'
import { effectiveModelLocales } from '../../localization/localization.js'
import { ContentError, CONTENT_QUERY_LIMITS } from './types.js'
import type { ContentAPIOptions, ContentExecutionContext, ContentQueryRequest } from './types.js'
import type { RedirectDatabaseOperations } from "aonida/database"
import type { ContentRedirectRequest, ContentRedirectResult } from '@aonida/sdk/contracts'
import { redirectRequestKey } from '../../redirects/redirects.js'
import { searchHighlights } from '../search-highlights.js'
import { pageMetadata } from 'aonida/models/pagination'

export interface ContentAPI {
  readonly cursorAvailable?: boolean
  /** Public, non-sensitive runtime locale configuration for frontend discovery. */
  getLocalizationConfig(): Promise<{ readonly defaultLocale: string; readonly locales: readonly { readonly code: string; readonly label: string; readonly direction: 'ltr' | 'rtl' }[]; readonly models: readonly { readonly model: string; readonly locales: readonly string[] }[] }>
  /** Resolve one eligible asset for a deployment-owned public delivery route. */
  resolvePublicMedia(resource: { model: string; id: string }, signal?: AbortSignal): Promise<(ContentAssetRecord & { url: string }) | null>
  query(input: ContentQueryRequest, context?: ContentExecutionContext): Promise<JsonValue>
  resolveRedirect?(request: string | ContentRedirectRequest, signal?: AbortSignal): Promise<ContentRedirectResult | null>
}

export function createContentAPI(schema: CompiledSchema, database: ContentDatabase | undefined, options: ContentAPIOptions | undefined,
  features: readonly RichTextFeatureDefinition[], localization?: LocalizationDatabaseOperations, redirects?: RedirectDatabaseOperations,
  redirectsEnabled = false, cache?: ReturnType<typeof import('./cache.js').createContentCache>, trace?: import('aonida/logging').Logger): ContentAPI {
  for (const id of options?.publicMediaCollections ?? []) {
    if (!schema.models.some(model => model.id === id && model.upload)) {
      throw new OperationError('INVALID_CONFIG', 'Content API publicMediaCollections must list configured upload collections.')
    }
  }
  const secret = options?.cursorSecret
  if (secret !== undefined && Buffer.byteLength(secret) < 32) throw new OperationError('INVALID_CONFIG', 'The Content API cursor key must contain at least 32 bytes.')
  const visibility = schema.models.filter(model => model.contentPublic).map(model => [model.id, model.localization, model.publishing, model.fields])
  // Queries can wait for one wave of completions. Media and redirect lookups
  // share the active budget but retain their immediate overload response.
  const capacity = 8
  let requests = 0
  let burstRemaining = capacity
  const waiting = new Set<() => boolean>()
  const busy = () => new ContentError(503, 'QUERY_LIMIT', 'Too many Content API requests are in progress.', { limit: capacity })
  function release() {
    // Transfer the slot directly so new arrivals cannot overtake the queue.
    for (const admit of waiting) if (admit()) return
    requests--
    burstRemaining = capacity
  }
  function waitForSlot(deadline: number, signal?: AbortSignal): Promise<void> {
    // Do not refill the queue under sustained saturation. A free slot
    // starts the next burst only once all waiting work has been admitted.
    if (waiting.size >= burstRemaining) throw busy()
    const until = Math.min(deadline, Date.now() + 50)
    return new Promise<void>((resolve, reject) => {
      const finish = (available: boolean) => {
        waiting.delete(admit)
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        const now = Date.now()
        if (signal?.aborted || now >= deadline) reject(new ContentError(504, 'DATABASE_TIMEOUT', 'The content query timed out.'))
        else if (!available || now >= until) reject(busy())
        else { burstRemaining--; resolve(); return true }
        return false
      }
      const admit = () => finish(true)
      const cancel = () => finish(false)
      const timer = setTimeout(cancel, until - Date.now())
      waiting.add(admit)
      signal?.addEventListener('abort', cancel, { once: true })
    })
  }
  return {
    cursorAvailable: Boolean(secret),
    async getLocalizationConfig() {
      if (!localization) throw new ContentError(503, 'INTERNAL_ERROR', 'The public locale configuration is unavailable.')
      let state: Awaited<ReturnType<LocalizationDatabaseOperations['read']>>
      try { state = await localization.read() }
      catch { throw new ContentError(503, 'INTERNAL_ERROR', 'The public locale configuration is unavailable.') }
      if (!state.initialized || !state.defaultLocale) throw new ContentError(503, 'INTERNAL_ERROR', 'The project locale configuration is not initialized.')
      return {
        defaultLocale: state.defaultLocale,
        locales: state.locales.map(({ code, label, direction }) => ({ code, label, direction })),
        models: schema.models.filter(model => model.contentPublic).map(model => ({
          model: model.id,
          locales: effectiveModelLocales(model, state),
        })),
      }
    },
    async resolvePublicMedia(resource, signal) {
      if (!database || !options?.publicMediaUrl || !isDocumentId(resource.id)) return null
      const model = schema.models.find(item => item.id === resource.model && allowsPublicMedia(item, options))
      if (!model) return null
      if (requests >= capacity) throw busy()
      requests++
      try {
        const asset = await database.read({ deadline: Date.now() + CONTENT_QUERY_LIMITS.executionMs, signal },
          async session => (await session.assets(model, [resource.id]))[0])
        if (!asset) return null
        const url = resolvePublicMediaUrl(options.publicMediaUrl, resource, asset)
        return url ? { id: asset.id, filename: asset.filename, mimeType: asset.mimeType, width: asset.width, height: asset.height,
          duration: asset.duration, size: asset.size, url } : null
      } finally {
        release()
      }
    },
    ...(redirectsEnabled ? { async resolveRedirect(request: string | ContentRedirectRequest, signal?: AbortSignal): Promise<ContentRedirectResult | null> {
      if (options?.redirectsPublic !== true) throw new ContentError(404, 'NOT_PUBLIC', 'Redirect lookup is not enabled for public Content API access.')
      if (!redirects) throw new ContentError(503, 'INTERNAL_ERROR', 'Redirect lookup storage is unavailable.')
      const scope = typeof request === 'string' ? 'default' : request.scope
      const path = typeof request === 'string' ? request : request.path
      if (typeof scope !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(scope)) throw new ContentError(400, 'INVALID_REQUEST', 'The redirect scope key is invalid.')
      if (typeof path !== 'string' || [...path].length > 4096) throw new ContentError(400, 'INVALID_REQUEST', 'The redirect path is invalid or too long.')
      let key: string
      try { key = redirectRequestKey(path) }
      catch { throw new ContentError(400, 'INVALID_REQUEST', 'The redirect path must be a valid site-relative path.') }
      if (requests >= capacity) throw busy()
      requests++
      try {
        signal?.throwIfAborted()
        const resolved = await redirects.resolve(scope, key)
        if (!resolved.scopeFound) throw new ContentError(404, 'UNKNOWN_SCOPE', `Redirect scope "${scope}" was not found.`)
        signal?.throwIfAborted()
        return resolved.redirect
      } catch (error) {
        if (error instanceof ContentError) throw error
        if (error instanceof OperationError && error.code === 'OPERATION_NOT_FOUND') throw new ContentError(404, 'UNKNOWN_SCOPE', error.message)
        throw new ContentError(503, 'INTERNAL_ERROR', 'Redirect lookup is temporarily unavailable.', undefined, { cause: error })
      } finally { release() }
    } } : {}),
    async query(input, context = {}) {
      const deadline = Date.now() + CONTENT_QUERY_LIMITS.executionMs
      const draftGrant = context.draftGrant === undefined ? undefined : structuredClone(context.draftGrant)
      const publishableGrants = context.publishableGrants === undefined ? undefined : structuredClone(context.publishableGrants)
      const keyScope = context.keyScope === undefined ? undefined : structuredClone(context.keyScope)
      const planningSchema = publishableGrants ? contentSchemaForKey(schema, publishableGrants, keyScope) : schema
      const internal = { ...(draftGrant ? { draftGrant } : {}), ...(context.signal ? { signal: context.signal } : {}),
        ...(options?.pagination ? { paginationConfig: options.pagination } : {}) }
      const requestPlan = createContentQueryPlan(planningSchema, input, internal)
      if (publishableGrants) for (const query of requestPlan.queries) {
        const grant = publishableGrants.find(entry => entry.model === query.model.id)
        const modelAllowed = keyScope?.models === undefined || keyScope.models === '*' || keyScope.models.includes(query.model.id)
        const grantOperation = query.operation === 'single' ? 'singleton' : query.operation === 'search' ? 'find' : query.operation
        if (!modelAllowed || !grant?.operations.includes(grantOperation)) {
          throw errorAt(query, new ContentError(403, 'CONTENT_KEY_FORBIDDEN', 'This API key does not grant the requested model or operation.'))
        }
      }
      if (!database) throw new ContentError(503, 'INTERNAL_ERROR', 'The Content API database is unavailable.')
      const check = () => {
        if (context.signal?.aborted || Date.now() >= deadline) throw new ContentError(504, 'DATABASE_TIMEOUT', 'The content query timed out.')
        if (draftGrant && requestPlan.queries.some(query => query.draft) && draftGrant.expiresAt <= Date.now()) {
          throw new ContentError(401, 'DRAFT_UNAUTHORIZED', 'The preview grant expired.')
        }
      }
      const requestId = trace && crypto.randomUUID()
      const observe = trace && ((event: string, outcome: string, durationMs: number, count?: number) => {
        try {
          trace({ level: 'debug', component: 'content', event, outcome, durationMs, ...(requestId && { requestId }),
            ...(count === undefined ? {} : event === 'admission' ? { remainingMs: count } : { count }) })
        } catch { /* Diagnostics cannot consume an admission slot. */ }
      })
      const admission = observe ? performance.now() : 0
      const queued = requests >= capacity
      try {
        check()
        if (queued) await waitForSlot(deadline, context.signal)
        else requests++
      } catch (error) {
        observe?.('admission', context.signal?.aborted ? 'cancelled' : error instanceof ContentError && error.status === 503 ? 'overloaded' : 'denied',
          performance.now() - admission)
        throw error
      }
      try {
        observe?.('admission', queued ? 'queued' : 'immediate', performance.now() - admission, Math.max(0, deadline - Date.now()))
        check()
        const load = () => database.read({ ...internal, deadline, ...(observe && { observe }),
          allowsLocale: (model, code) => {
            if (keyScope?.locales && keyScope.locales !== '*' && !keyScope.locales.includes(code)) return false
            if (!publishableGrants) return true
            const grant = publishableGrants.find(entry => entry.model === model)
            return grant?.locales === '*' || grant?.locales.includes(code) === true
          },
        }, async session => {
          const registry = session.localization()
          const plan = resolveContentPlanLocales(requestPlan, registry)
          const routing = registry.locales.some(locale => locale.fallback) ? registry.locales.map(locale => [locale.code, locale.fallback]) : undefined
          if (publishableGrants) for (const query of plan.queries) {
            const grant = publishableGrants.find(entry => entry.model === query.model.id)
            const localeAllowed = keyScope?.locales === undefined || keyScope.locales === '*' || Boolean(query.locale && keyScope.locales.includes(query.locale))
            const grantLocaleAllowed = grant && (grant.locales === '*' || Boolean(query.locale && grant.locales.includes(query.locale)))
            if (!localeAllowed || !grantLocaleAllowed) {
              throw errorAt(query, new ContentError(403, 'CONTENT_KEY_FORBIDDEN', 'This API key does not grant the requested locale.'))
            }
          }
          const prepared = plan.queries.map((query): { query: ContentQuery; binding?: string; boundary?: { keys: readonly CursorKey[]; reverse: boolean; inclusive: boolean } } => {
            if (query.draft && query.search !== undefined) throw errorAt(query, new ContentError(400, 'INVALID_REQUEST', 'Search with draft content is currently unavailable.', { path: 'search' }))
            if (query.draft && draftGrant) {
              const fields = contentFieldUsage(query)
              const locale = query.locale
              for (const grant of draftGrant.resources) {
                if (!grant.fields || grant.locales !== 'all' && (!locale || !grant.locales.includes(locale))) continue
                const required = fields.get(grant.model)
                if (required && [...required].some(name => !grant.fields!.includes(name))) {
                  throw errorAt(query, new ContentError(403, 'DRAFT_UNAUTHORIZED', 'The preview grant does not cover the requested fields.'))
                }
              }
            }
            if (plan.search && !plan.search.groupByModel && plan.queries.length > 1) return { query }
            if (query.pagination?.mode !== 'cursor') return { query }
            if (!secret) throw errorAt(query, new ContentError(503, 'INVALID_CURSOR', 'Cursor pagination is unavailable.'))
            const binding = cursorContext({ ...(routing && { routing }), model: query.model.id, locale: query.locale, where: query.where, search: query.search,
              identity: context.publishableIdentity, sort: query.sort.map(sort => [sort.path, sort.direction, sort.nulls]), order: query.order, draft: query.draft, grant: query.draft ? draftGrant : undefined,
              key: publishableGrants ? [publishableGrants, keyScope] : undefined, visibility })
            const token = query.pagination.after ?? query.pagination.before
            const keys = token === undefined ? undefined : decodeCursor(secret, binding, token,
              1 + query.sort.length + Number(query.search !== undefined && !query.sort.length) + Number(Boolean(query.order)) + Number(!query.sort.some(sort => sort.path.join('.') === 'id')))
            if (token !== undefined && !keys) throw errorAt(query, new ContentError(400, 'INVALID_CURSOR', 'The cursor is invalid for this query.', { path: 'pagination.after' }))
            const reverse = query.pagination.before !== undefined
            return { query, binding, ...(keys ? { boundary: { keys: keys.slice(1), reverse, inclusive: keys[0] === (reverse ? 'before' : 'after') } } : {}) }
          })
          const highlights = (query: ContentQuery, data: JsonValue) => searchHighlights(data, query.search!, query.searchFields ?? [])
          const hit = (query: ContentQuery, data: JsonValue) => ({ model: query.model.id, data,
            ...(plan.search?.highlight ? { meta: { highlights: highlights(query, data) } } : {}) })
          const projection = createPublicProjection(schema, session, options, features)
          if (plan.search && !plan.search.groupByModel && prepared.length > 1) {
            if (!session.rankedSearch || !session.queryByIds) throw new ContentError(503, 'SEARCH_UNAVAILABLE', 'Global search is unavailable.')
            const binding = { ...(routing && { routing }), operation: 'public-search', visibility, publishableGrants, keyScope, identity: context.publishableIdentity,
              models: prepared.map(({ query }) => [query.model.id, query.locale, query.where, query.search, query.searchFields?.map(field => field.path)]) }
            const window = await session.rankedSearch(plan.queries, { binding, secret, plan: plan.search.pagination })
            const values = new Map<string, Map<string, JsonValue>>()
            let bytes = 0
            for (const { query } of prepared) {
              const ids = window.results.filter(hit => hit.model === query.model.id).map(hit => hit.id)
              const documents = new Map<string, JsonValue>()
              values.set(query.model.id, documents)
              for (let i = 0; i < ids.length; i += CONTENT_QUERY_LIMITS.compositeQueries) {
                check()
                const batch = await session.queryByIds({ ...query, operation: 'findById' }, ids.slice(i, i + CONTENT_QUERY_LIMITS.compositeQueries))
                if (!batch) throw responseLimit()
                for (const [id, value] of batch) {
                  bytes += Buffer.byteLength(JSON.stringify(value))
                  if (bytes > CONTENT_QUERY_LIMITS.responseBytes) throw responseLimit()
                  await projection.collect(query, value)
                  documents.set(id, value)
                }
              }
            }
            const projectionStart = observe ? performance.now() : 0
            await projection.load(check)
            const results = await Promise.all(window.results.map(async ({ model, id }) => {
              const query = plan.queries.find(item => item.model.id === model)!
              const value = values.get(model)?.get(id)
              if (value === undefined) throw new Error('Missing ranked document in snapshot.')
              return hit(query, await projection.render(query, value))
            }))
            observe?.('projection', 'success', performance.now() - projectionStart)
            const response = { results, pagination: window.pagination } as JsonValue
            if (Buffer.byteLength(JSON.stringify(response)) > CONTENT_QUERY_LIMITS.responseBytes) throw responseLimit()
            check()
            return response
          }
          // A single plan has one effective grant, session and snapshot. Group
          // only validated branches, never across calls to content.query.
          const groups = new Map<string, { ids: Set<string>; results: Map<string, ContentQueryResult> }>()
          const reads = prepared.map(({ query, binding, boundary }) => {
            if (!plan.composite || !readDependencies(query, schema)) return { query, binding, boundary }
            const { key: _key, id, ...shape } = query
            const signature = cursorContext([shape, boundary])
            let group = groups.get(signature)
            if (!group) {
              group = { ids: new Set(), results: new Map() }
              groups.set(signature, group)
            }
            if (id) group.ids.add(id)
            return { query, binding, boundary, group }
          })
          const acquired: { query: ContentQuery; result: ContentQueryResult; binding?: string; anchor?: readonly CursorKey[] }[] = []
          let acquiredBytes = 0
          for (const { query, binding, boundary, group } of reads) {
            check()
            try {
              if (group && group.ids.size > 1 && session.queryByIds) {
                const values = await session.queryByIds(query, [...group.ids])
                if (values) for (const id of group.ids) {
                  const value = values.get(id)
                  group.results.set(id, { rows: value === undefined ? [] : [{ value, keys: [] }] })
                }
                group.ids.clear()
              }
              const id = query.id ?? ''
              let result = group?.results.get(id)
              if (!result) {
                result = await session.query(query, boundary)
                group?.results.set(id, result)
              }
              if (query.operation === 'findOne' && result.rows.length > 1) {
                throw new ContentError(409, 'FIND_ONE_MULTIPLE', 'More than one document matches findOne.')
              }
              const limit = query.operation === 'find' ? query.pagination?.limit ?? 20 : 1
              for (const { value } of result.rows.slice(0, limit)) {
                acquiredBytes += Buffer.byteLength(JSON.stringify(value))
                if (acquiredBytes > CONTENT_QUERY_LIMITS.responseBytes) throw responseLimit()
                await projection.collect(query, value)
              }
              acquired.push({ query, result, ...(boundary ? { anchor: boundary.keys } : {}), ...(binding ? { binding } : {}) })
            } catch (error) { throw errorAt(query, error) }
          }
          const projectionStart = observe ? performance.now() : 0
          await projection.load(check)
          const payload = await Promise.all(acquired.map(async ({ query, result, binding, anchor }) => {
            try {
              check()
              if (query.operation === 'count') {
                if (result.total === undefined) throw new Error('Content count missing')
                return result.total
              }
              if (query.operation !== 'find') return result.rows[0] ? await projection.render(query, result.rows[0].value) : null
              const page = query.pagination!
              const limit = page.limit
              const selected = result.rows.slice(0, limit)
              const results = await Promise.all(selected.map(row => projection.render(query, row.value)))
              if (page.mode === 'cursor') {
                const hasPrev = result.hasPrev ?? false
                const hasNext = result.hasNext ?? false
                const continuation = (direction: 'before' | 'after') => {
                  const edge = direction === 'before' ? selected[0] : selected.at(-1)
                  return encodeCursor(secret!, binding!, edge ? [null, ...edge.keys] : [direction, ...anchor!])
                }
                const prevCursor = hasPrev ? continuation('before') : null
                const nextCursor = hasNext ? continuation('after') : null
                if ([prevCursor, nextCursor].some(cursor => cursor && Buffer.byteLength(cursor) > CONTENT_QUERY_LIMITS.cursorBytes)) {
                  throw new ContentError(422, 'QUERY_LIMIT', 'The public sort values exceed the cursor size limit.', { limit: CONTENT_QUERY_LIMITS.cursorBytes })
                }
                const pagination = pageMetadata(page, selected.length, { ...(result.total === undefined ? {} : { total: result.total }), prev: hasPrev, next: hasNext,
                  prevCursor, nextCursor })
                return { results, pagination }
              }
              const pagination = pageMetadata(page, selected.length, { ...(result.total === undefined ? {} : { total: result.total }), prev: result.hasPrev ?? false,
                next: result.hasNext ?? result.rows.length > limit })
              return { results, pagination }
            } catch (error) { throw errorAt(query, error) }
          }))
          observe?.('projection', 'success', performance.now() - projectionStart)
          const listings = payload as { results: JsonValue[]; pagination: JsonValue }[]
          const response = (plan.search ? plan.search.groupByModel ? {
            results: Object.fromEntries(acquired.map(({ query }, index) => [query.model.id, listings[index]!.results])),
            pagination: Object.fromEntries(acquired.map(({ query }, index) => [query.model.id, listings[index]!.pagination])),
            ...(plan.search.highlight ? { meta: { highlights: Object.fromEntries(acquired.map(({ query }, index) =>
              [query.model.id, listings[index]!.results.map(data => highlights(query, data))])) } } : {}),
          } : { results: listings[0]!.results.map(data => hit(acquired[0]!.query, data)), pagination: listings[0]!.pagination }
            : plan.composite ? Object.fromEntries(acquired.map(({ query }, index) => [query.key!, payload[index]])) : payload[0]) as JsonValue
          if (Buffer.byteLength(JSON.stringify(response)) > CONTENT_QUERY_LIMITS.responseBytes) throw responseLimit()
          check()
          return response
        })
        if (!cache) return await load()
        const anonymous = !draftGrant && !publishableGrants && !keyScope && options?.anonymous !== false
        // Locale restrictions are checked inside the snapshot. Never skip that check on a hit.
        const partition = !draftGrant && context.publishableIdentity && keyScope?.locales === '*' &&
          publishableGrants?.every(grant => grant.locales === '*')
          ? cursorContext(['publishable', context.publishableIdentity, keyScope, publishableGrants]) : undefined
        return await cache.read(requestPlan, anonymous || partition !== undefined, database, deadline, check, load,
          context.signal, anonymous ? context.onRepresentation : undefined, partition, requestId)
      } catch (error) { throw asContentError(error) }
      finally {
        release()
        observe?.('released', context.signal?.aborted ? 'cancelled' : 'settled', performance.now() - admission)
      }
    },
  }
}

function contentSchemaForKey(schema: CompiledSchema, grants: NonNullable<ContentExecutionContext['publishableGrants']>,
  scope: ContentExecutionContext['keyScope']): CompiledSchema {
  const allowedModel = (model: string) => (scope?.models === undefined || scope.models === '*' || scope.models.includes(model)) && grants.some(grant => grant.model === model)
  const models = schema.models.map(model => {
    const grant = grants.find(candidate => candidate.model === model.id)
    const fieldGrants = new Map((grant?.fields ?? []).map(field => [field.path, field]))
    const fields = restrictFields(model.fields, fieldGrants, model.fields)
    return { ...model, contentPublic: model.contentPublic && allowedModel(model.id), fields }
  })
  return { ...schema, models }
}

function restrictFields(fields: readonly CompiledField[], grants: ReadonlyMap<string, NonNullable<ContentExecutionContext['publishableGrants']>[number]['fields'][number]>, rootFields: readonly CompiledField[]): CompiledField[] {
  return fields.map(field => {
    const grant = grants.get(field.path)
    const dependenciesVisible = canReadLocalComputation(rootFields, field, path => path.split('.').every((_segment, index, parts) => grants.get(parts.slice(0, index + 1).join('.'))?.read === true))
    const content = field.content ? {
      ...field.content,
      public: field.content.public && grant?.read === true && dependenciesVisible,
      filter: field.content.filter && grant?.filter === true ? field.content.filter : [],
      sort: field.content.sort === true && grant?.sort === true,
      search: field.content.search === true && grant?.search === true,
    } : undefined
    return {
      ...field,
      ...(content ? { content } : {}),
      ...(field.fields ? { fields: restrictFields(field.fields, grants, rootFields) } : {}),
      ...(field.blocks ? { blocks: field.blocks.map(block => ({ ...block, fields: restrictFields(block.fields, grants, rootFields) })) } : {}),
    }
  })
}

function responseLimit(): ContentError {
  return new ContentError(422, 'QUERY_LIMIT', 'The response exceeds the content size limit.', { limit: CONTENT_QUERY_LIMITS.responseBytes })
}

function errorAt(query: ContentQuery, error: unknown): ContentError {
  const failure = asContentError(error)
  return query.key ? new ContentError(failure.status, failure.code, failure.message, { ...failure.details, queryKey: query.key }, { cause: failure }) : failure
}

function asContentError(error: unknown): ContentError {
  if (error instanceof ContentError) return error
  const cause = error instanceof Error ? error.cause ?? error : error
  const code = error instanceof OperationError ? error.code : cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
  if (code === '57014' || code === '55P03' || code === 'SEARCH_TIMEOUT') return new ContentError(504, 'DATABASE_TIMEOUT', 'The content query timed out.')
  if (code === 'UNPAGINATED_RESULT_LIMIT_EXCEEDED') return new ContentError(422, code, 'Too many matching resources. Use pagination.')
  if (code === 'INVALID_CURSOR') return new ContentError(400, code, 'Invalid or incompatible pagination cursor.')
  if (code === 'SEARCH_INDEX_INCOMPLETE' || code === 'SEARCH_INCOMPLETE') return new ContentError(503, 'SEARCH_INCOMPLETE', 'The search index is incomplete.')
  if (code === 'SEARCH_UNAVAILABLE') return new ContentError(503, 'SEARCH_UNAVAILABLE', 'Content search is unavailable.')
  if (code === 'QUERY_VALIDATION_ERROR') return new ContentError(400, 'INVALID_REQUEST', 'The search input is invalid.', { path: 'search' })
  return new ContentError(500, 'INTERNAL_ERROR', 'The Content API request failed.', undefined, { cause: error })
}
