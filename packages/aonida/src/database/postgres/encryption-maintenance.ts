import { Client, escapeIdentifier as q } from 'pg'
import { createHash } from 'node:crypto'
import { protection, type EncryptionConfig } from '../../encryption.js'
import { OperationError } from '../../errors.js'
import type { CompiledField, CompiledSchema } from '../../models/schema.js'
import type { JsonValue } from '../../models/types.js'
import { compilePostgresSchema, physicalIdentifier, type PostgresModelSchema } from './schema.js'
import { exactToken, openField, sealField, transformSnapshot } from './protected-value.js'

type Conversion = { path: string; direction: 'protect' | 'disclose' }
type Options = { url: string; schema: CompiledSchema; encryption: EncryptionConfig; model: string
  convert?: Conversion; rotate?: boolean; apply?: boolean; batch?: number; progress?: (rows: number) => void }

export function transitionMarker(model: string, change: Conversion) {
  return 'aonida_transition_' + createHash('sha256').update(JSON.stringify([model, change.path, change.direction])).digest('hex').slice(0, 20)
}

function reject(message: string): never { throw new OperationError('DATABASE_MIGRATION_ERROR', message) }

function logicalType(fields: readonly CompiledField[], path: readonly string[]): string {
  const field = fields.find(f => f.name === path[0])
  if (!field) return reject('Unknown conversion path.')
  if (path.length > 1) return logicalType(field.fields ?? [], path.slice(1))
  switch (field.dataType) {
    case 'string': return 'text'
    case 'number': return 'double precision'
    case 'boolean': return 'boolean'
    case 'date': return 'date'
    case 'datetime': return 'timestamp with time zone'
    case 'bigInteger': return `numeric(${field.precision ?? 1000},0)`
    case 'decimal': return `numeric(${field.precision ?? 38},${field.scale ?? 18})`
    case 'json': case 'array': case 'blocks': case 'richText': return 'jsonb'
    default: return reject('Unsupported conversion type.')
  }
}

