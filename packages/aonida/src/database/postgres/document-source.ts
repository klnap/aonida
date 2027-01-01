import { sql } from './orm/sql.js'
import type { SQL } from './orm/sql.js'
import type { PhysicalTable, PostgresModelSchema } from './schema.js'

type Stage = 'draft' | 'published' | undefined
const types = { bytea: 'bytea', text: 'text', doublePrecision: 'double precision', numeric: 'numeric', boolean: 'boolean',
  date: 'date', timestamp: 'timestamptz', integer: 'integer', smallint: 'smallint' }

export function documentSource(model: PostgresModelSchema, locale?: string, stage?: Stage, fields?: ReadonlySet<string>): SQL {
  return source(model, model.document, locale, stage, fields)
}

export function localizedSource(model: PostgresModelSchema, stage?: Stage, fields?: ReadonlySet<string>): SQL {
  return source(model, model.localized!, undefined, stage, fields)
}

export interface ReleaseRow {
  id: string
  locale: string | null
  revision: string | null
  publish: boolean
  shared: boolean
  /** In an ordered stack shared fields may come from a shadowed translation. */
  sharedOnly?: boolean
  pinnedLayer?: boolean
  checkpoint?: { values: Readonly<Record<string, unknown>>; version: number; timestamp: string; member: string }
}

// Join the bounded release manifest to native rows. Unaffected records read
// exclusively from published storage. An explicit revision wins over any draft.
export function releaseSource(model: PostgresModelSchema, localized: boolean, rows: readonly ReleaseRow[]): SQL {
  return source(model, localized ? model.localized! : model.document, undefined, 'published', undefined, rows)
}

