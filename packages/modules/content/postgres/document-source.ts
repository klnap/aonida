import { sql } from 'aonida/database/postgres/orm/sql'
import type { SQL } from 'aonida/database/postgres/orm/sql'
import type { PostgresModelSchema } from 'aonida/database/postgres'

// Resolve pending shared edits before applying record policies, filtering or sorting.
// Unedited fields continue to follow changes from other publications.
export function documentSource(model: PostgresModelSchema, locale: string | undefined, stage: 'draft' | 'published' | undefined, fields?: ReadonlySet<string>): SQL {
  const table = sql.identifier(model.document.name)
  if (stage !== 'draft' || !locale || !model.revisionTable || !model.document.columns.some(c => c.fieldPath)) return table
  const revisions = sql.identifier(model.revisionTable)
  const columns = model.document.columns.filter(column => !fields || column.name === 'id' || fields.has(column.name)).map(column => {
    const name = sql.identifier(column.name)
    if (!column.fieldPath) return sql`r.${name}`
    const path = sql`ARRAY[${sql.join(column.fieldPath.map(key => sql`${key}`), sql`, `)}]::text[]`
    const value = sql`d.snapshot #> ${path}`
    const types = { text: 'text', doublePrecision: 'double precision', numeric: 'numeric', boolean: 'boolean',
      date: 'date', timestamp: 'timestamptz', integer: 'integer', smallint: 'smallint' }
    const proposed = column.dataType === 'jsonb' ? sql`NULLIF(${value}, 'null'::jsonb)`
      : sql`(d.snapshot #>> ${path})::${sql.raw(types[column.dataType])}`
    return sql`CASE WHEN b.id IS NOT NULL AND ${value} IS DISTINCT FROM (b.snapshot #> ${path})
      THEN ${proposed} ELSE r.${name} END AS ${name}`
  })
  return sql`(SELECT ${sql.join(columns, sql`, `)} FROM ${table} r
    LEFT JOIN ${revisions} d ON d.document_id = r.id AND d.locale = ${locale} AND d.status = 'draft'
    LEFT JOIN ${revisions} b ON b.document_id = d.document_id AND b.locale = d.locale
      AND b.version = d.base_version AND b.operation = 'publish')`
}
