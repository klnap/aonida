import { escapeIdentifier } from 'pg'
import type { CompiledSchema } from '../../models/schema.js'
import { compilePostgresSchema } from './schema.js'
import { requiredFieldMissingPredicate, requiredFieldTarget } from './impact-counts.js'
import { migrationBaseline, migrationChanges } from './impact-plan.js'

/** Only current compiled identifiers reach SQL. Prior reports never provide executable text. */
export function requiredFieldGuards(schema: CompiledSchema, previous: ReturnType<typeof migrationBaseline>) {
  const plan = migrationChanges(previous, migrationBaseline(schema))
  const physical = compilePostgresSchema(schema)
  const guards = new Map<string, string[]>()
  for (const change of plan.changes) {
    if (change.after?.required && !change.before?.required && (change.risk === 'rewrite' || change.risk === 'loss'))
      throw new Error('Introduce or convert the field as optional, backfill it, then review the required constraint separately.')
    if (change.risk !== 'required') continue
    const target = requiredFieldTarget(schema, change.model, change.path, physical)
    if (!target) throw new Error('Review unsupported required-field storage before migration generation.')
    const table = 'public.' + escapeIdentifier(target.table.name)
    const missing = requiredFieldMissingPredicate(target) + (target.publishedOnly ? ' AND published_at IS NOT NULL' : '')
    // Fail if PostgreSQL would filter any rows through a row-security policy.
    const statements = guards.get(change.owner) ?? ['SET LOCAL row_security = off']
    const lock = 'LOCK TABLE ' + table + ' IN SHARE ROW EXCLUSIVE MODE'
    if (!statements.includes(lock)) statements.push(lock)
    statements.push(`DO $impact$ BEGIN
  IF EXISTS (SELECT 1 FROM ${table} WHERE ${missing}) THEN
    RAISE EXCEPTION 'Missing required values. Backfill and repeat migration review.' USING ERRCODE = '23502';
  END IF;
END $impact$`)
    guards.set(change.owner, statements)
  }
  return guards
}
