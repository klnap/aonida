import { trashedDocuments } from '../../content/public/trash-queries.js'
import { OperationError } from "aonida/errors"
import { ORDERABLE_RANK_GAP, rankBetween, rebalanceRanks } from '../orderable.js'
import { orderingChangedEvent } from '../../content/public/outbox.js'
import type { CompiledField, OutboxEvent } from 'aonida/database'
import type { OrderingContext, OrderingDatabaseOperations, OrderingIdentity, OrderingSnapshot, OrderingSource } from 'aonida/database'
import type { Executor } from 'aonida/database/postgres/types'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { PostgresModelSchema } from 'aonida/database/postgres'

type Row = Record<string, unknown>
type AppendOutbox = (events: readonly OutboxEvent[]) => Promise<void>
type Atomic = <T>(callback: (executor: Executor, appendOutbox?: AppendOutbox) => Promise<T>) => Promise<T>

const PAGE_MAX = 100

interface SourceDefinition extends Omit<OrderingSource, 'enabled'> {
  readonly relationshipModel: string
  readonly relation: PostgresModelSchema['relations'][number] | undefined
  readonly relationshipField: CompiledField
}

/** PostgreSQL implementation of the ordered collection surface. All SQL uses the active adapter connection. */
export function postgresOrderable(executor: Executor, models: ReadonlyMap<string, PostgresModelSchema>, atomic: Atomic,
  outboxSource = 'urn:aonida:ordering'): OrderingDatabaseOperations {
  const sourceDefinitions = (model: string): SourceDefinition[] => {
    const member = models.get(model)
    if (!member?.model.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
    const result: SourceDefinition[] = []
    for (const field of member.model.fields) {
      if (field.type !== 'relationship' || !field.relationTo) continue
      const context = models.get(field.relationTo)
      if (!context || field.path.includes('.') || field.path.includes('[]')) continue
      result.push({ key: `out:${model}:${field.path}`, label: `${context.model.labels?.plural ?? context.model.label ?? context.model.id} · ${field.name}`,
        contextModel: context.model.id, field: field.path, direction: 'member-to-context', relationshipModel: model,
        relationshipField: field, relation: member.relations.find(item => item.path.join('.') === field.path) })
    }
    for (const context of models.values()) for (const field of context.model.fields) {
      if (field.type !== 'relationship' || field.relationTo !== model || !field.inverse || field.path.includes('.') || field.path.includes('[]')) continue
      result.push({ key: `in:${context.model.id}:${field.path}`, label: `${context.model.labels?.plural ?? context.model.label ?? context.model.id} · ${field.name}`,
        contextModel: context.model.id, field: field.path, direction: 'context-to-member', relationshipModel: context.model.id,
        relationshipField: field, relation: context.relations.find(item => item.path.join('.') === field.path) })
    }
    return result
  }
  const sourceFor = (model: string, source: string): SourceDefinition => {
    const found = sourceDefinitions(model).find(item => item.key === source)
    if (!found) throw new OperationError('INVALID_FIELD', 'This relationship cannot define an ordering context.')
    return found
  }
  const entryFor = (identity: OrderingIdentity) => {
    const entry = models.get(identity.model)
    if (!entry?.model.orderable || identity.source === 'global' && identity.contextId !== '' || identity.source !== 'global' && !identity.contextId) {
      throw new OperationError('INVALID_OPERATION', 'The requested ordering scope is unavailable.')
    }
    if (identity.source !== 'global') sourceFor(identity.model, identity.source)
    return entry
  }
  const eligibleContextMembers = async (db: Executor, identity: OrderingIdentity, definition: SourceDefinition, stage: 'draft' | 'published', locale?: string): Promise<readonly string[]> => {
    const member = models.get(identity.model)!
    const relation = definition.relation
    const field = definition.relationshipField
    const physical = models.get(definition.relationshipModel)!
    const context = models.get(definition.contextModel)!
    const published = stage === 'published'
    const relationName = published ? relation?.publishedName ?? relation?.name : relation?.name
    const relationshipTable = field.localized
      ? (published ? physical.publishedLocalized ?? physical.localized : physical.localized)
      : (published ? physical.publishedDocument ?? physical.document : physical.document)
    const column = relationshipTable?.columns.find(candidate => candidate.fieldPath?.join('.') === field.path)
    if (!relationshipTable || (field.hasMany && !relationName) || (!field.hasMany && !column)) {
      throw new OperationError('UNSUPPORTED_FIELD_STORAGE', 'This relationship cannot define ranking membership in the current database adapter.')
    }
    const memberTable = published ? member.publishedDocument ?? member.document : member.document
    const contextTable = published ? context.publishedDocument ?? context.document : context.document
    const memberLocaleTable = published ? member.publishedLocalized ?? member.localized : member.localized
    const memberAvailability = member.model.localization === 'document' && memberLocaleTable && locale
      ? sql`JOIN ${sql.identifier(memberLocaleTable.name)} available_locale ON available_locale.parent_id = m.id AND available_locale.locale = ${locale}`
      : sql``
    const localizedRelationship = field.localized ? locale : undefined
    let rows: Row[]
    if (definition.direction === 'member-to-context') {
      if (field.hasMany) {
        rows = await db.execute(sql`SELECT DISTINCT ${field.localized ? sql`s.parent_id` : sql`rel.source_id`} AS id
          FROM ${sql.identifier(relationName!)} rel
          ${field.localized ? sql`JOIN ${sql.identifier(relationshipTable.name)} s ON s.id = rel.source_id` : sql``}
          JOIN ${sql.identifier(memberTable.name)} m ON m.id = ${field.localized ? sql`s.parent_id` : sql`rel.source_id`}
          ${memberAvailability}
          WHERE rel.target_id = ${identity.contextId} ${localizedRelationship ? sql`AND s.locale = ${localizedRelationship}` : sql``}
            AND NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = ${identity.model} AND t.document_id = m.id)
          ORDER BY id`) as Row[]
      } else {
        rows = await db.execute(sql`SELECT DISTINCT d.id, d.created_at FROM ${sql.identifier(memberTable.name)} d
          ${field.localized ? sql`JOIN ${sql.identifier(relationshipTable.name)} s ON s.parent_id = d.id ${localizedRelationship ? sql`AND s.locale = ${localizedRelationship}` : sql``}` : sql``}
          ${member.model.localization === 'document' && memberLocaleTable && locale ? sql`JOIN ${sql.identifier(memberLocaleTable.name)} available_locale ON available_locale.parent_id = d.id AND available_locale.locale = ${locale}` : sql``}
          WHERE ${field.localized ? sql`s.${sql.identifier(column!.name)}` : sql`d.${sql.identifier(column!.name)}`} = ${identity.contextId}
            ${field.localized && localizedRelationship ? sql`AND s.locale = ${localizedRelationship}` : sql``}
            AND NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = ${identity.model} AND t.document_id = d.id)
          ORDER BY d.created_at, d.id`) as Row[]
      }
    } else if (field.hasMany) {
      const sourceContext = field.localized
        ? sql`JOIN ${sql.identifier(relationshipTable.name)} c ON c.id = rel.source_id`
        : sql``
      const sourceCondition = field.localized
        ? sql`c.parent_id = ${identity.contextId} ${localizedRelationship ? sql`AND c.locale = ${localizedRelationship}` : sql``}`
        : sql`rel.source_id = ${identity.contextId}`
      rows = await db.execute(sql`SELECT DISTINCT rel.target_id AS id FROM ${sql.identifier(relationName!)} rel ${sourceContext}
        JOIN ${sql.identifier(memberTable.name)} m ON m.id = rel.target_id
        ${memberAvailability}
        WHERE ${sourceCondition} AND NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = ${identity.model} AND t.document_id = m.id)
        ORDER BY id`) as Row[]
    } else {
      const sourceContext = field.localized
        ? sql`JOIN ${sql.identifier(relationshipTable.name)} c ON c.parent_id = d.id ${localizedRelationship ? sql`AND c.locale = ${localizedRelationship}` : sql``}`
        : sql``
      rows = await db.execute(sql`SELECT m.id FROM ${sql.identifier(contextTable.name)} d ${sourceContext}
        JOIN ${sql.identifier(memberTable.name)} m ON m.id = ${field.localized ? sql`c.${sql.identifier(column!.name)}` : sql`d.${sql.identifier(column!.name)}`}
        ${memberAvailability}
        WHERE d.id = ${identity.contextId} AND NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = ${identity.model} AND t.document_id = m.id)
        ORDER BY m.created_at, m.id`) as Row[]
    }
    return rows.map(row => String(row.id))
  }
  const ensureContextMembers = async (db: Executor, identity: OrderingIdentity, definition: SourceDefinition, locale?: string) => {
    const entry = entryFor(identity)
    await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_rankings(model, source, context_id) VALUES (${identity.model}, ${identity.source}, ${identity.contextId}) ON CONFLICT DO NOTHING`)
    const [state] = await db.execute(sql`SELECT mode FROM aonida_ordering.cms_ordering_rankings WHERE model = ${identity.model} AND source = ${identity.source} AND context_id = ${identity.contextId} FOR SHARE`) as Row[]
    const scope = state?.mode === 'per-locale' ? locale : ''
    if (scope === undefined) throw new OperationError('INVALID_LOCALIZATION', 'Choose a locale to edit this ranking.')
    await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_scope_versions(model, source, context_id, locale) VALUES (${identity.model}, ${identity.source}, ${identity.contextId}, ${scope}) ON CONFLICT DO NOTHING`)
    await db.execute(sql`SELECT version FROM aonida_ordering.cms_ordering_scope_versions WHERE model = ${identity.model} AND source = ${identity.source} AND context_id = ${identity.contextId} AND locale = ${scope} FOR UPDATE`)
    const eligible = await eligibleContextMembers(db, identity, definition, 'draft', locale)
    const removed = await db.execute(sql`DELETE FROM aonida_ordering.cms_ordering_positions WHERE model = ${identity.model} AND source = ${identity.source} AND context_id = ${identity.contextId}
      AND locale = ${scope} AND NOT (document_id = ANY(${eligible}::text[])) RETURNING document_id`)
    const inserted = await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_positions(model, source, context_id, locale, document_id, rank)
      SELECT ${identity.model}, ${identity.source}, ${identity.contextId}, ${scope}, m.id,
        COALESCE((SELECT max(rank) FROM aonida_ordering.cms_ordering_positions WHERE model = ${identity.model} AND source = ${identity.source} AND context_id = ${identity.contextId} AND locale = ${scope}), 0)
          + (row_number() OVER (ORDER BY m.ordinality) * 4294967296)::bigint
      FROM unnest(${eligible}::text[]) WITH ORDINALITY AS m(id, ordinality)
      WHERE NOT EXISTS (SELECT 1 FROM aonida_ordering.cms_ordering_positions p WHERE p.model = ${identity.model} AND p.source = ${identity.source} AND p.context_id = ${identity.contextId} AND p.locale = ${scope} AND p.document_id = m.id)
      ON CONFLICT DO NOTHING RETURNING document_id`)
    if (removed.length || inserted.length) await db.execute(sql`UPDATE aonida_ordering.cms_ordering_scope_versions SET version = version + 1
      WHERE model = ${identity.model} AND source = ${identity.source} AND context_id = ${identity.contextId} AND locale = ${scope}`)
    return { entry, scope, state }
  }
  const settings = {
    async sources(model: string, db: Executor = executor): Promise<{ model: string; enabled: boolean; version: number; sources: readonly OrderingSource[] }> {
      const [global] = await db.execute(sql`SELECT enabled, version FROM aonida_ordering.cms_ordering_rankings WHERE model = ${model} AND source = 'global' AND context_id = ''`) as Row[]
      const definitions = sourceDefinitions(model)
      const enabled = new Set((await db.execute(sql`SELECT source FROM aonida_ordering.cms_ordering_sources WHERE model = ${model} AND enabled`)).map(row => String(row.source)))
      return { model, enabled: global?.enabled !== false, version: Number(global?.version ?? 0),
        sources: definitions.map(({ key, label, contextModel, field, direction }) => ({ key, label, contextModel, field, direction, enabled: enabled.has(key) })) }
    },
    async configureSources(model: string, enabled: readonly string[], globalEnabled: boolean, expectedVersion: number): Promise<{ model: string; enabled: boolean; version: number; sources: readonly OrderingSource[] }> {
      return atomic(async (db, appendOutbox) => {
        const candidates = sourceDefinitions(model)
        const allowed = new Set(candidates.map(item => item.key))
        if (enabled.some(source => !allowed.has(source))) throw new OperationError('INVALID_FIELD', 'One or more selected relationship sources are unavailable.')
        await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_rankings(model, source, context_id) VALUES (${model}, 'global', '') ON CONFLICT DO NOTHING`)
        const [global] = await db.execute(sql`SELECT version FROM aonida_ordering.cms_ordering_rankings WHERE model = ${model} AND source = 'global' AND context_id = '' FOR UPDATE`) as Row[]
        const version = Number(global?.version ?? 0)
        if (version !== expectedVersion) throw stale(model, version)
        await db.execute(sql`UPDATE aonida_ordering.cms_ordering_sources SET enabled = false WHERE model = ${model}`)
        for (const item of candidates) await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_sources(model, source, context_model, field_path, direction, enabled)
          VALUES (${model}, ${item.key}, ${item.contextModel}, ${item.field}, ${item.direction}, ${enabled.includes(item.key)})
          ON CONFLICT (model, source) DO UPDATE SET enabled = EXCLUDED.enabled`)
        await db.execute(sql`UPDATE aonida_ordering.cms_ordering_rankings SET enabled = ${globalEnabled}, version = version + 1, updated_at = clock_timestamp()
          WHERE model = ${model} AND source = 'global' AND context_id = ''`)
        await appendOutbox?.([orderingChangedEvent({ source: outboxSource, model, rankingSource: 'configuration', contextId: '' })])
        return settings.sources(model, db)
      })
    },
    async contexts(identity: OrderingIdentity & { readonly search?: string; readonly offset: number; readonly limit: number }): Promise<{ contexts: readonly OrderingContext[]; total: number }> {
      if (identity.source === 'global' || identity.contextId) throw new OperationError('INVALID_OPERATION', 'A contextual source is required.')
      const definition = sourceFor(identity.model, identity.source)
      const [configured] = await executor.execute(sql`SELECT enabled FROM aonida_ordering.cms_ordering_sources WHERE model = ${identity.model} AND source = ${identity.source}`)
      if (!configured?.enabled) throw new OperationError('INVALID_OPERATION', 'This relationship ordering source is disabled.')
      const context = models.get(definition.contextModel)!
      const titlePath = context.model.search?.titleField
      const titleColumn = titlePath ? [...context.document.columns, ...(context.localized?.columns ?? [])].find(column => column.fieldPath?.join('.') === titlePath) : undefined
      const localizedTitle = Boolean(titleColumn && context.localized?.columns.includes(titleColumn))
      const title = titleColumn ? sql`COALESCE(${localizedTitle ? sql`l.${sql.identifier(titleColumn.name)}` : sql`d.${sql.identifier(titleColumn.name)}`}::text, d.id)` : sql`d.id`
      const search = identity.search ? sql`AND (${title}) ILIKE ${`%${identity.search}%`}` : sql``
      const localeJoin = localizedTitle && context.localized ? sql`LEFT JOIN ${sql.identifier(context.localized.name)} l ON l.parent_id = d.id` : sql``
      const [count] = await executor.execute(sql`SELECT count(DISTINCT d.id)::int AS total FROM ${sql.identifier(context.document.name)} d ${localeJoin}
        WHERE NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = ${context.model.id} AND t.document_id = d.id) ${search}`)
      const rows = await executor.execute(sql`SELECT DISTINCT d.id, ${title} AS title FROM ${sql.identifier(context.document.name)} d ${localeJoin}
        WHERE NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = ${context.model.id} AND t.document_id = d.id) ${search}
        ORDER BY title, d.id LIMIT ${Math.max(1, Math.min(PAGE_MAX, identity.limit))} OFFSET ${Math.max(0, identity.offset)}`)
      return { contexts: rows.map(row => ({ id: String(row.id), title: String(row.title) })), total: Number(count?.total ?? 0) }
    },
  }
  const ensureMembers = async (db: Executor, entry: PostgresModelSchema, locale?: string) => {
    const model = entry.model.id
    let changed = false
    await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_rankings(model, source, context_id) VALUES (${model}, 'global', '') ON CONFLICT DO NOTHING`)
    await db.execute(sql`SELECT version FROM aonida_ordering.cms_ordering_rankings WHERE model = ${model} AND source = 'global' AND context_id = '' FOR SHARE`)
    const [state] = await db.execute(sql`SELECT mode FROM aonida_ordering.cms_ordering_rankings WHERE model = ${model} AND source = 'global' AND context_id = ''`)
    const scope = state?.mode === 'per-locale' ? locale : ''
    if (scope === undefined) return
    await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_scope_versions(model, source, context_id, locale)
      VALUES (${model}, 'global', '', ${scope}) ON CONFLICT DO NOTHING`)
    await db.execute(sql`SELECT version FROM aonida_ordering.cms_ordering_scope_versions WHERE model = ${model} AND source = 'global' AND context_id = '' AND locale = ${scope} FOR UPDATE`)
    const shared = await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_positions(model, source, context_id, locale, document_id, rank)
      SELECT ${model}, 'global', '', '', p.id,
        COALESCE((SELECT max(rank) FROM aonida_ordering.cms_ordering_positions WHERE model = ${model} AND source = 'global' AND context_id = '' AND locale = ''), 0)
          + (row_number() OVER (ORDER BY p.created_at, p.id) * 4294967296)::bigint
      FROM ${sql.identifier(entry.document.name)} p
      WHERE NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = ${model} AND t.document_id = p.id)
      ON CONFLICT DO NOTHING RETURNING document_id`)
    changed ||= shared.length > 0
    if (state?.mode === 'per-locale' && locale) {
      const eligibility = entry.model.localization === 'document' && entry.localized
        ? sql`JOIN ${sql.identifier(entry.localized.name)} l ON l.parent_id = p.id AND l.locale = ${locale}` : sql``
      const localized = await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_positions(model, source, context_id, locale, document_id, rank)
        SELECT ${model}, 'global', '', ${locale}, p.id,
          COALESCE((SELECT max(rank) FROM aonida_ordering.cms_ordering_positions WHERE model = ${model} AND source = 'global' AND context_id = '' AND locale = ${locale}), 0)
            + (row_number() OVER (ORDER BY p.created_at, p.id) * 4294967296)::bigint
        FROM ${sql.identifier(entry.document.name)} p ${eligibility}
        WHERE NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = ${model} AND t.document_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM aonida_ordering.cms_ordering_positions o WHERE o.model = ${model} AND o.source = 'global' AND o.context_id = '' AND o.locale = ${locale} AND o.document_id = p.id)
        ON CONFLICT DO NOTHING RETURNING document_id`)
      changed ||= localized.length > 0
    }
    if (changed) await db.execute(sql`UPDATE aonida_ordering.cms_ordering_scope_versions SET version = version + 1
      WHERE model = ${model} AND source = 'global' AND context_id = '' AND locale = ${scope}`)
  }
  const readSnapshot = async (db: Executor, identity: OrderingIdentity, locale?: string, offset = 0, limit = 50, searchText?: string): Promise<OrderingSnapshot> => {
    const entry = entryFor(identity)
    const pageSize = Math.max(1, Math.min(PAGE_MAX, Math.trunc(limit)))
    const pageOffset = Math.max(0, Math.trunc(offset))
    let definition: SourceDefinition | undefined
    if (identity.source === 'global') await ensureMembers(db, entry, locale)
    else {
      definition = sourceFor(identity.model, identity.source)
      const [configured] = await db.execute(sql`SELECT enabled FROM aonida_ordering.cms_ordering_sources WHERE model = ${identity.model} AND source = ${identity.source}`)
      if (!configured?.enabled) throw new OperationError('INVALID_OPERATION', 'This relationship ordering source is disabled.')
      await ensureContextMembers(db, identity, definition, locale)
    }
    const [state] = await db.execute(sql`SELECT mode, version FROM aonida_ordering.cms_ordering_rankings WHERE model = ${identity.model} AND source = ${identity.source} AND context_id = ${identity.contextId}`) as Row[]
    const mode = state?.mode === 'per-locale' ? 'per-locale' : 'global'
    const scope = mode === 'global' ? '' : locale
    if (mode === 'per-locale' && !scope) throw new OperationError('INVALID_LOCALIZATION', 'Choose a locale to edit this ranking.')
    const [scopeState] = await db.execute(sql`SELECT version FROM aonida_ordering.cms_ordering_scope_versions WHERE model = ${identity.model} AND source = ${identity.source} AND context_id = ${identity.contextId} AND locale = ${scope ?? ''}`) as Row[]
    const titlePath = entry.model.search?.titleField
    const titleColumn = titlePath ? [...(entry.document.columns ?? []), ...(entry.localized?.columns ?? [])].find(column => column.fieldPath?.join('.') === titlePath) : undefined
    const localizedTitle = Boolean(titleColumn && entry.localized?.columns.includes(titleColumn))
    const localeJoin = localizedTitle && entry.localized ? sql`LEFT JOIN ${sql.identifier(entry.localized.name)} l ON l.parent_id = d.id AND l.locale = ${locale ?? ''}` : sql``
    const titleValue = titleColumn ? sql`COALESCE(${localizedTitle ? sql`l.${sql.identifier(titleColumn.name)}` : sql`d.${sql.identifier(titleColumn.name)}`}::text, p.document_id)` : sql`p.document_id`
    const search = searchText?.trim() ? sql`AND (p.document_id ILIKE ${`%${searchText.trim()}%`} OR (${titleValue}) ILIKE ${`%${searchText.trim()}%`})` : sql``
    const eligible = definition ? await eligibleContextMembers(db, identity, definition, 'draft', locale) : undefined
    const membership = eligible ? sql`AND p.document_id = ANY(${eligible}::text[])` : sql``
    const [count] = await db.execute(sql`SELECT count(*)::text AS total FROM aonida_ordering.cms_ordering_positions p
      JOIN ${sql.identifier(entry.document.name)} d ON d.id = p.document_id
      ${localeJoin}
      WHERE p.model = ${identity.model} AND p.source = ${identity.source} AND p.context_id = ${identity.contextId} AND p.locale = ${scope ?? ''} ${membership} ${search}
        AND NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = p.model AND t.document_id = p.document_id)`) as Row[]
    const rows = await db.execute(sql`SELECT p.document_id, p.rank::text AS rank, ${titleValue} AS title FROM aonida_ordering.cms_ordering_positions p
      JOIN ${sql.identifier(entry.document.name)} d ON d.id = p.document_id
      ${localeJoin}
      WHERE p.model = ${identity.model} AND p.source = ${identity.source} AND p.context_id = ${identity.contextId} AND p.locale = ${scope ?? ''} ${membership}
        ${search} AND NOT EXISTS (SELECT 1 FROM ${trashedDocuments} t WHERE t.model = p.model AND t.document_id = p.document_id)
      ORDER BY p.rank, p.document_id COLLATE "C" LIMIT ${pageSize} OFFSET ${pageOffset}`) as Row[]
    return { ...identity, mode, ...(scope ? { locale: scope } : {}), version: Number(scopeState?.version ?? 0), modeVersion: Number(state?.version ?? 0), total: Number(count?.total ?? 0),
      items: rows.map(row => ({ id: String(row.document_id), rank: String(row.rank), title: String(row.title) })) }
  }
  return {
    sources: input => settings.sources(input.model),
    configureSources: input => settings.configureSources(input.model, input.enabled, input.globalEnabled, input.expectedVersion),
    contexts: input => settings.contexts(input),
    snapshot(input) {
      return atomic(db => readSnapshot(db, input, input.locale, input.offset, input.limit, input.search))
    },
    async save(input) {
      const entry = entryFor(input)
      return atomic(async (db, appendOutbox) => {
        const definition = input.source === 'global' ? undefined : sourceFor(input.model, input.source)
        if (definition) {
          const [configured] = await db.execute(sql`SELECT enabled FROM aonida_ordering.cms_ordering_sources WHERE model = ${input.model} AND source = ${input.source}`)
          if (!configured?.enabled) throw new OperationError('INVALID_OPERATION', 'This relationship ordering source is disabled.')
          await ensureContextMembers(db, input, definition, input.locale)
        } else await ensureMembers(db, entry, input.locale)
        const [state] = await db.execute(sql`SELECT mode, version FROM aonida_ordering.cms_ordering_rankings WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} FOR SHARE`) as Row[]
        const scope = state?.mode === 'per-locale' ? input.locale : ''
        if (state?.mode === 'per-locale' && !scope) throw new OperationError('INVALID_LOCALIZATION', 'Choose a locale to edit this ranking.')
        const [scopeState] = await db.execute(sql`SELECT version FROM aonida_ordering.cms_ordering_scope_versions WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ${scope ?? ''} FOR UPDATE`) as Row[]
        const version = Number(scopeState?.version ?? 0)
        if (version !== input.expectedVersion) throw stale(input.model, version)
        let changed = false
        for (const placement of input.placements) {
          if (!placement.id || (placement.beforeId === undefined) === (placement.afterId === undefined)) throw stale(input.model, version)
          const targetId = placement.beforeId ?? placement.afterId!
          if (targetId === placement.id) throw stale(input.model, version)
          const [current] = await db.execute(sql`SELECT rank::text AS rank FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model}
            AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ${scope ?? ''} AND document_id = ${placement.id}`) as Row[]
          let [target] = await db.execute(sql`SELECT rank::text AS rank FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model}
            AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ${scope ?? ''} AND document_id = ${targetId}`) as Row[]
          if (!current || !target) throw stale(input.model, version)
          const before = placement.beforeId !== undefined
          let targetRank = String(target.rank)
          const neighbors = async () => {
            const rows = before
              ? await db.execute(sql`SELECT p.document_id, p.rank::text AS rank FROM aonida_ordering.cms_ordering_positions p
                  WHERE p.model = ${input.model} AND p.source = ${input.source} AND p.context_id = ${input.contextId} AND p.locale = ${scope ?? ''}
                    AND (p.rank < ${targetRank}::bigint OR (p.rank = ${targetRank}::bigint AND p.document_id COLLATE "C" < ${targetId} COLLATE "C"))
                  ORDER BY p.rank DESC, p.document_id COLLATE "C" DESC LIMIT 1`) as Row[]
              : await db.execute(sql`SELECT p.document_id, p.rank::text AS rank FROM aonida_ordering.cms_ordering_positions p
                  WHERE p.model = ${input.model} AND p.source = ${input.source} AND p.context_id = ${input.contextId} AND p.locale = ${scope ?? ''}
                    AND (p.rank > ${targetRank}::bigint OR (p.rank = ${targetRank}::bigint AND p.document_id COLLATE "C" > ${targetId} COLLATE "C"))
                  ORDER BY p.rank, p.document_id COLLATE "C" LIMIT 1`) as Row[]
            return rows[0]
          }
          let neighbor = await neighbors()
          // Placement means immediate adjacency. Being elsewhere on the requested side is not a no-op.
          if (neighbor?.document_id === placement.id) continue
          const allocate = () => {
            const left = before ? (neighbor ? String(neighbor.rank) : undefined) : targetRank
            const right = before ? targetRank : (neighbor ? String(neighbor.rank) : undefined)
            if (left !== undefined && right !== undefined && BigInt(left) >= BigInt(right)) return undefined
            return rankBetween(left, right)
          }
          let rank = allocate()
          if (rank === undefined) {
            await db.execute(sql`WITH ranked AS (
                SELECT document_id, ((row_number() OVER (ORDER BY rank, document_id COLLATE "C") - 1) -
                  ((count(*) OVER () - 1) / 2)) * ${ORDERABLE_RANK_GAP.toString()}::numeric AS next_rank
                FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model} AND source = ${input.source}
                  AND context_id = ${input.contextId} AND locale = ${scope ?? ''}
              ) UPDATE aonida_ordering.cms_ordering_positions p SET rank = ranked.next_rank::bigint FROM ranked
                WHERE p.model = ${input.model} AND p.source = ${input.source} AND p.context_id = ${input.contextId}
                  AND p.locale = ${scope ?? ''} AND p.document_id = ranked.document_id`)
            const [rebalancedTarget] = await db.execute(sql`SELECT rank::text AS rank FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model}
              AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ${scope ?? ''} AND document_id = ${targetId}`) as Row[]
            if (!rebalancedTarget) throw stale(input.model, version)
            targetRank = String(rebalancedTarget.rank)
            neighbor = await neighbors()
            rank = allocate()
            if (rank === undefined) throw new OperationError('DATABASE_OPERATION_ERROR', 'The ranking could not allocate a sparse position after rebalancing.')
          }
          await db.execute(sql`UPDATE aonida_ordering.cms_ordering_positions SET rank = ${rank}::bigint WHERE model = ${input.model}
            AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ${scope ?? ''} AND document_id = ${placement.id}`)
          changed = true
        }
        if (changed) await db.execute(sql`UPDATE aonida_ordering.cms_ordering_scope_versions SET version = version + 1
          WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ${scope ?? ''}`)
        if (changed) await appendOutbox?.([orderingChangedEvent({ source: outboxSource, model: input.model, rankingSource: input.source,
          contextId: input.contextId, ...(scope ? { locale: scope } : {}) })])
        return readSnapshot(db, input, input.locale, 0, 50)
      })
    },
    async setMode(input) {
      const entry = entryFor(input)
      if (input.mode === 'per-locale' && entry.model.localization === 'none') {
        throw new OperationError('INVALID_LOCALIZATION', 'An unlocalized collection can only use shared ordering.')
      }
      return atomic(async (db, appendOutbox) => {
        const definition = input.source === 'global' ? undefined : sourceFor(input.model, input.source)
        if (definition) {
          const [configured] = await db.execute(sql`SELECT enabled FROM aonida_ordering.cms_ordering_sources WHERE model = ${input.model} AND source = ${input.source}`)
          if (!configured?.enabled) throw new OperationError('INVALID_OPERATION', 'This relationship ordering source is disabled.')
          await ensureContextMembers(db, input, definition, input.locale)
        } else await ensureMembers(db, entry, input.locale)
        let [state] = await db.execute(sql`SELECT mode, version FROM aonida_ordering.cms_ordering_rankings WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} FOR UPDATE`) as Row[]
        if (state?.mode === 'per-locale' && input.mode === 'global') {
          for (const locale of [...new Set(input.locales)]) {
            if (definition) await ensureContextMembers(db, input, definition, locale)
            else await ensureMembers(db, entry, locale)
          }
          const refreshed = await db.execute(sql`SELECT mode, version FROM aonida_ordering.cms_ordering_rankings WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} FOR UPDATE`) as Row[]
          state = refreshed[0]
        }
        const version = Number(state?.version ?? 0)
        if (version !== input.expectedVersion) throw stale(input.model, version)
        const current = state?.mode === 'per-locale' ? 'per-locale' : 'global'
        if (current !== input.mode) {
          const locales = [...new Set(input.locales)]
          if (!locales.length) throw new OperationError('INVALID_LOCALIZATION', 'Register at least one locale before changing this ranking scope.')
          if (input.mode === 'per-locale') {
            const base = await db.execute(sql`SELECT document_id, rank FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} AND locale = '' ORDER BY rank`) as Row[]
            for (const locale of locales) {
              const eligible = definition
                ? await eligibleContextMembers(db, input, definition, 'draft', locale)
                : entryFor(input).model.localization === 'document'
                ? (await db.execute(sql`SELECT parent_id FROM ${sql.identifier(entryFor(input).localized!.name)} WHERE locale = ${locale}`) as Row[]).map(row => String(row.parent_id))
                : base.map(row => String(row.document_id))
              const eligibleIds = new Set(eligible)
              await db.execute(sql`DELETE FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ${locale}`)
              let index = 0
              for (const row of base) if (eligibleIds.has(String(row.document_id))) {
                await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_positions(model, source, context_id, locale, document_id, rank)
                  VALUES (${input.model}, ${input.source}, ${input.contextId}, ${locale}, ${String(row.document_id)}, ${(BigInt(++index) * (1n << 32n)).toString()}) ON CONFLICT DO NOTHING`)
              }
            }
          } else {
            const reference = input.referenceLocale
            if (!reference || !locales.includes(reference)) throw new OperationError('CONCURRENCY_CONFLICT', 'Choose a registered source locale to merge this ranking.')
            const rows = await db.execute(sql`SELECT document_id, rank FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ${reference} ORDER BY rank`) as Row[]
            const selected = rows.map(row => String(row.document_id))
            const allLocales = await db.execute(sql`SELECT DISTINCT document_id FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ANY(${locales})`) as Row[]
            const selectedSet = new Set(selected)
            const additional = allLocales.map(row => String(row.document_id)).filter(id => !selectedSet.has(id)).sort()
            await db.execute(sql`DELETE FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId} AND locale = ''`)
            const merged = [...selected, ...additional]
            for (const row of rebalanceRanks(merged)) await db.execute(sql`INSERT INTO aonida_ordering.cms_ordering_positions(model, source, context_id, locale, document_id, rank)
              VALUES (${input.model}, ${input.source}, ${input.contextId}, '', ${row.id}, ${row.rank}::bigint)`)
          }
          await db.execute(sql`UPDATE aonida_ordering.cms_ordering_rankings SET mode = ${input.mode}, version = version + 1, updated_at = clock_timestamp()
            WHERE model = ${input.model} AND source = ${input.source} AND context_id = ${input.contextId}`)
          await appendOutbox?.([orderingChangedEvent({ source: outboxSource, model: input.model, rankingSource: input.source,
            contextId: input.contextId })])
        }
        return readSnapshot(db, input, input.locale, 0, 50)
      })
    },
  }
}

