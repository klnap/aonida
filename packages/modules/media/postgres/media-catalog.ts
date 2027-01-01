import { pageMetadata } from 'aonida/models/pagination'
import { documentSource, localizedSource } from 'aonida/database/postgres/document-source'
import { OperationError } from "aonida/errors"
import { filterConditionSql } from 'aonida/database/postgres/filter-condition'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Executor } from 'aonida/database/postgres/types'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import { filterGroups, mediaFilterComparison } from 'aonida/database'
import type { DatabaseMediaOperations, DatabasePredicate, DatabasePredicateCondition, MediaCatalogEntry, MediaReferenceEntry } from 'aonida/database'
import type { PhysicalTable, PostgresModelSchema } from 'aonida/database/postgres'
import { databaseWindow } from 'aonida/database/postgres/pagination'
import type { KeyColumn } from 'aonida/database/postgres/pagination'
import { publicMediaFile } from '../metadata.js'
import type { MediaUsagePage } from '../catalog.js'

type CatalogInput = Parameters<DatabaseMediaOperations['listCatalog']>[0]
type UsageInput = Parameters<DatabaseMediaOperations['listUsage']>[0]
type Row = Record<string, unknown>

export function metadataSearch(table: PhysicalTable, paths: readonly string[], query?: string): SQL {
  if (!query?.trim()) return sql``
  const values = table.columns.filter(column => column.fieldPath?.length === 1 && paths.includes(column.fieldPath[0]!))
    .map(column => sql`asset.${sql.identifier(column.name)}`)
  if (paths.includes('@filename')) values.push(sql`object.file->>'filename'`, sql`object.file->>'contentType'`)
  return values.length ? sql`AND strpos(lower(concat_ws(' ', ${sql.join(values, sql`, `)})), lower(${query.trim()})) > 0` : sql`AND FALSE`
}

