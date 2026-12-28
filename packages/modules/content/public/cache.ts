import { createCacheCoordinator, type CacheProvider } from 'aonida/database'
import type { CompiledSchema } from 'aonida/models/schema'
import { contentFieldUsage } from './database.js'
import type { ContentPlannedQuery, ContentQueryPlan } from './types.js'
import { cursorContext } from 'aonida/execution/pagination-cursor'

export type { CacheProvider as ContentCacheProvider, CacheOptions as ContentCacheOptions, CacheStore as ContentCacheStore } from 'aonida/database'

const scalar = new Set(['text','textarea','number','boolean','date','datetime','select','slug','email','relationship'])
export function readDependencies(query: ContentPlannedQuery, schema: CompiledSchema) {
  if (query.draft || query.search !== undefined || query.order || query.pagination?.mode === 'cursor') return
  const ids = new Set([query.model.id])
  for (const [model, fields] of contentFieldUsage(query)) {
    ids.add(model)
    const source = schema.models.find(m => m.id === model)
    for (const path of fields) {
      const field = source?.fields.find(f => f.path === path)
      if (!field || !scalar.has(field.type) || field.rendererModule || field.opaqueReferences) return
      if (field.relationTo) ids.add(field.relationTo)
    }
  }
  for (const id of ids) {
    const model = schema.models.find(m => m.id === id)
    if (!model?.contentPublic || model.access || model.upload || model.hierarchy || model.orderable || model.path) return
  }
  return [...ids].sort()
}

export type ContentCacheStats = ReturnType<ReturnType<typeof createContentCache>['stats']>

export function createContentCache(provider: CacheProvider, schema: CompiledSchema, encryption?: import('aonida/database').Protection, logger?: import('aonida/logging').Logger): ReturnType<typeof createCacheCoordinator<ContentQueryPlan>> {
  return createCacheCoordinator<ContentQueryPlan>(provider, {
    namespace: 'content', ...(logger && { logger }), ...(encryption && { encryption }),
    representation: 'content-json-4',
    dependencies: plan => plan.composite ? undefined : readDependencies(plan.queries[0]!, schema),
    identity: cursorContext,
  })
}
