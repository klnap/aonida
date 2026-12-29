import type { CompiledField, CompiledModel } from "aonida/models/schema"
import type { JsonValue } from 'aonida/models'
import type { ContentQueryPlan, ContentDraftGrant, ContentPredicate, ContentProjection } from './types.js'
import type { CursorKey } from 'aonida/execution/pagination-cursor'
import type { ProjectLocalizationState } from "aonida/database"

export type ContentQuery = ContentQueryPlan['queries'][number]

export interface ContentReadContext {
  readonly observe?: (event: string, outcome: string, durationMs: number, count?: number) => void
  readonly allowsLocale?: (model: string, code: string) => boolean
  readonly signal?: AbortSignal | undefined
  readonly deadline: number
  readonly draftGrant?: ContentDraftGrant | undefined
}

export interface ContentQueryResult {
  readonly rows: readonly { readonly value: JsonValue; readonly keys: readonly CursorKey[] }[]
  readonly total?: number
  readonly hasPrev?: boolean
  readonly hasNext?: boolean
}

export interface ContentCursorBoundary {
  readonly keys: readonly CursorKey[]
  readonly reverse: boolean
  readonly inclusive: boolean
}

export interface ContentAssetRecord {
  readonly id: string
  readonly filename: string | null
  readonly mimeType: string | null
  readonly width: number | null
  readonly height: number | null
  readonly duration: number | null
  readonly size: number | null
}

/** Server-only provider locator used to build a configured delivery URL. */
export interface ContentAssetDeliveryRecord extends ContentAssetRecord {
  readonly storage: string
  readonly objectKey: string
}

export interface ContentReadSession {
  localization(): ProjectLocalizationState
  rankedSearch?(queries: readonly ContentQuery[], window: import('aonida/database/postgres/pagination').WindowRequest):
    Promise<import('@aonida/sdk/contracts').Paginated<{ model: string; id: string }, import('@aonida/sdk/contracts').PaginationInput>>
  query(input: ContentQuery, boundary?: ContentCursorBoundary): Promise<ContentQueryResult>
  /** Same authorized findById plan except for IDs. Undefined requests individual execution. */
  queryByIds?(input: ContentQuery, ids: readonly string[]): Promise<ReadonlyMap<string, JsonValue> | undefined>
  visible(model: CompiledModel, ids: readonly string[], locale: string | undefined, draft: boolean): Promise<ReadonlySet<string>>
  assets(model: CompiledModel, ids: readonly string[]): Promise<readonly ContentAssetDeliveryRecord[]>
}

export interface ContentDatabase {
  version?(models: readonly string[]): Promise<string | undefined>
  read<T>(context: ContentReadContext, execute: (session: ContentReadSession) => Promise<T>): Promise<T>
}

export function contentFieldUsage(input: ContentQuery): ReadonlyMap<string, ReadonlySet<string>> {
  const required = new Map<string, Set<string>>()
  const add = (model: string, field: CompiledField) => {
    if (!required.has(model)) required.set(model, new Set())
    required.get(model)!.add(field.path)
  }
  const where = (model: string, test: ContentPredicate | undefined, definition: CompiledModel = input.model): void => {
    if (!test || test.kind === 'identity' || test.kind === 'hierarchy-path') {
      if (test?.kind === 'hierarchy-path') {
        const slug = definition.id === model ? definition.fields.find(field => field.name === 'slug') : undefined
        if (slug) add(model, slug)
      }
      return
    }
    if (test.kind === 'and' || test.kind === 'or') { test.predicates.forEach(child => where(model, child, definition)); return }
    if (test.kind === 'not') { where(model, test.predicate, definition); return }
    if ('field' in test) add(model, test.field)
    if (test.kind === 'relation') where(test.target.id, test.predicate, test.target)
    if (test.kind === 'hierarchy-relation') where(test.target.id, test.predicate, test.target)
    if (test.kind === 'quantifier') {
      where(test.target?.id ?? model, test.predicate, test.target ?? definition)
    }
  }
  const project = (model: string, projection: ContentProjection | undefined, definition: CompiledModel = input.model): void => {
    for (const item of projection?.fields ?? []) {
      if (item.field) add(item.hierarchyOperation === 'inverse' && item.target ? item.target.id : model, item.field)
      if (item.hierarchyOperation === 'path') {
        const slug = definition.id === model ? definition.fields.find(field => field.name === 'slug') : undefined
        if (slug) add(model, slug)
      }
      const target = item.target?.id ?? model
      const targetModel = item.target ?? definition
      project(target, item.projection, targetModel)
      where(target, item.where, targetModel)
      item.sort?.forEach(sort => {
        if (sort.path.join('.') === 'path') {
          const slug = targetModel.id === target ? targetModel.fields.find(field => field.name === 'slug') : undefined
          if (slug) add(target, slug)
        } else add(target, sort.field)
      })
      Object.values(item.blocks ?? {}).forEach(block => project(model, block))
    }
  }
  where(input.model.id, input.where, input.model)
  project(input.model.id, input.projection, input.model)
  input.sort.forEach(sort => {
    if (sort.path.join('.') === 'path') {
      const slug = input.model.fields.find(field => field.name === 'slug')
      if (slug) add(input.model.id, slug)
    } else add(input.model.id, sort.field)
  })
  return required
}
