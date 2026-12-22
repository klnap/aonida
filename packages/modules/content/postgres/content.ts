import { documentSource, localizedSource } from 'aonida/database/postgres/document-source'
import { publicAssets } from '../../media/public/content-queries.js'
import { hierarchyNodeProjection } from '../../taxonomy/public/content-queries.js'
import { rankingSettings, rankingPosition } from '../../ordering/public/content-queries.js'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import { ContentError, CONTENT_QUERY_LIMITS } from '../public/types.js'
import { effectiveModelLocales, localeChains } from '../../localization/localization.js'
import { contentFieldUsage } from 'aonida/database'
import type { CompiledField, CompiledModel, ContentReadContext, ContentReadSession, ContentQuery, ContentPredicate, ContentProjection, ContentProjectionField, ContentSort, CursorKey, JsonValue, ProjectLocalizationState } from 'aonida/database'
import type { PhysicalColumn, PhysicalTable, PostgresModelSchema, PostgresSchema } from 'aonida/database/postgres'
import { postgresPublicSearchMatches } from './search.js'
import { databaseWindow, keyset as buildKeyset } from 'aonida/database/postgres/pagination'
import type { ContentCursorBoundary } from '../public/database.js'

type Row = Record<string, unknown>
type Column = { readonly definition: PhysicalColumn; readonly alias: string; readonly localized: boolean }
type Element = { value: SQL; depth: number }
type View = Pick<ContentQuery, 'draft' | 'locale'>
type Scope = { readonly model: PostgresModelSchema; readonly name: string; readonly columns: readonly Column[] }

const emptyArray = sql`'[]'::jsonb`
const nullJson = sql`NULL::jsonb`
const qualified = (alias: string, key: string) => sql`${sql.identifier(alias)}.${sql.identifier(key)}`
const and = (parts: readonly SQL[]) => parts.length ? sql`(${sql.join([...parts], sql` AND `)})` : sql`TRUE`
const array = (values: readonly string[]) => sql`ARRAY[${sql.join(values.map(value => sql`${value}`), sql`, `)}]::text[]`