export function postgresMediaCatalog(db: Executor, models: ReadonlyMap<string, PostgresModelSchema>, fingerprint: string,
  tagPredicate: (filter: NonNullable<CatalogInput['tags']>, model: string, document: SQL) => SQL, releasePins: (owner?: string) => SQL, strongUses: SQL) {
  return {
    async listCatalog(input: CatalogInput) {
      const { plan } = input
      if (input.models.length === 0) return { results: [], pagination: pageMetadata(plan, 0, { total: 0, prev: false, next: false }) }
      const sources = input.models.map(id => {
        const entry = models.get(id)!
        const recordWhere = input.recordWhereByModel?.find(item => item.model === id)?.where
        const recordConstraint = recordWhere ? sql`AND ${recordPredicateSql(recordWhere, entry)}` : sql``
        const title = titleColumn(entry, entry.document)
        const framing = presentation(entry, 'framing')
        const target = entry.model.fields.find(field => field.name === 'poster' && field.type === 'relationship' &&
          field.trackChanges !== false && !field.hasMany)?.relationTo ?? null
        const posterId = presentation(entry, 'poster')
        const posterEntry = target && input.models.includes(target) ? models.get(target) : undefined
        const posterWhere = input.recordWhereByModel?.find(item => item.model === target)?.where
        const posterDocumentJoin = posterEntry
          ? sql`LEFT JOIN ${sql.identifier(posterEntry.document.name)} poster_asset ON poster_asset.id = ${posterId} ${posterWhere ? sql`AND ${recordPredicateSql(posterWhere, posterEntry, 'poster_asset')}` : sql``}`
          : sql``
        const posterFraming = presentation(entry, 'posterFraming')
        return sql`
          SELECT ${id}::text AS model, asset.id, asset.created_at,
            COALESCE(object.file->>'filename', ${title}, asset.id) AS filename,
            ${title} AS title, object.kind, object.file,
            ${framing} AS framing,
            ${target}::text AS poster_model, ${posterId} AS poster_id, poster.file AS poster_file, ${posterFraming} AS poster_framing
          FROM ${sql.identifier(entry.document.name)} asset
          LEFT JOIN public.media object ON object.model = ${id} AND object.id = asset.id AND object.state = 'ready'
          ${posterDocumentJoin}
          LEFT JOIN public.media poster ON poster.model = ${target} AND poster.id = ${posterId}
            AND poster.state = 'ready' AND poster.kind = 'image' ${posterEntry ? sql`` : sql`AND FALSE`}
          WHERE asset.id IS NOT NULL AND object.archived IS NOT TRUE ${recordConstraint} ${metadataSearch(entry.document, input.searchFields.get(id) ?? [], input.search)}
            ${input.tags ? sql`AND ${tagPredicate(input.tags, id, sql`asset.id`)}` : sql``}
        `
      })
      const conditions: SQL[] = []
      if (input.kinds?.length) {
        conditions.push(sql`file IS NOT NULL AND kind IN (${sql.join(input.kinds.map(kind => sql`${kind}`), sql`, `)})`)
      }
      if (input.from) conditions.push(sql`created_at >= ${input.from}::timestamptz`)
      if (input.to) conditions.push(sql`created_at < ${input.to}::timestamptz`)
      if (input.minBytes !== undefined) conditions.push(sql`(file->>'size')::bigint >= ${input.minBytes}`)
      if (input.maxBytes !== undefined) conditions.push(sql`(file->>'size')::bigint <= ${input.maxBytes}`)
      if (input.filterExpression?.length) {
        const columns: Record<string, SQL> = {
          collection: sql`model`, kind: sql`kind`,
          createdAt: sql`(created_at AT TIME ZONE 'UTC')::date`, size: sql`(file->>'size')::bigint`,
        }
        const groups = filterGroups(input.filterExpression).map(group => {
          const parts = group.flatMap(condition => {
            const comparison = mediaFilterComparison(condition)
            if (!comparison) throw new OperationError('QUERY_VALIDATION_ERROR', 'Invalid media filter condition.')
            const clauses = Object.entries(comparison) as [DatabasePredicateCondition['operator'], DatabasePredicateCondition['value']][]
            return clauses.map(([operator, value]) => filterConditionSql(columns[condition.field]!, operator, value))
          })
          return sql`(${sql.join(parts, sql` AND `)})`
        })
        conditions.push(sql`(${sql.join(groups, sql` OR `)})`)
      }
      const where = conditions.length ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``
      const sort = input.sort ?? '-createdAt'
      const column = sort.endsWith('filename') ? sql`lower(filename)` :
        sort.endsWith('size') ? sql`(file->>'size')::bigint` : sql`created_at`
      const order: readonly KeyColumn[] = [
        { expression: column, direction: sort.startsWith('-') ? 'desc' : 'asc', nulls: 'last' },
        { expression: sql`model`, direction: 'asc' },
        { expression: sql`id`, direction: 'asc' },
      ]
      const prefix = sql`WITH source AS (${sql.join(sources, sql` UNION ALL `)}), matches AS (SELECT * FROM source ${where})`
      const window = await databaseWindow(db, {
        plan, secret: input.cursorSecret,
        binding: ['media-catalog/v1', input.models, input.sort ?? '-createdAt', input.search ?? '', input.kinds ?? [], input.from ?? null,
          input.to ?? null, input.minBytes ?? null, input.maxBytes ?? null, input.filterExpression ?? [], input.tags ?? null, input.recordWhereByModel ?? [], input.context?.actor, input.context?.authorization, [...input.searchFields]],
        prefix, select: sql`*`, from: sql`FROM matches WHERE true`, order,
        count: sql`SELECT count(*) AS total_docs FROM matches`,
      })
      return { results: window.rows.map(catalogEntry), pagination: window.pagination }
    },
    async listUsage(input: UsageInput) {
      const uploadModels = [...models.values()].filter(entry => entry.model.upload).map(entry => sql`${entry.model.id}`)
      const assetPoster = uploadModels.length
        ? sql`(path = 'poster' AND owner_model IN (${sql.join(uploadModels, sql`, `)}))`
        : sql`false`
      // Disabled owners still protect their files, but no current schema can
      // authorize their locations or establish that a revision is passive.
      const knownOwner = sql`owner_model IN (SELECT jsonb_array_elements_text(${JSON.stringify([...models.keys()])}::jsonb))`
      const ownerAccess: SQL[] = [knownOwner]
      if (input.locales) ownerAccess.push(sql`(locale = '' OR locale IN (
        SELECT jsonb_array_elements_text(${JSON.stringify(input.locales)}::jsonb)))`)
      if (input.hideWorking) ownerAccess.push(sql`scope <> 'working'`)
      if (input.hideHistory) ownerAccess.push(sql`scope <> 'revision'`)
      for (const access of input.recordWhereByModel ?? []) {
        if (access.deny) {
          ownerAccess.push(sql`owner_model <> ${access.model}`)
          continue
        }
        if (!access.where) continue
        const entry = models.get(access.model)
        if (!entry) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown record authorization model "${access.model}".`)
        const workingPredicate = recordPredicateSql(access.where, entry, 'owner')
        const working = sql`(scope = 'working' AND EXISTS (
          SELECT 1 FROM ${documentSource(entry)} owner
          WHERE owner.id = media_reference.owner_id AND ${workingPredicate}))`
        const published = entry.model.publishing
          ? sql`(scope = 'published' AND EXISTS (
              SELECT 1 FROM ${documentSource(entry, undefined, 'published')} owner
              WHERE owner.id = media_reference.owner_id AND ${recordPredicateSql(access.where, entry, 'owner')}))`
          : sql`false`
        ownerAccess.push(sql`(owner_model <> ${access.model} OR ${working} OR ${published})`)
      }
      const hiddenUsage = (input.visibility ?? []).flatMap(access => access.paths.map(path => {
        const normalized = sql`regexp_replace(media_reference.path, '\\[[^]]*\\]|\\{[^}]*\\}', '', 'g')`
        return sql`(media_reference.owner_model = ${access.model} AND (
          ${normalized} = ${path} OR left(${normalized}, length(${path}) + 1) = ${path} || '.'
        ))`
      }))
      const titleBranches: SQL[] = []
      for (const [model, entry] of models) {
        for (const scope of ['working', 'published', 'revision'] as const) {
          const root = entry.document
          const stage = scope === 'published' ? 'published' : 'draft'
          const locale = entry.localized
          if (scope !== 'working' && !entry.model.publishing) continue
          const localizedTitle = locale ? titleColumn(entry, locale, 'translation') : sql`NULL::text`
          const localized = locale && hasTitle(entry, locale)
            ? sql`LEFT JOIN ${localizedSource(entry, stage)} translation
                ON translation.parent_id = ref.owner_id AND translation.locale = ref.locale`
            : sql``
          titleBranches.push(sql`SELECT ref.page_ordinal, COALESCE(${localizedTitle}, ${titleColumn(entry, root)}) AS title
            FROM page ref JOIN ${documentSource(entry, undefined, stage)} asset ON asset.id = ref.owner_id ${localized}
            WHERE ref.owner_model = ${model} AND ref.scope = ${scope}`)
        }
      }
      const titles = titleBranches.length ? sql.join(titleBranches, sql` UNION ALL `) : sql`SELECT NULL::bigint AS page_ordinal, NULL::text AS title WHERE false`
      const result = rows(await db.execute(sql`
        WITH all_pins AS (${releasePins()}),
        pins AS (${input.releaseOwner ? releasePins(input.releaseOwner) : sql`SELECT NULL::text AS revision_id WHERE false`}),
        global_refs AS (
          SELECT * FROM public.media_reference WHERE asset_model = ${input.model} AND asset_id = ${input.id} ${strongUses}
        ),
        refs AS (
          SELECT *, (scope='revision' AND record_id IN (SELECT revision_id FROM pins)) AS pinned,
            (path LIKE '%.poster' OR ${assetPoster}) AS poster
          FROM public.media_reference WHERE asset_model = ${input.model} AND asset_id = ${input.id} ${strongUses}
          ${ownerAccess.length ? sql`AND ${sql.join(ownerAccess, sql` AND `)}` : sql``}
          ${hiddenUsage.length ? sql`AND NOT (${sql.join(hiddenUsage, sql` OR `)})` : sql``}
        ), page AS (
          SELECT *, row_number() OVER (ORDER BY scope, owner_model, owner_id, locale, record_id, path) AS page_ordinal
          FROM refs ORDER BY scope, owner_model, owner_id, locale, record_id, path
          LIMIT ${input.limit} OFFSET ${input.offset}
        ), titles AS (${titles})
        SELECT EXISTS (SELECT 1 FROM public.media_index_state WHERE id = 'references' AND schema = ${fingerprint}) AS ready,
          CASE
            WHEN NOT EXISTS (SELECT 1 FROM public.media_index_state WHERE id = 'references' AND schema = ${fingerprint}) THEN 'incomplete'
            WHEN EXISTS (SELECT 1 FROM global_refs WHERE NOT (${knownOwner})) THEN 'incomplete'
            WHEN EXISTS (SELECT 1 FROM global_refs WHERE scope <> 'revision'
              OR record_id IN (SELECT revision_id FROM all_pins)) THEN
              CASE WHEN EXISTS (SELECT 1 FROM refs WHERE scope <> 'revision' OR pinned) THEN 'blocked' ELSE 'incomplete' END
            WHEN EXISTS (SELECT 1 FROM global_refs WHERE scope = 'revision' AND source_version IS NULL) THEN 'incomplete'
            WHEN EXISTS (SELECT 1 FROM global_refs WHERE scope = 'revision') THEN
              CASE WHEN EXISTS (SELECT 1 FROM refs WHERE scope = 'revision') THEN 'history-only' ELSE 'incomplete' END
            ELSE 'unused'
          END AS retirement,
          count(*) AS total,
          count(DISTINCT (owner_model, owner_id)) AS documents,
          count(*) FILTER (WHERE scope = 'working') AS working,
          count(*) FILTER (WHERE scope = 'published') AS published,
          count(*) FILTER (WHERE scope = 'revision') AS historical,
          count(*) FILTER (WHERE pinned) AS pinned,
          count(*) FILTER (WHERE poster) AS posters,
          COALESCE((SELECT jsonb_agg(to_jsonb(page) || jsonb_build_object('title', titles.title) ORDER BY page.page_ordinal)
            FROM page LEFT JOIN titles USING (page_ordinal)), '[]'::jsonb) AS docs
        FROM refs
      `))[0]!
      return {
        ready: result.ready === true, retirement: result.retirement as NonNullable<MediaUsagePage['retirement']>,
        total: Number(result.total), documents: Number(result.documents),
        working: Number(result.working), published: Number(result.published),
        historical: Number(result.historical), ...(input.releaseOwner && { pinned:Number(result.pinned) }), posters: Number(result.posters),
        docs: (result.docs as Row[]).map(referenceEntry),
      }
    },
  }
}

function recordPredicateSql(predicate: DatabasePredicate, model: PostgresModelSchema, alias = 'asset'): SQL {
  if (predicate.kind === 'reference') throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Reference filters require document reads.')
  if ('predicates' in predicate) {
    if (!predicate.predicates.length) throw new OperationError('DATABASE_OPERATION_ERROR', 'Empty record authorization predicate.')
    return sql`(${sql.join(predicate.predicates.map(child => recordPredicateSql(child, model, alias)), sql.raw(predicate.kind === 'and' ? ' AND ' : ' OR '))})`
  }
  if (predicate.localized) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Localized record conditions are unsupported in the Media catalog.')
  const fieldPath = predicate.path.join('.')
  const column = predicate.path.length === 1 && predicate.path[0] === 'id'
    ? 'id'
    : predicate.path.length === 1 && predicate.path[0] === 'createdAt'
      ? 'created_at'
      : predicate.path.length === 1 && predicate.path[0] === 'updatedAt'
        ? 'updated_at'
        : model.document.columns.find(candidate => candidate.fieldPath?.join('.') === fieldPath)?.name
  if (!column) throw new OperationError('QUERY_VALIDATION_ERROR', `Unknown record authorization field "${fieldPath}".`)
  return filterConditionSql(sql`${sql.identifier(alias)}.${sql.identifier(column)}`, predicate.operator, predicate.value)
}

function titleField(entry: PostgresModelSchema) {
  const fields = entry.model.fields.filter(field => field.dataType === 'string' && field.trackChanges !== false)
  return fields.find(field => ['title', 'name', 'label'].includes(field.name)) ?? fields[0]
}
function hasTitle(entry: PostgresModelSchema, table: PhysicalTable) {
  const field = titleField(entry)
  return field && table.columns.find(column => column.fieldPath?.length === 1 && column.fieldPath[0] === field.name)
}
function titleColumn(entry: PostgresModelSchema, table: PhysicalTable, alias = 'asset') {
  const column = hasTitle(entry, table)
  return column ? sql`${sql.identifier(alias)}.${sql.identifier(column.name)}` : sql`NULL::text`
}
function presentation(entry: PostgresModelSchema, name: string) {
  const type = name === 'poster' ? 'relationship' : 'mediaFraming'
  const field = entry.model.fields.find(field => field.name === name && field.type === type &&
    field.trackChanges !== false && (name !== 'poster' || !field.hasMany))
  const column = field && entry.document.columns.find(column => column.fieldPath?.length === 1 && column.fieldPath[0] === name)
  return column ? sql`asset.${sql.identifier(column.name)}` : sql`NULL`
}
function rows(value: unknown): Row[] { return value as Row[] }

function catalogEntry(row: Row): MediaCatalogEntry {
  return {
    model: String(row.model), id: String(row.id), filename: String(row.filename),
    createdAt: new Date(String(row.created_at)).toISOString(), kind: row.kind as MediaCatalogEntry['kind'],
    file: publicMediaFile(row.file as import('../metadata.js').StoredMediaFileDetails | null),
    ...(row.framing ? { framing: row.framing as NonNullable<MediaCatalogEntry['framing']> } : {}),
    ...(row.poster_id && row.poster_file ? { poster: {
      model: String(row.poster_model), id: String(row.poster_id), file: publicMediaFile(row.poster_file as import('../metadata.js').StoredMediaFileDetails)!,
      ...(row.poster_framing ? { framing: row.poster_framing as NonNullable<MediaCatalogEntry['framing']> } : {}),
    } } : {}),
  }
}

function referenceEntry(row: Row): MediaReferenceEntry {
  const model = String(row.owner_model)
  const id = String(row.owner_id)
  const recordId = String(row.record_id)
  const locale = row.locale ? String(row.locale) : null
  const scope = row.scope as MediaReferenceEntry['scope']
  const path = String(row.path)
  return {
    occurrenceId: JSON.stringify([model, id, recordId, locale, scope, path]),
    model, id, recordId, locale, scope, path,
    ...(row.pinned === true && { pinned:true }),
    ...(typeof row.source_version === 'string' && { sourceVersion:row.source_version }),
    title: typeof row.title === 'string' ? row.title : null, poster: Boolean(row.poster),
  }
}
