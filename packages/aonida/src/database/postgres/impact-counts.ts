import { Client, escapeIdentifier } from 'pg'
import type { CompiledSchema } from '../../models/schema.js'
import { compilePostgresSchema } from './schema.js'
import type { PhysicalColumn, PhysicalTable, PostgresModelSchema } from './schema.js'

export interface RequiredFieldTarget {
  readonly model: PostgresModelSchema
  readonly table: PhysicalTable
  readonly column: PhysicalColumn
  readonly localized: boolean
  readonly publishedOnly: boolean
  readonly revisionTable?: string
  readonly draftLocale: 'null' | 'not-null'
  readonly snapshotPath: readonly string[]
  readonly missingValue: 'sql-null' | 'blank-text'
}

export interface RequiredFieldImpactCounts {
  readonly records: number
  readonly variants: number
  readonly drafts: number
}

const supportedTypes = new Set(['string', 'number', 'bigInteger', 'decimal', 'boolean', 'date', 'datetime'])
const maximumFields = 128
const connectionTimeoutMs = 3_000
const statementTimeoutMs = 2_000
const lockTimeoutMs = 500

/** Resolve a static scalar field to the same physical storage used by PostgreSQL schema generation. */
export function requiredFieldTarget(schema: CompiledSchema, modelId: string, path: string, physical = compilePostgresSchema(schema)): RequiredFieldTarget | undefined {
  if (!modelId || !path || path.length > 512) return undefined
  const model = physical.models.find(entry => entry.model.id === modelId)
  if (!model) return undefined
  const field = model.model.fields.find(entry => entry.path === path)
  if (!field || field.nullable || !supportedTypes.has(field.dataType) || field.encrypted || field.measurement || field.requiredWhen ||
      field.type === 'computed' || field.type === 'group' || field.type === 'array' || field.type === 'blocks' ||
      field.type === 'richText' || field.type === 'relationship') return undefined
  const localized = field.localized
  const table = localized ? model.localized : model.document
  if (!table) return undefined
  const column = table.columns.find(entry => entry.fieldPath?.join('.') === path)
  if (!column || column.encrypted || column.lookup || column.measurementBase ||
      !['text', 'doublePrecision', 'numeric', 'boolean', 'date', 'timestamp'].includes(column.dataType)) return undefined
  return {
    model,
    table,
    column,
    localized,
    publishedOnly: model.model.publishing,
    ...(model.revisionTable && { revisionTable: model.revisionTable }),
    draftLocale: localized ? 'not-null' : 'null',
    snapshotPath: path.split('.'),
    missingValue: model.model.publishing && field.dataType === 'string' ? 'blank-text' : 'sql-null',
  }
}

// Match ECMAScript trim used by publication validation, including nonbreaking spaces.
const whitespace = [9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279]
  .map(code => 'chr(' + code + ')').join(' || ')

export function requiredFieldMissingPredicate(target: RequiredFieldTarget, tableAlias?: string): string {
  const column = `${tableAlias ? `${escapeIdentifier(tableAlias)}.` : ''}${escapeIdentifier(target.column.name)}`
  return target.missingValue === 'blank-text'
    ? `(${column} IS NULL OR btrim(${column}, ${whitespace}) = '')` : `${column} IS NULL`
}

function asCount(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const count = Number(value)
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined
}