/** SQL reads only explicit public columns; internal identity columns are kept inside the plan. */
export function postgresContentSession(db: Executor, schema: PostgresSchema, context: ContentReadContext, localization: ProjectLocalizationState): ContentReadSession {
  const models = new Map(schema.models.map(entry => [entry.model.id, entry]))
  const modelLocales = new Map(schema.models.map(entry => [entry.model.id, new Set(effectiveModelLocales(entry.model, localization))]))
  const chains = localeChains(localization.locales)
  function deliveryPath(model: string, locale: string | undefined) {
    if (!locale) return []
    const result: string[] = []
    for (const code of chains.get(locale) ?? [locale]) {
      if (!modelLocales.get(model)?.has(code) || context.allowsLocale?.(model, code) === false) break
      result.push(code)
    }
    return result
  }
  const scopes = new Map(schema.models.map(entry => [entry.model.id, [entry.document, entry.localized].flatMap((table, tableIndex) =>
    table?.columns.flatMap((column, index) => column.fieldPath && publicPath(entry.model.fields, column.fieldPath)
      ? [{ definition: column, alias: `c${tableIndex}_${index}`, localized: tableIndex === 1 }] : []) ?? [])]))
  let alias = 0
  let required: ReadonlyMap<string, ReadonlySet<string>> | undefined
  const nextAlias = () => `content_${++alias}`

  function scope(model: CompiledModel): Scope {
    const physical = models.get(model.id)
    if (!physical) throw new Error('Content model mapping unavailable')
    return { model: physical, name: nextAlias(), columns: (scopes.get(model.id) ?? []).filter(column => !required || required.get(model.id)?.has(column.definition.fieldPath!.join('.'))) }
  }

  function source(entry: Scope, locale: string | undefined, draft: boolean): SQL {
    const { model, columns } = entry
    locale ??= model.localized ? localization.defaultLocale : undefined
    const path = deliveryPath(model.model.id, locale)
    const localePolicyAllows = !model.localized || path.length > 0
    const grants = draft && model.model.publishing ? context.draftGrant?.resources.filter(grant => grant.model === model.model.id &&
      (grant.locales === 'all' || (locale !== undefined && grant.locales.includes(locale)))) ?? [] : []
    const branch = (parent: PhysicalTable, localized: PhysicalTable | undefined, working: boolean, gate: SQL): SQL => {
      const stage = working ? 'draft' : 'published'
      const parentSource = documentSource(model, locale, stage, new Set(columns.filter(column => !column.localized).map(column => column.definition.name)))
      const translations = localized && localizedSource(model, stage, new Set(columns.filter(column => column.localized).map(column => column.definition.name)))
      // Pick one complete eligible row before filters, pagination, relations or search. Never inherit a draft.
      const localeJoin = !translations ? sql`` : draft || path.length < 2
        ? sql` JOIN ${translations} AS l ON l.parent_id = p.id AND l.locale = ${locale}`
        : sql` JOIN LATERAL (SELECT t.* FROM ${translations} AS t
            WHERE t.parent_id = p.id AND t.locale = ANY(${array(path)})
            ORDER BY array_position(${array(path)}, t.locale) LIMIT 1) AS l ON true`
      const links = (table: PhysicalTable | undefined, alias: string) => working && model.model.publishing && model.relations.some(rel => rel.sourceTable === table?.name)
        ? qualified(alias, '__draft_links') : sql`NULL::jsonb`
      const fields = columns.map(column => sql`, ${qualified(column.localized ? 'l' : 'p', column.definition.name)} AS ${sql.identifier(column.alias)}`)
      return sql`SELECT p.id AS logical_id, ${localized ? sql`l.id` : sql`NULL::text`} AS locale_id, ${localized ? sql`l.locale` : sql`NULL::text`} AS delivery_locale,
        ${links(parent, 'p')} AS shared_links, ${links(localized, 'l')} AS locale_links${sql.join(fields, sql``)}
        FROM ${parentSource} AS p${localeJoin}
        WHERE ${gate} AND ${localePolicyAllows} AND NOT EXISTS (SELECT 1 FROM public.content_trash t WHERE t.model = ${model.model.id} AND t.document_id = p.id)
          ${model.model.upload ? sql`AND EXISTS (SELECT 1 FROM ${publicAssets} m WHERE m.model = ${model.model.id} AND m.id = p.id)` : sql``}`
    }
    const ids = grants.flatMap(grant => grant.ids === 'all' ? [] : [...grant.ids])
    const permitted = grants.some(grant => grant.ids === 'all') ? sql`TRUE` : ids.length ? sql`p.id = ANY(${array(ids)})` : sql`FALSE`
    const publicRows = model.model.publishing
      ? branch(model.document, model.localized, false, sql`NOT (${permitted})`)
      : branch(model.document, model.localized, true, sql`TRUE`)
    const all = grants.length ? sql`${publicRows} UNION ALL ${branch(model.document, model.localized, true, permitted)}` : publicRows
    return sql`(${all}) AS ${sql.identifier(entry.name)}`
  }

  function column(entry: Scope, path: readonly string[]): SQL {
    if (path.length === 1 && path[0] === 'id') return qualified(entry.name, 'logical_id')
    const value = entry.columns.find(column => column.definition.fieldPath?.join('.') === path.join('.'))
    if (!value) throw new Error('Content field mapping unavailable')
    return qualified(entry.name, value.alias)
  }

  function raw(entry: Scope, field: CompiledField, element?: Element): SQL {
    return element ? sql`(${element.value} #> ${array(field.path.split('.').slice(element.depth).map(segment => segment.replace(/\[\]|\{[^}]+\}/g, '')))})` : column(entry, field.path.split('.'))
  }

  function scalar(value: SQL, field: CompiledField, json: boolean): SQL {
    if (!json) return value
    const text = sql`(${value} #>> ARRAY[]::text[])`
    switch (field.dataType) {
      case 'number': return sql`(CASE WHEN jsonb_typeof(${value}) = 'number' THEN (${text})::double precision END)`
      case 'bigInteger': case 'decimal': return sql`(CASE WHEN jsonb_typeof(${value}) = 'string' AND ${text} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${text})::numeric END)`
      case 'boolean': return sql`(CASE WHEN jsonb_typeof(${value}) = 'boolean' THEN (${text})::boolean END)`
      case 'date': return sql`(${text})::date`
      case 'datetime': return sql`(${text})::timestamptz`
      default: return text
    }
  }

  function relation(entry: Scope, field: CompiledField, element?: Element): SQL {
    if (element && field.hasMany) return sql`SELECT item.value #>> ARRAY[]::text[] AS id, item.ordinality AS pos
      FROM jsonb_array_elements(COALESCE(NULLIF(${raw(entry, field, element)}, 'null'::jsonb), ${emptyArray})) WITH ORDINALITY AS item(value, ordinality)`
    if (!field.hasMany) {
      const id = scalar(raw(entry, field, element), field, Boolean(element))
      return sql`SELECT ${id} AS id, 1::bigint AS pos`
    }
    const mapping = entry.model.relations.find(item => item.field.path === field.path)
    if (!mapping) throw new Error('Content relation mapping unavailable')
    const owner = qualified(entry.name, field.localized ? 'locale_id' : 'logical_id')
    const links = sql`(${qualified(entry.name, field.localized ? 'locale_links' : 'shared_links')} -> ${field.path}::text)`
    return sql`SELECT target_id AS id, position::bigint AS pos FROM ${sql.identifier(mapping.name)}
      WHERE source_id = ${owner} AND ${links} IS NULL
      UNION ALL SELECT item.value AS id, item.ordinality AS pos
      FROM jsonb_array_elements_text(${links}) WITH ORDINALITY AS item(value, ordinality)`

  }

  async function execute(statement: SQL): Promise<Row[]> {
    if (context.signal?.aborted || Date.now() >= context.deadline) throw new ContentError(504, 'DATABASE_TIMEOUT', 'The content query timed out.')
    const result = await db.execute(statement)
    if (context.signal?.aborted || Date.now() >= context.deadline) throw new ContentError(504, 'DATABASE_TIMEOUT', 'The content query timed out.')
    if (!Array.isArray(result)) throw new Error('Content adapter result unavailable')
    return result as Row[]
  }

  function predicate(entry: Scope, test: ContentPredicate, view: View, element?: Element): SQL {
    switch (test.kind) {
      case 'identity': return compare(qualified(entry.name, 'logical_id'), test.operator, test.value as JsonValue)
      case 'hierarchy-path': return compare(publicPathValue(entry, view, element), test.operator, test.value)
      case 'relation': {
        const target = scope(test.target), edge = nextAlias()
        return sql`EXISTS (SELECT 1 FROM (${relation(entry, test.field, element)}) AS ${sql.identifier(edge)}
          JOIN ${source(target, view.locale, view.draft)} ON ${qualified(target.name, 'logical_id')} = ${qualified(edge, 'id')}
          WHERE ${predicate(target, test.predicate, view)})`
      }
      case 'hierarchy-relation': {
        const target = scope(test.target), edge = nextAlias(), assigned = nextAlias(), root = nextAlias()
        const matchingRoots = sql`EXISTS (SELECT 1 FROM ${hierarchyNode(target, view, root)}
          JOIN ${source(target, view.locale, view.draft)} ON ${qualified(target.name, 'logical_id')} = ${qualified(root, 'document_id')}
          WHERE ${predicate(target, test.predicate, view)} AND ${qualified(assigned, 'mpath')} <@ ${qualified(root, 'mpath')})`
        return sql`EXISTS (SELECT 1 FROM (${relation(entry, test.field, element)}) AS ${sql.identifier(edge)}
          JOIN ${hierarchyNode(target, view, assigned)} ON ${qualified(assigned, 'document_id')} = ${qualified(edge, 'id')}
          WHERE ${matchingRoots})`
      }
      case 'and': return and(test.predicates.map(child => predicate(entry, child, view, element)))
      case 'or': return sql`(${sql.join(test.predicates.map(child => predicate(entry, child, view, element)), sql` OR `)})`
      case 'not': return sql`NOT (${predicate(entry, test.predicate, view, element)})`
      case 'condition': {
        if (test.field.type === 'relationship') {
          const model = models.get(test.field.relationTo ?? '')?.model
          if (!model?.contentPublic) throw new Error('Public relation target unavailable')
          const target = scope(model)
          const edge = nextAlias()
          const targetId = qualified(target.name, 'logical_id')
          if (test.field.hasMany) {
            return sql`EXISTS (SELECT 1 FROM (${relation(entry, test.field, element)}) AS ${sql.identifier(edge)}
              JOIN ${source(target, view.locale, view.draft)} ON ${targetId} = ${qualified(edge, 'id')}
              WHERE ${compare(targetId, test.operator, test.value)})`
          }
          const value = sql`(SELECT ${targetId} FROM (${relation(entry, test.field, element)}) AS ${sql.identifier(edge)}
            JOIN ${source(target, view.locale, view.draft)} ON ${targetId} = ${qualified(edge, 'id')})`
          return compare(value, test.operator, test.value)
        }
        return compare(scalar(raw(entry, test.field, element), test.field, Boolean(element)), test.operator, test.value)
      }
      case 'quantifier': {
        const field = test.field
        let from: SQL
        let inner: SQL
        if (field.type === 'relationship') {
          const model = models.get(field.relationTo ?? '')?.model
          if (!model?.contentPublic) throw new Error('Public relation target unavailable')
          const target = scope(model)
          const edge = nextAlias()
          from = sql`(${relation(entry, field, element)}) AS ${sql.identifier(edge)} JOIN ${source(target, view.locale, view.draft)}
            ON ${qualified(target.name, 'logical_id')} = ${qualified(edge, 'id')}`
          inner = predicate(target, test.predicate, view)
        } else {
          const name = nextAlias()
          from = sql`jsonb_array_elements(${jsonArray(raw(entry, field, element))}) AS ${sql.identifier(name)}(value)`
          inner = predicate(entry, test.predicate, view, { value: qualified(name, 'value'), depth: field.path.split('.').length })
        }
        const matching = test.quantifier === 'every' ? sql`(${inner}) IS NOT TRUE` : inner
        const exists = sql`EXISTS (SELECT 1 FROM ${from} WHERE ${matching})`
        return test.quantifier === 'some' ? exists : sql`NOT ${exists}`
      }
    }
  }

  function project(entry: Scope, projection: ContentProjection | undefined, view: View, element?: Element): SQL {
    if (!projection) return object([['id', qualified(entry.name, 'logical_id')]])
    return object(projection.fields.map(item => [item.name, fieldProjection(entry, item, view, element)] as const))
  }

  function fieldProjection(entry: Scope, item: ContentProjectionField, view: View, element?: Element): SQL {
    if (item.mode === 'identity') return qualified(entry.name, 'logical_id')
    if (item.mode === 'hierarchy') return hierarchyProjection(entry, item, view)
    const { field } = item
    if (!field) throw new Error('Public projection field unavailable')
    if (field.type === 'computed') return nullJson
    if (item.mode === 'relation') {
      if (!item.target) return field.hasMany ? emptyArray : nullJson
      const target = scope(item.target)
      const edge = nextAlias(), row = nextAlias()
      const position = qualified(edge, 'pos')
      const targetId = qualified(target.name, 'logical_id')
      const filtering = item.where ? sql`WHERE ${predicate(target, item.where, view)}` : sql``
      const order = item.sort?.length ? [...item.sort.map(sort => orderBy(sortValue(target, sort, view), sort.direction, sort.nulls)), sql`${targetId} ASC`] : [sql`${position} ASC`]
      const limit = field.hasMany ? (item.limit ?? 100) : 1
      const checkOverflow = field.hasMany === true && item.limit === undefined
      const ordering = sql.join(order, sql`, `)
      const candidates = sql`SELECT ${project(target, item.projection, view)} AS value,
        row_number() OVER (ORDER BY ${ordering}) AS position
        FROM (${relation(entry, field, element)}) AS ${sql.identifier(edge)}
        JOIN ${source(target, view.locale, view.draft)} ON ${targetId} = ${qualified(edge, 'id')}
        ${filtering} ORDER BY ${ordering} LIMIT ${limit + Number(checkOverflow)}`
      if (!field.hasMany) return sql`(SELECT value FROM (${candidates}) AS ${sql.identifier(row)})`
      return sql`(SELECT ${aggregate(limit, checkOverflow)} FROM (${candidates}) AS ${sql.identifier(row)})`
    }
    if (field.type === 'group') {
      const projected = project(entry, item.projection ?? { fields: [] }, view, element)
      return element ? sql`CASE WHEN jsonb_typeof(${raw(entry, field, element)}) = 'object' THEN ${projected} ELSE NULL END` : projected
    }
    if (field.type === 'richText') {
      const value = raw(entry, field, element)
      return sql`CASE WHEN ${value} IS NULL THEN NULL::jsonb
        WHEN octet_length((${value})::text) > ${CONTENT_QUERY_LIMITS.richTextBytes} THEN '{"$contentLimit":true}'::jsonb
        ELSE ${value} END`
    }
    if (field.type === 'array' || field.type === 'blocks') {
      const sourceValue = raw(entry, field, element)
      const child = nextAlias(), rows = nextAlias()
      const childValue = qualified(child, 'value')
      const childContext = { value: childValue, depth: field.path.split('.').length }
      const blockType = sql`(${childValue} ->> 'type')`
      const blocks = Object.entries(item.blocks ?? {})
      const noValue = sql`${sourceValue} IS NULL OR ${sourceValue} = 'null'::jsonb`
      if (field.type === 'blocks' && !blocks.length) {
        return sql`CASE WHEN ${noValue} THEN ${nullJson} ELSE ${emptyArray} END`
      }
      const value = field.type === 'blocks'
        ? sql`CASE ${blockType} ${sql.join(blocks.map(([type, plan]) => sql`WHEN ${type} THEN
          ${project(entry, plan, view, childContext)} || jsonb_build_object('type', ${blockType})`), sql` `)} END`
        : project(entry, item.projection ?? { fields: [] }, view, childContext)
      const blockWhere = field.type === 'blocks' ? sql`WHERE ${blockType} = ANY(${array(blocks.map(([type]) => type))})` : sql``
      const limit = item.limit ?? 200
      return sql`CASE WHEN ${noValue} THEN ${nullJson} ELSE
        (SELECT ${aggregate(limit, item.limit === undefined)} FROM (SELECT ${value} AS value, ${qualified(child, 'pos')} AS position
          FROM jsonb_array_elements(${jsonArray(sourceValue)}) WITH ORDINALITY AS ${sql.identifier(child)}(value, pos)
          ${blockWhere} ORDER BY ${qualified(child, 'pos')} LIMIT ${limit + Number(item.limit === undefined)}) AS ${sql.identifier(rows)}) END`
    }
    const rawValue = raw(entry, field, element)
    if (field.dataType === 'bigInteger' || field.dataType === 'decimal') return element ? rawValue : sql`to_jsonb((${rawValue})::text)`
    return sql`to_jsonb(${rawValue})`
  }

  function hierarchyNode(entry: Scope, view: View, aliasName: string): SQL {
    return hierarchyNodeProjection(entry.model.model.id, view.locale,
      entry.model.model.publishing && !view.draft ? 'published' : 'draft', aliasName)
  }

  function publicPathValue(entry: Scope, view: View, element?: Element): SQL {
    const model = entry.model.model
    const slug = model.fields.find(field => field.name === 'slug')
    if (!model.path || !slug) return nullJson
    const ownSlug = scalar(raw(entry, slug, element), slug, Boolean(element))
    if (model.path.mode === 'slug') {
      return sql`CASE WHEN NULLIF(btrim(${ownSlug}), '') IS NULL THEN NULL ELSE '/' || btrim(${ownSlug}) END`
    }
    const current = nextAlias(), ancestor = nextAlias(), values = scope(model)
    const slugValue = scalar(raw(values, slug), slug, false)
    return sql`(SELECT CASE WHEN count(NULLIF(btrim(${slugValue}), '')) = max(nlevel(${qualified(current, 'mpath')}))
      THEN '/' || string_agg(btrim(${slugValue}), '/' ORDER BY nlevel(${qualified(ancestor, 'mpath')}))
      ELSE NULL END
      FROM ${hierarchyNode(entry, view, current)}
      JOIN ${hierarchyNode(entry, view, ancestor)} ON ${qualified(ancestor, 'mpath')} @> ${qualified(current, 'mpath')}
      JOIN ${source(values, view.locale, view.draft)} ON ${qualified(values.name, 'logical_id')} = ${qualified(ancestor, 'document_id')}
      WHERE ${qualified(current, 'document_id')} = ${qualified(entry.name, 'logical_id')})`
  }

  function hierarchyProjection(entry: Scope, item: ContentProjectionField, view: View): SQL {
    if (item.hierarchyOperation === 'path') return publicPathValue(entry, view)
    const targetModel = item.target
    if (!targetModel || !item.hierarchyOperation) return item.hierarchyOperation === 'parent' ? nullJson : emptyArray
    const target = scope(targetModel)
    const current = nextAlias(), node = nextAlias(), row = nextAlias()
    const currentPath = sql`(SELECT ${qualified(current, 'mpath')} FROM ${hierarchyNode(entry, view, current)}
      WHERE ${qualified(current, 'document_id')} = ${qualified(entry.name, 'logical_id')})`
    const currentParent = sql`(SELECT ${qualified(current, 'parent_id')} FROM ${hierarchyNode(entry, view, current)}
      WHERE ${qualified(current, 'document_id')} = ${qualified(entry.name, 'logical_id')})`

    if (item.hierarchyOperation === 'inverse') {
      const field = item.field
      if (!field || field.type !== 'relationship' || !field.relationTo) return emptyArray
      const relationAlias = nextAlias(), assigned = nextAlias()
      const assignmentMatch = item.hierarchyScope === 'subtree'
        ? sql`${qualified(assigned, 'mpath')} <@ ${currentPath}`
        : sql`${qualified(assigned, 'document_id')} = ${qualified(entry.name, 'logical_id')}`
      const matches = sql`EXISTS (SELECT 1 FROM (${relation(target, field)}) AS ${sql.identifier(relationAlias)}
        JOIN ${hierarchyNode(entry, view, assigned)} ON ${qualified(assigned, 'document_id')} = ${qualified(relationAlias, 'id')}
        WHERE ${assignmentMatch})`
      const conditions = and([matches, ...(item.where ? [predicate(target, item.where, view)] : [])])
      const id = qualified(target.name, 'logical_id')
      const ordering = item.sort?.length
        ? [...item.sort.map(sort => orderBy(sortValue(target, sort, view), sort.direction, sort.nulls)), sql`${id} COLLATE "C" ASC`]
        : [sql`${id} COLLATE "C" ASC`]
      const limit = item.limit ?? CONTENT_QUERY_LIMITS.nestedLimit
      const candidates = sql`SELECT ${project(target, item.projection, view)} AS value,
        row_number() OVER (ORDER BY ${sql.join(ordering, sql`, `)}) AS position
        FROM ${source(target, view.locale, view.draft)} WHERE ${conditions}
        ORDER BY ${sql.join(ordering, sql`, `)} LIMIT ${limit + Number(item.limit === undefined)}`
      return sql`(SELECT ${aggregate(limit, item.limit === undefined)} FROM (${candidates}) AS ${sql.identifier(row)})`
    }

    let nodeFilter: SQL
    let ordering: SQL
    if (item.hierarchyOperation === 'parent') {
      nodeFilter = sql`${qualified(node, 'document_id')} = ${currentParent}`
      ordering = sql`${qualified(node, 'document_id')} COLLATE "C" ASC`
    } else if (item.hierarchyOperation === 'children') {
      nodeFilter = sql`${qualified(node, 'parent_id')} = ${qualified(entry.name, 'logical_id')}`
      ordering = sql`${qualified(node, 'sibling_rank')} ASC, ${qualified(node, 'document_id')} COLLATE "C" ASC`
    } else if (item.hierarchyOperation === 'ancestors') {
      nodeFilter = sql`${qualified(node, 'mpath')} @> ${currentPath} AND ${qualified(node, 'document_id')} <> ${qualified(entry.name, 'logical_id')}`
      ordering = sql`nlevel(${qualified(node, 'mpath')}) ASC`
    } else {
      nodeFilter = sql`${qualified(node, 'mpath')} <@ ${currentPath} AND ${qualified(node, 'document_id')} <> ${qualified(entry.name, 'logical_id')}`
      const orderNode = nextAlias()
      ordering = sql`ARRAY(SELECT ${qualified(orderNode, 'sibling_rank')} FROM ${hierarchyNode(entry, view, orderNode)}
        WHERE ${qualified(orderNode, 'mpath')} @> ${qualified(node, 'mpath')}
          AND ${qualified(orderNode, 'mpath')} <@ ${currentPath} ORDER BY nlevel(${qualified(orderNode, 'mpath')})) ASC`
    }
    const filtering = item.where ? sql`AND ${predicate(target, item.where, view)}` : sql``
    const many = item.hierarchyOperation !== 'parent'
    const limit = item.limit ?? CONTENT_QUERY_LIMITS.nestedLimit
    const candidates = sql`SELECT ${project(target, item.projection, view)} AS value,
      row_number() OVER (ORDER BY ${ordering}) AS position
      FROM ${hierarchyNode(entry, view, node)}
      JOIN ${source(target, view.locale, view.draft)} ON ${qualified(target.name, 'logical_id')} = ${qualified(node, 'document_id')}
      WHERE ${nodeFilter} ${filtering}
      ORDER BY ${ordering} LIMIT ${many ? limit + Number(item.limit === undefined) : 1}`
    if (!many) return sql`(SELECT value FROM (${candidates}) AS ${sql.identifier(row)})`
    return sql`(SELECT ${aggregate(limit, item.limit === undefined)} FROM (${candidates}) AS ${sql.identifier(row)})`
  }

  async function query(input: ContentQuery, boundary?: ContentCursorBoundary) {
    const after = boundary?.keys
    alias = 0
    required = contentFieldUsage(input)
    const root = scope(input.model)
    const from = source(root, input.locale, input.draft)
    const id = sql`(${qualified(root.name, 'logical_id')} COLLATE "C")`
    let rankingScope: string | undefined
    let rankingJoin: SQL = sql``
    let rankingMembership: SQL | undefined
    if (input.order) {
      const sourceId = input.order.scope === 'global' ? 'global' : input.order.relationship
      const contextId = input.order.scope === 'global' ? '' : input.order.contextId
      const [ranking] = await execute(rankingSettings(input.model.id, sourceId, contextId))
      if (!ranking || ranking.enabled !== true || input.order.scope === 'context' && ranking.source_enabled !== true) {
        throw new ContentError(400, 'INVALID_ORDER', 'The requested ranking is unavailable.')
      }
      rankingScope = ranking.mode === 'global' ? '' : input.locale ?? ''
      // Membership is authoritative in the source relationship. Rank rows can lag a newly-created document until
      // the organizer synchronizes that scope, so retain members without a rank and place them deterministically last.
      rankingJoin = rankingPosition(input.model.id, sourceId, contextId, rankingScope, id)
      if (input.order.scope === 'context') {
        const [direction, sourceModelId, ...sourcePath] = sourceId.split(':')
        const relationshipModel = models.get(sourceModelId!)
        const fieldPath = sourcePath.join(':')
        const relationshipField = relationshipModel?.model.fields.find(field => field.type === 'relationship' && field.path === fieldPath)
        if (!relationshipModel?.model.contentPublic || !relationshipField || !relationshipField.content?.public ||
          direction === 'out' && (sourceModelId !== input.model.id || !relationshipField.relationTo) ||
          direction === 'in' && relationshipField.relationTo !== input.model.id || !['out', 'in'].includes(direction ?? '')) {
          throw new ContentError(400, 'INVALID_ORDER', 'The requested ranking is unavailable.')
        }
        const contextModelId = direction === 'out' ? relationshipField.relationTo! : sourceModelId!
        const contextModel = models.get(contextModelId)
        if (!contextModel?.model.contentPublic) throw new ContentError(400, 'INVALID_ORDER', 'The requested ranking is unavailable.')
        const contextScope = scope(contextModel.model)
        const contextRows = source(contextScope, input.locale, input.draft)
        const edge = nextAlias()
        const membership = direction === 'out'
          ? sql`EXISTS (SELECT 1 FROM LATERAL (${relation(root, relationshipField)}) AS ${sql.identifier(edge)}
              JOIN ${contextRows} ON ${qualified(contextScope.name, 'logical_id')} = ${qualified(edge, 'id')}
              WHERE ${qualified(contextScope.name, 'logical_id')} = ${contextId})`
          : sql`EXISTS (SELECT 1 FROM ${contextRows}
              JOIN LATERAL (${relation(contextScope, relationshipField)}) AS ${sql.identifier(edge)} ON ${qualified(edge, 'id')} = ${id}
              WHERE ${qualified(contextScope.name, 'logical_id')} = ${contextId})`
        rankingMembership = membership
      }
    }
    const filters = [
      ...(rankingMembership ? [rankingMembership] : []),
      ...(input.id ? [sql`${id} = ${input.id}`] : []),
      ...(input.where ? [predicate(root, input.where, input)] : []),
    ]
    const candidates = sql`content_candidates`
    const eligible = sql`SELECT ${sql.identifier(root.name)}.* FROM ${from} WHERE ${and(filters)}`
    const search = input.search !== undefined ? await postgresPublicSearchMatches(db, schema, {
      model: input.model.id, fields: input.searchFields?.map(field => field.path) ?? [],
      ...(input.locale ? { locale: input.locale } : {}), query: input.search,
      delivery: deliveryPath(input.model.id, input.locale), stage: input.model.publishing ? 'published' : 'draft', candidates,
    }) : undefined
    const joined = search ? sql`${candidates} AS ${sql.identifier(root.name)} JOIN (${search}) AS matched ON matched.document_id COLLATE "default" = ${qualified(root.name, 'logical_id')} ${rankingJoin}` : sql`${from} ${rankingJoin}`
    const searchCte = search ? sql`${candidates} AS NOT MATERIALIZED (${eligible}), ` : sql``
    const prefix = search ? sql`WITH ${candidates} AS NOT MATERIALIZED (${eligible}) ` : sql``
    const eligibility = search ? [] : filters
    const page = input.pagination
    let total: number | undefined
    if (input.operation === 'count' || (page?.mode !== undefined && page.total)) {
      // Each search branch already checks membership in the authorized candidates.
      // Its DISTINCT ON yields one row per logical document before hydration.
      const counted = search ? sql`(${search}) matched` : joined
      const [row] = await execute(sql`${prefix}SELECT count(*)::text AS total FROM ${counted} WHERE ${and(eligibility)}`)
      total = Number(row?.total)
      if (!Number.isSafeInteger(total)) throw new ContentError(422, 'QUERY_LIMIT', 'The exact count exceeds the supported range.')
    }
    if (input.operation === 'count' || (total !== undefined && (page?.offset ?? 0) >= total)) return { rows: [], ...(total === undefined ? {} : { total }) }
    const values = input.sort.map(sort => ({ value: sortValue(root, sort, input), direction: sort.direction, nulls: sort.nulls ?? 'last' as const }))
    if (input.order) values.push({ value: sql`order_position.rank`, direction: 'asc' as const, nulls: 'last' as const })
    if (search && !input.sort.length) values.push({ value: sql`matched.score`, direction: 'desc', nulls: 'last' as const })
    if (!input.sort.some(sort => sort.path.join('.') === 'id')) values.push({ value: id, direction: 'asc', nulls: 'last' as const })
    const visibleLimit = page?.limit ?? 20
    const limit = input.operation === 'find' ? visibleLimit + (page?.mode === 'page' && page.total ? 0 : 1) : input.operation === 'findOne' ? 2 : 1
    const offset = page?.mode === 'page' ? page.offset : 0
    const cursorOrder = values.map(({ value, direction, nulls }) => ({ expression: value, direction, nulls, nullable: value !== id }))
    const keyed = page?.mode === 'cursor' ? buildKeyset(cursorOrder, after, boundary?.reverse ?? false, boundary?.inclusive) : undefined
    const before = keyed ? [keyed.order] : values.map(({ value, direction, nulls }) => orderBy(value, direction, nulls))
    const position = keyed && after ? [keyed.predicate] : []
    const selected = project(root, input.projection, input)
    // Bound the root page before acquiring projected nested values.
    const candidateColumns = sql.join(values.map(({ value }, index) => sql`${value} AS ${sql.identifier(`key_${index}`)}`), sql`, `)
    const keyValues = values.map((_, index) => qualified(root.name, `key_${index}`))
    // Keep SQL ordering numeric, but preserve exact cursor boundaries through the JSON driver.
    const projectedOrder = cursorOrder.map((column, i) => ({ ...column, expression: keyValues[i]! }))
    const projectedKeys = keyed && buildKeyset(projectedOrder, undefined, boundary?.reverse ?? false)
    const keys = projectedKeys?.keys ?? emptyArray
    const order = values.map(({ direction, nulls }, index) => orderBy(keyValues[index]!, direction, nulls))
    const rowPosition = sql`row_number() OVER (ORDER BY ${projectedKeys?.order ?? sql.join(order, sql`, `)})`
    const displayed = input.operation === 'findOne' ? sql`count(*) OVER () = 1` : sql`${rowPosition} <= ${visibleLimit}`
    const projectValue = input.operation === 'find' || input.operation === 'findOne'
      ? sql`CASE WHEN ${displayed} THEN ${selected} ELSE '{}'::jsonb END` : selected
    let rows = await execute(sql`WITH ${searchCte}page_rows AS MATERIALIZED (
      SELECT ${sql.identifier(root.name)}.*, ${candidateColumns} FROM ${joined}
      WHERE ${and([...eligibility, ...position])} ORDER BY ${sql.join(before, sql`, `)} LIMIT ${limit}${offset ? sql` OFFSET ${offset}` : sql``}
    ), projected AS MATERIALIZED (
      SELECT ${projectValue} AS value, ${keys} AS keys, ${rowPosition} AS position
      FROM page_rows AS ${sql.identifier(root.name)}
    ) SELECT CASE WHEN sum(octet_length(value::text)) OVER () > ${CONTENT_QUERY_LIMITS.responseBytes} THEN NULL ELSE value END AS value, keys
      FROM projected ORDER BY position`)
    const hasMore = page?.mode === 'cursor' && rows.length > (page.limit)
    let hasPrev = false
    let hasNext = false
    if (page?.mode === 'cursor') {
      const selectedRows = rows.slice(0, page.limit)
      rows = boundary?.reverse ? selectedRows.reverse() : selectedRows
      if (boundary) {
        const opposite = buildKeyset(cursorOrder, boundary.keys, !boundary.reverse, !boundary.inclusive)
        const [exists] = await execute(sql`${prefix}SELECT EXISTS (
          SELECT 1 FROM ${joined} WHERE ${and([...eligibility, opposite.predicate])}
          ORDER BY ${opposite.order} LIMIT 1) AS found`)
        const oppositeExists = exists?.found === true
        hasPrev = boundary?.reverse ? hasMore : oppositeExists
        hasNext = boundary?.reverse ? oppositeExists : hasMore
      } else {
        hasPrev = false
        hasNext = hasMore
      }
    } else if (page?.mode === 'page') {
      hasNext = total === undefined ? rows.length > page.limit : page.offset + rows.length < total
      if (page.page > 1 && !rows.length && total === undefined) {
        const [previous] = await execute(sql`${prefix}SELECT 1 FROM ${joined} WHERE ${and(eligibility)}
          ORDER BY ${sql.join(before, sql`, `)} LIMIT 1 OFFSET ${Math.max(0, page.offset - page.limit)}`)
        hasPrev = previous !== undefined
      }
      rows = rows.slice(0, page.limit)
    } else if (page?.mode === 'off') {
      hasNext = rows.length > page.limit
    }
    return {
      rows: rows.map(row => {
        if (row.value === null) throw new ContentError(422, 'QUERY_LIMIT', 'The projected record exceeds the response limit.')
        return { value: row.value as JsonValue, keys: row.keys as readonly CursorKey[] }
      }),
      ...(total === undefined ? {} : { total }),
      ...(page?.mode === 'cursor' || page?.mode === 'page' ? { hasPrev, hasNext } : {}),
    }
  }

  function sortValue(entry: Scope, sort: ContentSort, view: View): SQL {
    if (sort.path.join('.') === 'path') return sql`(${publicPathValue(entry, view)} COLLATE "C")`
    const value = column(entry, sort.path)
    return sort.field.dataType === 'string' || sort.path.join('.') === 'id' ? sql`(${value} COLLATE "C")` : value
  }

  return {
    localization: () => localization,
    query,
    async rankedSearch(queries, window) {
      const branches: SQL[] = []
      for (const input of queries) {
        alias = 0
        required = contentFieldUsage(input)
        const root = scope(input.model)
        const from = source(root, input.locale, false)
        const filter = input.where ? predicate(root, input.where, input) : sql`true`
        const candidates = sql`content_candidates`
        const matches = await postgresPublicSearchMatches(db, schema, {
          model: input.model.id, fields: input.searchFields?.map(field => field.path) ?? [],
          ...(input.locale ? { locale: input.locale } : {}), query: input.search!,
          delivery: deliveryPath(input.model.id, input.locale), stage: input.model.publishing ? 'published' : 'draft', candidates,
        })
        branches.push(sql`(WITH ${candidates} AS NOT MATERIALIZED (
          SELECT ${sql.identifier(root.name)}.* FROM ${from} WHERE ${filter}
        ) SELECT ${input.model.id}::text AS model, matched.document_id, matched.score
          FROM (${matches}) matched)`)
      }
      const result = await databaseWindow(db, { ...window, select: sql`model, document_id`,
        from: sql`FROM (${sql.join(branches, sql` UNION ALL `)}) ranked WHERE true`,
        order: [{ expression: sql`score`, direction: 'desc', nullable: false },
          { expression: sql`model COLLATE "C"`, direction: 'asc', nullable: false },
          { expression: sql`document_id COLLATE "C"`, direction: 'asc', nullable: false }] })
      return { results: result.rows.map(row => ({ model: String(row.model), id: String(row.document_id) })), pagination: result.pagination }
    },
    async queryByIds(input, ids) {
      if (input.operation !== 'findById' || input.order || input.draft ||
        !ids.length || ids.length > CONTENT_QUERY_LIMITS.compositeQueries) return
      alias = 0
      required = contentFieldUsage(input)
      const root = scope(input.model)
      const from = source(root, input.locale, input.draft)
      const id = qualified(root.name, 'logical_id')
      // Keep the lookup identity outside the user's projection. If the combined
      // SQL representation is too large, preserve individual error attribution.
      const rows = await execute(sql`WITH projected AS MATERIALIZED (
        SELECT ${id} AS lookup_id, ${project(root, input.projection, input)} AS value
        FROM ${from} WHERE ${id} = ANY(${array(ids)})
      ) SELECT lookup_id, CASE WHEN sum(octet_length(value::text)) OVER () > ${CONTENT_QUERY_LIMITS.responseBytes}
        THEN NULL ELSE value END AS value FROM projected`)
      if (rows.some(row => row.value === null)) return
      return new Map(rows.map(row => [String(row.lookup_id), row.value as JsonValue]))
    },
    async visible(model, ids, locale, draft) {
      if (!ids.length || !model.contentPublic) return new Set()
      required = new Map()
      const target = scope(model), id = qualified(target.name, 'logical_id')
      const rows = await execute(sql`SELECT ${id} AS id FROM ${source(target, locale, draft)} WHERE ${id} = ANY(${array(ids)})`)
      return new Set(rows.map(row => String(row.id)))
    },
    async assets(model, ids) {
      if (!ids.length || !model.upload) return []
      required = new Map()
      const target = scope(model), id = qualified(target.name, 'logical_id')
      const rows = await execute(sql`SELECT ${id} AS id, m.storage, m.object_key, m.file ->> 'filename' AS filename, m.file ->> 'contentType' AS mime_type,
        (m.file ->> 'width')::double precision AS width, (m.file ->> 'height')::double precision AS height,
        (m.file ->> 'duration')::double precision AS duration, (m.file ->> 'size')::double precision AS size
        FROM ${source(target, undefined, false)} JOIN ${publicAssets} m ON m.model = ${model.id} AND m.id = ${id}
        WHERE ${id} = ANY(${array(ids)})`)
      return rows.map(row => ({ id: String(row.id), storage: String(row.storage), objectKey: String(row.object_key), filename: row.filename as string | null, mimeType: row.mime_type as string | null,
        width: row.width as number | null, height: row.height as number | null, size: row.size as number | null, duration: row.duration as number | null }))
    },
  }
}

