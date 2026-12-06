import type { CompiledField, CompiledModel } from '../schema.js'
import type { JsonValue } from '../types.js'
import type { ContentQueryPlan, ContentDraftGrant, ContentPredicate, ContentProjection } from './types.js'
import type { CursorKey } from './cursor.js'
import type { ProjectLocalizationState } from '../database/types.js'

export type ContentQuery = ContentQueryPlan['queries'][number]

export interface ContentReadContext {
  readonly signal?: AbortSignal | undefined
  readonly deadline: number
  readonly draftGrant?: ContentDraftGrant | undefined
}

export interface ContentQueryResult {
  readonly rows: readonly { readonly value: JsonValue; readonly keys: readonly CursorKey[] }[]
  readonly total?: number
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

export interface ContentReadSession {
  localization(): ProjectLocalizationState
  query(input: ContentQuery, after?: readonly CursorKey[]): Promise<ContentQueryResult>
  visible(model: CompiledModel, ids: readonly string[], locale: string | undefined, draft: boolean): Promise<ReadonlySet<string>>
  assets(model: CompiledModel, ids: readonly string[]): Promise<readonly ContentAssetRecord[]>
}

export interface ContentDatabase {
  read<T>(context: ContentReadContext, execute: (session: ContentReadSession) => Promise<T>): Promise<T>
}

export function contentFieldUsage(input: ContentQuery): ReadonlyMap<string, ReadonlySet<string>> {
  const required = new Map<string, Set<string>>()
  const add = (model: string, field: CompiledField) => {
    if (!required.has(model)) required.set(model, new Set())
    required.get(model)!.add(field.path)
  }
  const where = (model: string, test: ContentPredicate | undefined): void => {
    if (!test || test.kind === 'identity') return
    if (test.kind === 'and' || test.kind === 'or') { test.predicates.forEach(child => where(model, child)); return }
    if (test.kind === 'not') { where(model, test.predicate); return }
    if ('field' in test) add(model, test.field)
    if (test.kind === 'relation') where(test.target.id, test.predicate)
    if (test.kind === 'quantifier') where(test.field.type === 'relationship' && test.field.relationTo ? test.field.relationTo : model, test.predicate)
  }
  const project = (model: string, projection: ContentProjection | undefined): void => {
    for (const item of projection?.fields ?? []) {
      if (item.field) add(model, item.field)
      const target = item.target?.id ?? model
      project(target, item.projection)
      where(target, item.where)
      item.sort?.forEach(sort => add(target, sort.field))
      Object.values(item.blocks ?? {}).forEach(block => project(model, block))
    }
  }
  where(input.model.id, input.where)
  project(input.model.id, input.projection)
  input.sort.forEach(sort => add(input.model.id, sort.field))
  return required
}