function stale(model: string, version: number): OperationError {
  return new OperationError('CONCURRENCY_CONFLICT', `The ordering for "${model}" changed. Reload it before saving.`, { params: { currentVersion: version } })
}

export async function removeRankings(transaction: Executor, input: { model: string; id: string }, orderable: boolean, hasRankings: boolean) {
  if (orderable) await transaction.execute(sql`WITH removed AS (
      DELETE FROM aonida_ordering.cms_ordering_positions WHERE model = ${input.model} AND document_id = ${input.id}
      RETURNING model, source, context_id, locale
    ) UPDATE aonida_ordering.cms_ordering_scope_versions v SET version = v.version + 1
      FROM (SELECT DISTINCT model, source, context_id, locale FROM removed) r
      WHERE v.model = r.model AND v.source = r.source AND v.context_id = r.context_id AND v.locale = r.locale`)
  if (hasRankings) {
    await transaction.execute(sql`DELETE FROM aonida_ordering.cms_ordering_positions p USING aonida_ordering.cms_ordering_sources s
      WHERE s.context_model = ${input.model} AND p.model = s.model AND p.source = s.source AND p.context_id = ${input.id}`)
    await transaction.execute(sql`DELETE FROM aonida_ordering.cms_ordering_scope_versions v USING aonida_ordering.cms_ordering_sources s
      WHERE s.context_model = ${input.model} AND v.model = s.model AND v.source = s.source AND v.context_id = ${input.id}`)
    await transaction.execute(sql`DELETE FROM aonida_ordering.cms_ordering_rankings r USING aonida_ordering.cms_ordering_sources s
      WHERE s.context_model = ${input.model} AND r.model = s.model AND r.source = s.source AND r.context_id = ${input.id}`)
  }
}

export async function removeLocaleRanking(transaction: Executor, input: { model: string; parentId: string; locale: string }) {
  await transaction.execute(sql`WITH removed AS (
      DELETE FROM aonida_ordering.cms_ordering_positions p USING aonida_ordering.cms_ordering_rankings r
      WHERE p.model = ${input.model} AND p.document_id = ${input.parentId} AND p.locale = ${input.locale}
        AND r.model = p.model AND r.source = p.source AND r.context_id = p.context_id AND r.mode = 'per-locale'
      RETURNING p.model, p.source, p.context_id, p.locale
    ) UPDATE aonida_ordering.cms_ordering_scope_versions v SET version = v.version + 1
      FROM (SELECT DISTINCT model, source, context_id, locale FROM removed) r
      WHERE v.model = r.model AND v.source = r.source AND v.context_id = r.context_id AND v.locale = r.locale`)
}
