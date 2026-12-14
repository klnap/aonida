import type { ContentReadSession } from './database.js'
import { OperationError } from "aonida/errors"
import { createContentQueryPlan } from './plan.js'
import { createPublicProjection } from './projection.js'
import { effectiveModelLocales } from '../../localization/localization.js'
import type { DatabaseTransaction } from "aonida/database"
import type { CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { ContentAPIOptions } from "./types.js"
import type { JsonValue } from 'aonida/models'
import type { RichTextFeatureDefinition } from 'aonida/models/types'

export interface ContentChangedEvent {
  readonly [attribute: string]: unknown
  readonly specversion: '1.0'
  readonly id: string
  readonly source: string
  readonly type: 'tbd.cms.content.changed.v1'
  readonly time: string
  readonly subject: string
  readonly data: {
    readonly model: string
    readonly id: string
    readonly locale: string | null
    readonly change: 'created' | 'updated' | 'removed'
    readonly before: { readonly slug?: string } | null
    readonly after: { readonly slug?: string } | null
  }
}

export interface LocalizationChangedEvent {
  readonly specversion: '1.0'
  readonly id: string
  readonly source: string
  readonly type: 'tbd.cms.localization.changed.v1'
  readonly time: string
  readonly subject: 'localization'
  readonly data: {
    readonly operation: 'registered' | 'updated' | 'default-changed' | 'removed' | 'model-policy-changed'
    readonly locale?: string
    readonly previousDefaultLocale?: string
    readonly defaultLocale: string
    readonly model?: string
  }
}

/** An explicit ranking edit changes public query order without changing document content or publication state. */
export interface OrderingChangedEvent {
  readonly specversion: '1.0'
  readonly id: string
  readonly source: string
  readonly type: 'tbd.cms.ordering.changed.v1'
  readonly time: string
  readonly subject: string
  readonly data: {
    readonly model: string
    readonly source: string
    readonly contextId: string | null
    readonly locale: string | null
  }
}

export interface RedirectChangedEvent {
  readonly specversion: '1.0'
  readonly id: string
  readonly source: string
  readonly type: 'tbd.cms.redirect.changed.v1'
  readonly time: string
  readonly subject: `redirect/${string}`
  readonly data: {
    readonly change: 'created' | 'updated' | 'removed'
    readonly before: { readonly scopeId: string; readonly scopeKey: string; readonly sourcePath: string; readonly destinationPath: string; readonly statusCode: 301 | 302; readonly enabled: boolean; readonly origin: 'manual' | 'automatic' } | null
    readonly after: { readonly scopeId: string; readonly scopeKey: string; readonly sourcePath: string; readonly destinationPath: string; readonly statusCode: 301 | 302; readonly enabled: boolean; readonly origin: 'manual' | 'automatic' } | null
  }
}

/** @deprecated Use ContentChangedEvent when consuming document-only effects. */
export type PublicContentEvent = ContentChangedEvent
export type OutboxEvent = ContentChangedEvent | LocalizationChangedEvent | OrderingChangedEvent | RedirectChangedEvent

export function orderingChangedEvent(input: {
  readonly source: string
  readonly model: string
  readonly rankingSource: string
  readonly contextId: string
  readonly locale?: string
}): OrderingChangedEvent {
  const contextId = input.contextId || null
  const subject = `${input.model}/ordering/${input.rankingSource}/${contextId ?? 'shared'}`
  return {
    specversion: '1.0', id: crypto.randomUUID(), source: input.source,
    type: 'tbd.cms.ordering.changed.v1', time: new Date().toISOString(), subject,
    data: { model: input.model, source: input.rankingSource, contextId, locale: input.locale ?? null },
  }
}

export interface CustomDelivery {
  readonly id: string
  readonly name: string
  readonly payload: JsonValue
  readonly time: string
}

export interface TransactionalOutbox {
  appendCustom?(event: CustomDelivery, handlers: readonly string[]): Promise<void>
  readonly source: string
  read(deadline: number): Promise<ContentReadSession>
  append(events: readonly OutboxEvent[]): Promise<void>
}

export async function snapshotPublicContent(db: DatabaseTransaction, schema: CompiledSchema, model: CompiledModel,
  id: string | undefined, options: ContentAPIOptions | undefined, features: readonly RichTextFeatureDefinition[]) {
  const values = new Map<string | null, JsonValue>()
  if (!db.outbox || !model.contentPublic || (!id && !model.singleton)) return values

  const deadline = Date.now() + 5000
  const checkDeadline = () => {
    if (Date.now() >= deadline) {
      throw new OperationError('DATABASE_OPERATION_ERROR', 'The required public content snapshot exceeded its time limit.')
    }
  }
  const session = await db.outbox.read(deadline)
  const projection = createPublicProjection(schema, session, options, features)
  const registry = await db.localization?.read()
  if (model.localization !== 'none' && (!registry?.initialized || !registry.defaultLocale)) {
    throw new OperationError('PROJECT_NOT_INITIALIZED', 'Project localization must be initialized before publishing public localized content.')
  }
  const locales = model.localization === 'none' ? [null] : effectiveModelLocales(model, registry!)
  const acquired = []
  for (const locale of locales) {
    checkDeadline()
    const resource = model.singleton ? { operation: 'single' as const, model: model.id } : { operation: 'findById' as const, model: model.id, id: id! }
    const query = createContentQueryPlan(schema, { ...resource, ...(locale ? { locale } : {}) }, {}).queries[0]!
    const value = (await session.query(query)).rows[0]?.value ?? null
    await projection.collect(query, value)
    acquired.push({ locale, query, value })
  }
  await projection.load(checkDeadline)
  checkDeadline()
  for (const { locale, query, value } of acquired) {
    values.set(locale, await projection.render(query, value))
    checkDeadline()
  }
  return values
}

function canonical(value: JsonValue): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    : item)
}