// Filtering and ordering operate on typed SQL expressions before pagination.
// A shared edit competes only with changes since its own publication base.
function source(model: PostgresModelSchema, table: PhysicalTable, locale: string | undefined, stage: Stage, fields?: ReadonlySet<string>, preview?: readonly ReleaseRow[]): SQL {
  const name = sql.identifier(table.name)
  if (!model.model.publishing || !model.revisionTable) return name
  if (stage === 'published' && !preview) return sql`(SELECT * FROM ${name} WHERE published_at IS NOT NULL)`
  const localized = table.kind === 'localized'
  const revisions = sql.identifier(model.revisionTable)
  const omitted: SQL[] = []
  const columns = table.columns.filter(c => !fields || !c.fieldPath || fields.has(c.name)).map(column => {
    const key = sql.identifier(column.name)
    if (!column.fieldPath) return sql`r.${key}`
    const path = sql`ARRAY[${sql.join(column.fieldPath.map(part => sql`${part}`), sql`, `)}]::text[]`
    const value = sql`d.snapshot #> ${path}`
    const prefix = (alias: string) => sql`substring((${sql.identifier(alias)}.snapshot #>> ${path})::bytea from 1 for 32)`
    const proposed = column.lookup ? prefix('d') : column.measurementBase ? sql`CASE ${value} ->> 'unit' ${sql.join(
      Object.entries(column.measurementBase.factors).map(([unit, factor]) =>
        sql`WHEN ${unit} THEN (((${value} ->> 'value')::numeric * ${factor.multiplier}::numeric + ${factor.offset}::numeric) * 1e32::numeric)`),
      sql` `)} END` : column.dataType === 'jsonb' ? sql`NULLIF(${value}, 'null'::jsonb)`
      : sql`(d.snapshot #>> ${path})::${sql.raw(types[column.dataType])}`
    const changed = (localized || preview && !model.localized) ? sql`TRUE` : column.encrypted || column.lookup
      ? sql`(r.published_at IS NULL OR b.id IS NULL OR ${prefix('d')} IS DISTINCT FROM ${prefix('b')})`
      : sql`(r.published_at IS NULL OR b.id IS NULL OR ${value} IS DISTINCT FROM (b.snapshot #> ${path}))`
    const useDraft = preview ? sql`(m.revision IS NOT NULL OR ${changed})` : changed
    // JSON null is a supplied value. Only a missing JSON path returns SQL NULL.
    if (column.preservePresence && !column.lookup && !preview)
      omitted.push(sql`CASE WHEN ${useDraft} AND ${value} IS NULL THEN ${column.name}::text END`)
    return sql`CASE WHEN d.id IS NOT NULL AND ${useDraft} THEN ${proposed} ELSE r.${key} END AS ${key}`
  })
  const select = localized
    ? sql`${revisions} d ON d.document_id = r.parent_id AND d.locale = r.locale AND d.status = 'draft'`
    : model.localized
      ? sql`LATERAL (SELECT * FROM ${revisions} v WHERE v.document_id = r.id AND v.status = 'draft'
          AND ((v.locale IS NOT DISTINCT FROM ${locale ?? null}::text AND v.base_version > 0) OR r.published_at IS NULL
            OR (${locale ? sql`NOT EXISTS (SELECT 1 FROM ${sql.identifier(model.localized.name)} current_locale
              WHERE current_locale.parent_id = r.id AND current_locale.locale = ${locale} AND current_locale.published_at IS NOT NULL)` : sql`TRUE`} AND v.version > (
            SELECT coalesce(max(h.version), 0) FROM ${revisions} h WHERE h.document_id = r.id AND h.operation IN ('publish', 'discard'))))
          ORDER BY (v.locale IS NOT DISTINCT FROM ${locale ?? null}::text AND v.base_version > 0) DESC, v.version DESC, v.id DESC LIMIT 1) d ON TRUE`
      : sql`${revisions} d ON d.document_id = r.id AND d.locale IS NULL AND d.status = 'draft'`
  const base = localized ? sql`` : !model.model.lifecycle.revisions
    ? sql`LEFT JOIN LATERAL (SELECT d.id, d.base_snapshot AS snapshot WHERE d.base_snapshot IS NOT NULL) b ON TRUE`
    : sql`LEFT JOIN ${revisions} b ON b.document_id = d.document_id
      AND b.locale IS NOT DISTINCT FROM d.locale AND b.version = d.base_version AND b.operation = 'publish'`
  const relations = model.relations.filter(rel => rel.sourceTable === table.name)
  const overrides = relations.map(relation => {
    const path = sql`ARRAY[${sql.join(relation.path.map(part => sql`${part}`), sql`, `)}]::text[]`
    const changed = (localized || preview && !model.localized) ? sql`TRUE` : sql`r.published_at IS NULL OR b.id IS NULL OR
      (d.snapshot #> ${path}) IS DISTINCT FROM (b.snapshot #> ${path})`
    return sql`CASE WHEN ${preview ? sql`(m.revision IS NOT NULL OR ${changed})` : changed} THEN jsonb_build_object(${relation.field.path}::text,
      COALESCE(NULLIF(d.snapshot #> ${path}, 'null'::jsonb), '[]'::jsonb)) ELSE '{}'::jsonb END`
  })
  const links = relations.length ? sql`, CASE WHEN d.id IS NOT NULL THEN ${sql.join(overrides, sql` || `)} END AS __draft_links` : sql``
  if (preview) {
    // Shared values come from the first selected language only. A locale-only
    // withdrawal must never remove other published translations.
    const manifest = localized ? preview.filter(row => !row.sharedOnly) : !model.localized ? preview : preview.filter((row, index) => row.publish &&
      (row.shared || !preview.some(other => other.id === row.id && other.shared) && preview.findIndex(other => other.id === row.id && other.publish) === index))
      // Legacy previews use the working shared document. Stacks must never read a draft.
      .map(row => row.pinnedLayer ? row : { ...row, revision: null })
    const match = localized ? sql`m.id = r.parent_id AND m.locale = r.locale` : sql`m.id = r.id`
    const revision = localized ? sql`d.document_id = r.parent_id AND d.locale = r.locale` : sql`d.document_id = r.id AND d.locale IS NOT DISTINCT FROM m.locale`
    // Release-only identities have no physical row. Materialize metadata only,
    // leaving the existing typed projection in charge of all business fields.
    const extra = manifest.flatMap(({ id, locale, publish, checkpoint }) => checkpoint && publish ? [{
      id: localized ? checkpoint.member : id, parent_id: id, locale, version: checkpoint.version,
      created_at: checkpoint.timestamp, updated_at: checkpoint.timestamp,
    }] : [])
    const records = !extra.length ? name : sql`(SELECT * FROM ${name} UNION ALL
      SELECT x.* FROM jsonb_populate_recordset(NULL::${name}, ${JSON.stringify(extra)}::jsonb) x
      WHERE NOT EXISTS (SELECT 1 FROM ${name} existing WHERE ${localized
        ? sql`existing.parent_id = x.parent_id AND existing.locale = x.locale` : sql`existing.id = x.id`}))`
    const draft = sql`LEFT JOIN ${revisions} d ON m.publish AND ${revision}
        AND (CASE WHEN m.revision IS NULL THEN d.status = 'draft' ELSE d.id = m.revision END)`
    const candidates = !extra.length ? draft : sql`LEFT JOIN LATERAL (
      SELECT d.* FROM ${revisions} d WHERE m.checkpoint IS NULL AND ${revision}
        AND (CASE WHEN m.revision IS NULL THEN d.status = 'draft' ELSE d.id = m.revision END)
      UNION ALL SELECT c.* FROM jsonb_populate_record(NULL::${revisions},
        jsonb_build_object('id', m.checkpoint->>'member', 'snapshot', m.checkpoint->'values')) c
        WHERE m.checkpoint IS NOT NULL
    ) d ON m.publish`
    return sql`(SELECT ${sql.join(columns, sql`, `)}${links} FROM ${records} r
      LEFT JOIN jsonb_to_recordset(${JSON.stringify(manifest)}::jsonb) AS m(id text, locale text, revision text, publish boolean, shared boolean, checkpoint jsonb) ON ${match}
        ${localized || !model.localized ? sql` ` : sql`AND (m.shared OR r.published_at IS NULL)`}
      ${candidates}
      ${base}
      WHERE COALESCE(m.publish, r.published_at IS NOT NULL))`
  }
  const presence = omitted.length
    ? sql`, CASE WHEN d.id IS NOT NULL THEN to_jsonb(array_remove(ARRAY[${sql.join(omitted, sql`, `)}], NULL)) END AS __draft_omitted`
    : sql``
  return sql`(SELECT ${sql.join(columns, sql`, `)}${links}${presence} FROM ${name} r LEFT JOIN ${select} ${base})`
}

export function relationSource(model: PostgresModelSchema, relation: PostgresModelSchema['relations'][number], stage: Stage, locale?: string): SQL {
  const pairs = sql.identifier(relation.name)
  if (!model.model.publishing || !model.revisionTable) return pairs
  const owners = relation.field.localized ? localizedSource(model, stage) : documentSource(model, locale, stage)
  if (stage === 'published') return sql`(SELECT p.* FROM ${pairs} p JOIN ${owners} o ON o.id = p.source_id)`
  const path = relation.field.path
  return sql`(SELECT o.id AS source_id, links.target_id FROM ${owners} o CROSS JOIN LATERAL (
    SELECT target_id FROM ${pairs} WHERE source_id = o.id AND (o.__draft_links -> ${path}::text) IS NULL
    UNION ALL SELECT jsonb_array_elements_text(o.__draft_links -> ${path}::text)
  ) links)`
}