function aggregate(limit: number, checkOverflow: boolean): SQL {
  const values = sql`COALESCE(jsonb_agg(value ORDER BY position), ${emptyArray})`
  return checkOverflow ? sql`CASE WHEN count(*) > ${limit} THEN '{"$contentLimit":true}'::jsonb ELSE ${values} END` : values
}

function orderBy(value: SQL, direction: 'asc' | 'desc', nulls: 'first' | 'last' = 'last'): SQL {
  return sql`${value} ${direction === 'asc' ? sql`ASC` : sql`DESC`} NULLS ${nulls === 'first' ? sql`FIRST` : sql`LAST`}`
}

function compare(column: SQL, operator: string, value: JsonValue | undefined): SQL {
  if (operator === 'exists') return value === false ? sql`${column} IS NULL` : sql`${column} IS NOT NULL`
  if (operator === 'equals') return value === null ? sql`${column} IS NULL` : sql`COALESCE(${column} = ${value}, FALSE)`
  if (operator === 'notEquals') return value === null ? sql`${column} IS NOT NULL` : sql`COALESCE(${column} <> ${value}, FALSE)`
  if (operator === 'in' && Array.isArray(value)) {
    const nonNull = value.filter(entry => entry !== null)
    const matches = nonNull.length ? sql`COALESCE(${column} IN (${sql.join(nonNull.map(entry => sql`${entry}`), sql`, `)}), FALSE)` : sql`FALSE`
    return value.includes(null) ? sql`(${column} IS NULL OR ${matches})` : matches
  }
  if (operator === 'contains') return sql`COALESCE(position(${value} IN ${column}) > 0, FALSE)`
  if (operator === 'startsWith') return sql`COALESCE(starts_with(${column}, ${value}), FALSE)`
  if (operator === 'endsWith') return sql`COALESCE(right(${column}, char_length(${value})) = ${value}, FALSE)`
  const comparison = { gt: sql`>`, gte: sql`>=`, lt: sql`<`, lte: sql`<=` }[operator as 'gt' | 'gte' | 'lt' | 'lte']
  if (!comparison) throw new Error('Unsupported content predicate')
  return sql`COALESCE(${column} ${comparison} ${value}, FALSE)`
}

function publicPath(fields: readonly CompiledField[], path: readonly string[]): boolean {
  const field = fields.find(entry => entry.name === path[0])
  return Boolean(field?.content?.public && (path.length === 1 || publicPath(field.fields ?? [], path.slice(1))))
}

function jsonArray(value: SQL): SQL {
  return sql`CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE ${emptyArray} END`
}

function object(entries: readonly (readonly [string, SQL])[]): SQL {
  if (!entries.length) return sql`'{}'::jsonb`
  return sql`(SELECT jsonb_object_agg(content_fields.key, content_fields.value) FROM (VALUES
    ${sql.join(entries.map(([key, value]) => sql`(${key}::text, to_jsonb(${value}))`), sql`, `)}
  ) AS content_fields(key, value))`
}