export async function enqueuePublicChanges(db: DatabaseTransaction, model: string, id: string,
  before: ReadonlyMap<string | null, JsonValue>, after: ReadonlyMap<string | null, JsonValue>) {
  const outbox = db.outbox
  if (!outbox) return
  function identity(value: JsonValue): { slug?: string } | null {
    if (value === null) return null
    if (typeof value !== 'object' || Array.isArray(value)) return {}
    const slug = (value as Record<string, JsonValue>).slug
    return typeof slug === 'string' ? { slug } : {}
  }
  const events: ContentChangedEvent[] = []
  for (const locale of new Set([...before.keys(), ...after.keys()])) {
    const left = before.get(locale) ?? null
    const right = after.get(locale) ?? null
    if (canonical(left) === canonical(right)) continue
    events.push({ specversion: '1.0', id: crypto.randomUUID(), source: outbox.source,
      type: 'tbd.cms.content.changed.v1', time: new Date().toISOString(), subject: model + '/' + id,
      data: { model, id, locale, change: left === null ? 'created' : right === null ? 'removed' : 'updated',
        before: identity(left), after: identity(right) } })
  }
  if (events.length) await outbox.append(events)
}

/** Record a public media identity change when its delivery metadata changes outside document fields. */
export async function enqueuePublicMediaChange(db: DatabaseTransaction, model: string, id: string,
  change: ContentChangedEvent['data']['change']) {
  const outbox = db.outbox
  if (!outbox) return
  const before = change === 'created' ? null : {}
  const after = change === 'removed' ? null : {}
  await outbox.append([{ specversion: '1.0', id: crypto.randomUUID(), source: outbox.source,
    type: 'tbd.cms.content.changed.v1', time: new Date().toISOString(), subject: `${model}/${id}`,
    data: { model, id, locale: null, change, before, after } }])
}

/** A count that stops at a bound so inspecting a large queue stays cheap. */
export interface BoundedCount { readonly count: number; readonly capped: boolean }

export interface OutboxStatus {
  readonly pending: BoundedCount
  /** Pending deliveries whose lease is currently held by a processor. */
  readonly claimed: BoundedCount
  readonly accepted: BoundedCount
  readonly skipped: BoundedCount
  readonly rejected: BoundedCount
  readonly exhausted: BoundedCount
  /** Age of the oldest pending delivery that is already due, or null when none is due. */
  readonly oldestDueSeconds: number | null
}

export interface OutboxFailure {
  readonly eventId: string
  readonly target: string
  readonly status: 'rejected' | 'exhausted'
  readonly attempts: number
  readonly eventType: string | null
  readonly subject: string | null
  readonly lastOutcome: string | null
  readonly lastErrorCode: string | null
  readonly lastHttpStatus: number | null
  readonly finishedAt: string | null
}

export interface OutboxFailurePage { readonly failures: readonly OutboxFailure[]; readonly page: number; readonly limit: number; readonly hasMore: boolean }

export type OutboxRetryResult =
  | { readonly retried: true }
  | { readonly retried: false; readonly reason: 'not-found' | 'not-terminal' | 'active' }