async function boundedReadOnlySession(url: string, run: (client: Client) => Promise<void>): Promise<boolean> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: connectionTimeoutMs })
  let connected = false
  let transaction = false
  try {
    await client.connect()
    connected = true
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    transaction = true
    await client.query('SET LOCAL row_security = off')
    await client.query(`SET LOCAL statement_timeout = '${statementTimeoutMs}ms'`)
    await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`)
    await run(client)
    await client.query('COMMIT')
    transaction = false
    return true
  } catch {
    if (transaction) await client.query('ROLLBACK').catch(() => undefined)
    return false
  } finally {
    if (connected) await client.end().catch(() => undefined)
  }
}

function aggregateQuery(target: RequiredFieldTarget) {
  const table = `public.${escapeIdentifier(target.table.name)}`
  const column = requiredFieldMissingPredicate(target)
  const key = target.localized ? 'parent_id' : 'id'
  const parent = escapeIdentifier(key)
  const published = target.publishedOnly ? ` AND ${escapeIdentifier('published_at')} IS NOT NULL` : ''
  const records = `SELECT count(DISTINCT ${parent})::text AS count FROM ${table} WHERE ${column}${published}`
  const variants = target.localized
    ? `SELECT count(*)::text AS count FROM ${table} WHERE ${column}${published}`
    : `SELECT '0'::text AS count`
  const drafts = target.revisionTable
    ? `SELECT count(*)::text AS count FROM public.${escapeIdentifier(target.revisionTable)}
      WHERE status = 'draft' AND locale IS ${target.draftLocale === 'null' ? 'NULL' : 'NOT NULL'}
      AND (snapshot #> $1::text[] IS NULL OR snapshot #> $1::text[] = 'null'::jsonb)`
    : `SELECT '0'::text AS count`
  return `SELECT (${records}) AS records, (${variants}) AS variants, (${drafts}) AS drafts`
}

/** Return exact aggregate counts for measured fields. Missing keys mean the measurement is unknown. */
export async function measureRequiredFields(
  url: string,
  schema: CompiledSchema,
  fields: readonly { readonly model: string; readonly path: string }[],
): Promise<Map<string, RequiredFieldImpactCounts>> {
  const measured = new Map<string, RequiredFieldImpactCounts>()
  if (!url || fields.length === 0 || fields.length > maximumFields) return measured
  const physical = compilePostgresSchema(schema)
  const targets = fields.map(field => ({ key: `${field.model}.${field.path}`, target: requiredFieldTarget(schema, field.model, field.path, physical) }))
  if (!targets.some(item => item.target)) return measured

  const completed = await boundedReadOnlySession(url, async client => {
    for (const [index, item] of targets.entries()) {
      if (!item.target) continue
      const savepoint = `impact_field_${index}`
      try {
        await client.query(`SAVEPOINT ${savepoint}`)
        const result = await client.query(aggregateQuery(item.target), item.target.revisionTable ? [item.target.snapshotPath] : [])
        const row = result.rows[0]
        const records = asCount(row?.records)
        const variants = asCount(row?.variants)
        const drafts = asCount(row?.drafts)
        if (records !== undefined && variants !== undefined && drafts !== undefined) {
          measured.set(item.key, { records, variants, drafts })
        }
        await client.query(`RELEASE SAVEPOINT ${savepoint}`)
      } catch {
        // A failed probe is unknown, never an empty result. Roll back this statement only.
        try {
          await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`)
          await client.query(`RELEASE SAVEPOINT ${savepoint}`)
        } catch { break }
      }
    }
  })
  // Connection or session setup failures leave all affected fields absent.
  if (!completed) measured.clear()
  return measured
}

/** Count logical records whose published locale values conflict before a field becomes shared. */
export async function measureTranslationConflicts(
  url: string,
  schema: CompiledSchema,
  fields: readonly { readonly model: string; readonly path: string }[],
): Promise<Map<string, number>> {
  const measured = new Map<string, number>()
  if (!url || fields.length === 0 || fields.length > maximumFields) return measured
  const physical = compilePostgresSchema(schema)
  const probes = fields.map(field => {
    const key = `${field.model}.${field.path}`
    const target = requiredFieldTarget(schema, field.model, field.path, physical)
    const localized = target?.model.localized
    if (!target || target.localized || !localized || target.column.dataType !== 'text') return { key }
    const table = `public.${escapeIdentifier(localized.name)}`
    const column = escapeIdentifier(target.column.name)
    const published = target.publishedOnly ? ` AND ${escapeIdentifier('published_at')} IS NOT NULL` : ''
    return {
      key,
      query: `SELECT count(*)::text AS count FROM (
        SELECT ${escapeIdentifier('parent_id')} FROM ${table}
        WHERE ${column} IS NOT NULL${published}
        GROUP BY ${escapeIdentifier('parent_id')}
        HAVING count(DISTINCT ${column}) > 1
      ) AS conflicting_records`,
    }
  })
  if (!probes.some(probe => probe.query)) return measured
  const completed = await boundedReadOnlySession(url, async client => {
    for (const [index, probe] of probes.entries()) {
      if (!probe.query) continue
      const savepoint = `impact_conflict_${index}`
      try {
        await client.query(`SAVEPOINT ${savepoint}`)
        const result = await client.query(probe.query)
        const count = asCount(result.rows[0]?.count)
        if (count !== undefined) measured.set(probe.key, count)
        await client.query(`RELEASE SAVEPOINT ${savepoint}`)
      } catch {
        try {
          await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`)
          await client.query(`RELEASE SAVEPOINT ${savepoint}`)
        } catch { break }
      }
    }
  })
  if (!completed) measured.clear()
  return measured
}