// Only trusted owner migrations can stage or retire columns. The maintenance
// process has no DDL privileges and never changes migration history.
export async function maintainEncryption(options: Options) {
  const keys = protection(options.encryption)
  const entry = compilePostgresSchema(options.schema).models.find(item => item.model.id === options.model)
  const change = options.convert
  const batch = options.batch ?? 50
  if (!entry?.model.encryptedPaths || change && !entry.model.encryptedPaths.includes(change.path) ||
    !Number.isSafeInteger(batch) || batch < 1 || batch > 500 || change && options.rotate)
    return reject('Choose an active protected model, a stored path and a batch size of 1–500.')
  const marker = change && transitionMarker(entry.model.id, change)
  const write = Boolean(options.apply && (change || options.rotate))
  const tables = [entry.document, ...(entry.localized ? [entry.localized] : [])].map(table => ({
    ...table, columns: table.columns.filter(c => !change || c.fieldPath?.join('.') === change.path),
  }))
  const model: PostgresModelSchema = { ...entry, protection: keys, document: tables[0]!, ...(tables[1] && { localized: tables[1] }) }
  const db = new Client({ connectionString: options.url, connectionTimeoutMillis: 5000 })
  const stats = { model: entry.model.id, applied: write, rows: 0, protectedValues: 0, previous: 0, changed: 0, redacted: 0, ...(marker && { marker }) }
  const visit = (id: string) => { stats.protectedValues++; if (id !== keys.active) stats.previous++ }
  try {
    await db.connect()
    await db.query("SET search_path = public, pg_temp")
    await db.query("SET lock_timeout = '5s'")
    if (!(await db.query('SELECT pg_try_advisory_lock(94071330) AS locked')).rows[0].locked)
      return reject('Another protection or search maintenance session is active.')
    if (change && write) {
      // A stale trigger can recreate a plaintext projection. Require the new
      // search definitions and completed full reindex before the first write.
      if ((await db.query("SELECT to_regclass('public.aonida_search_state') AS installed")).rows[0].installed) {
        const { searchFingerprint } = await import('../../../../modules/content/postgres/search-schema.js')
        const expected = searchFingerprint(compilePostgresSchema(options.schema))
        if (!(await db.query('SELECT 1 FROM aonida_search_state WHERE ready AND fingerprint=$1', [expected])).rowCount)
          return reject('Complete full search:reindex against the protected schema first.')
      }
    }
    const names = tables.filter(table => table.columns.some(c => c.encrypted)).map(table => table.name)
    if (entry.revisionTable) names.push(entry.revisionTable)
    for (const name of names) {
      const table = tables.find(t => t.name === name)
      const columns = table?.columns.filter(c => c.encrypted) ?? []
      const catalog = await db.query('SELECT attname, attnotnull, atttypid::regtype::text AS type, format_type(atttypid, atttypmod) AS shape FROM pg_attribute WHERE attrelid=to_regclass($1) AND attnum>0 AND NOT attisdropped', ['public.' + name])
      const types = new Map(catalog.rows.map(c => [String(c.attname), String(c.type)]))
      if (marker && (types.get(marker) !== 'boolean' || !catalog.rows.find(c => c.attname === marker)?.attnotnull)) return reject('Stage the NOT NULL boolean transition marker in the owning migration first.')
      const plain = change && physicalIdentifier(change.path.split('.').map(physicalIdentifier).join('_'))
      const fields = table ? ['id', ...(table.kind === 'localized' ? ['parent_id','locale'] : []),
        ...table.columns.filter(c => c.encrypted || c.lookup).map(c => c.name)] :
        ['id','document_id','locale','snapshot', ...(types.has('base_snapshot') ? ['base_snapshot'] : [])]
      const select = fields.map(q)
      if (table && plain) {
        const type = types.get(plain)
        if (!type || catalog.rows.find(c => c.attname === plain)?.shape !== logicalType(entry.model.fields, change!.path.split('.')))
          return reject('Check the staged logical column and its PostgreSQL type.')
        if (type === 'timestamp with time zone') {
          // A JS Date would silently truncate PostgreSQL microseconds.
          select.push(`to_char(${q(plain)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ${q(plain)}`)
        } else if (type === 'date') select.push(`to_char(${q(plain)}, 'YYYY-MM-DD') AS ${q(plain)}`)
        else select.push(type === 'numeric' ? q(plain) + '::text AS ' + q(plain) : q(plain))
      }
      let cursor: string | null = null
      for (;;) {
        await db.query('BEGIN')
        const pending = marker ? ' AND ' + q(marker) + ' IS TRUE' : ''
        const page: import('pg').QueryResult = await db.query('SELECT ' + select.join(',') + ' FROM ' + q(name) +
          ' WHERE ($1::text IS NULL OR id > $1)' + pending + ' ORDER BY id LIMIT $2' + (write ? ' FOR UPDATE' : ''), [cursor, batch])
        for (const row of page.rows) {
          const id = String(row.document_id ?? row.parent_id ?? row.id)
          const locale = row.locale ?? undefined
          const assignments = new Map<string, unknown>()
          if (!table) {
            for (const key of ['snapshot','base_snapshot']) if (row[key] != null) {
              const previous = stats.previous
              const transformed = transformSnapshot(model, id, locale, row[key], change ?
                change.direction === 'protect' ? 'seal' : 'open' : options.rotate ? 'rotate' : 'open', visit)
              if (change || options.rotate && previous !== stats.previous) {
                if (change?.direction !== 'disclose') transformSnapshot(model, id, locale, transformed, 'open')
                assignments.set(key, JSON.stringify(transformed))
              }
            }
          } else for (const column of columns) {
            const lookup = table.columns.find(c => c.lookup && c.fieldPath?.join('.') === column.fieldPath!.join('.'))
            const raw = row[column.name]
            if (change?.direction === 'protect' && plain) {
              if (raw != null || lookup && row[lookup.name] != null) return reject('Staging destination is not empty.')
              const value: JsonValue = row[plain]
              if (value != null) {
                const sealed = sealField(model, column, id, locale, value)
                openField(model, column, id, locale, sealed)
                assignments.set(column.name, sealed)
                if (lookup) assignments.set(lookup.name, exactToken(model, lookup, value))
                stats.protectedValues++
              }
            } else {
              if (change && plain && row[plain] != null) return reject('Disclosure destination is not empty.')
              if (raw == null) {
                if (lookup && row[lookup.name] != null) return reject('Unexpected lookup on null.')
                continue
              }
              const opened = openField(model, column, id, locale, raw)
              visit(opened.id)
              if (lookup && !exactToken(model, lookup, opened.value).equals(row[lookup.name])) return reject('Exact index verification failed.')
              if (change && plain) {
                if (types.get(plain) === 'timestamp with time zone' && /\.\d{6}\d*[1-9]/.test(String(opened.value)))
                  return reject('Review timestamps exceeding PostgreSQL microsecond precision before disclosure.')
                assignments.set(plain, types.get(plain) === 'jsonb' ? JSON.stringify(opened.value) : opened.value)
              }
              if (options.rotate && opened.id !== keys.active) {
                const sealed = sealField(model, column, id, locale, opened.value)
                openField(model, column, id, locale, sealed)
                assignments.set(column.name, sealed)
              }
            }
          }
          if (marker) assignments.set(marker, false)
          if (assignments.size) {
            stats.changed++
            if (write) {
              const set = [...assignments.keys()].map((key, i) => q(key) + '=$' + (i + 2))
              const result = await db.query('UPDATE ' + q(name) + ' SET ' + set.join(',') + ' WHERE id=$1', [row.id, ...assignments.values()])
              if (result.rowCount !== 1) return reject('Maintenance update did not affect exactly one row.')
            }
          }
          cursor = row.id
          stats.rows++
        }
        await db.query('COMMIT')
        if (page.rows.length) options.progress?.(stats.rows)
        if (page.rows.length < batch) break
      }
    }
    if (change?.direction === 'protect') {
      // Historical diffs can contain an entire parent object. Remove values
      // conservatively for that root, preserving paths, authors and versions.
      let cursor = ''
      for (;;) {
        await db.query('BEGIN')
        const page: import('pg').QueryResult = await db.query(
          "SELECT id, changes FROM operation_logs WHERE resource_model=$1 AND resource_type='document' AND id>$2 ORDER BY id LIMIT $3" +
          (write ? ' FOR UPDATE' : ''), [options.model, cursor, batch])
        for (const row of page.rows) {
          cursor = row.id
          let changed = false
          for (const diff of row.changes) {
            if (diff?.path?.[0]?.name !== change.path.split('.')[0] || diff.before?.kind === 'redacted' && diff.after?.kind === 'redacted') continue
            diff.before = diff.after = { kind: 'redacted' }
            changed = true
          }
          if (changed) {
            stats.redacted++
            if (write) await db.query('UPDATE operation_logs SET changes=$2::jsonb WHERE id=$1', [cursor, JSON.stringify(row.changes)])
          }
        }
        await db.query('COMMIT')
        if (page.rows.length < batch) break
      }
    }
    return stats
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    if (error instanceof OperationError) throw error
    return reject('Protection maintenance failed. Check staging, constraints, keys and availability before resuming.')
  } finally { await db.end() }
}
