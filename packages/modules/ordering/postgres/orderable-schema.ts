import type { PostgresModelSchema } from 'aonida/database/postgres'

/** Application-owned global ranking storage. Rank is exact, sparse bigint; it is not content data. */
export const orderingRankingsStatement = `CREATE TABLE cms_ordering_rankings (
    model text NOT NULL,
    source text NOT NULL,
    context_id text NOT NULL DEFAULT '',
    mode text NOT NULL DEFAULT 'global' CHECK (mode IN ('global', 'per-locale')),
    enabled boolean NOT NULL DEFAULT true,
    version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (model, source, context_id)
  )`
export const orderingPositionsStatement = `CREATE TABLE cms_ordering_positions (
    model text NOT NULL,
    source text NOT NULL,
    context_id text NOT NULL DEFAULT '',
    locale text NOT NULL DEFAULT '',
    document_id text NOT NULL,
    rank bigint NOT NULL,
    PRIMARY KEY (model, source, context_id, locale, document_id)
  )`
export const orderingScopeVersionsStatement = `CREATE TABLE cms_ordering_scope_versions (
    model text NOT NULL,
    source text NOT NULL,
    context_id text NOT NULL DEFAULT '',
    locale text NOT NULL DEFAULT '',
    version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
    PRIMARY KEY (model, source, context_id, locale)
  )`
export const orderingGlobalEnabledStatement = `ALTER TABLE cms_ordering_rankings ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true`
export const orderingScopeVersionSeedsStatement = `INSERT INTO cms_ordering_scope_versions (model, source, context_id, locale)
  SELECT model, source, context_id, '' FROM cms_ordering_rankings
  UNION SELECT DISTINCT model, source, context_id, locale FROM cms_ordering_positions
  ON CONFLICT DO NOTHING`
export const orderingSourcesStatement = `CREATE TABLE cms_ordering_sources (
    model text NOT NULL,
    source text NOT NULL,
    context_model text NOT NULL,
    field_path text NOT NULL,
    direction text NOT NULL CHECK (direction IN ('member-to-context', 'context-to-member')),
    enabled boolean NOT NULL DEFAULT true,
    PRIMARY KEY (model, source)
  )`
export const orderingOrderIndexStatement = 'CREATE INDEX IF NOT EXISTS cms_ordering_positions_order_c ON cms_ordering_positions (model, source, context_id, locale, rank, document_id COLLATE "C")'

export const orderableSchemaStatements = [
  orderingRankingsStatement,
  orderingGlobalEnabledStatement,
  orderingPositionsStatement,
  orderingScopeVersionsStatement,
  orderingSourcesStatement,
  orderingOrderIndexStatement,
] as const

export function orderableRootStatements(entry: PostgresModelSchema, namespace = 'public'): readonly string[] {
  const model = `'${entry.model.id.replaceAll("'", "''")}'`
  const table = `"${namespace.replaceAll('"', '""')}"."${entry.document.name.replaceAll('"', '""')}"`
  const manual = entry.model.manualOrderField ? entry.document.columns.find(column => column.fieldPath?.join('.') === entry.model.manualOrderField) : undefined
  const order = manual ? `p."${manual.name.replaceAll('"', '""')}" ASC NULLS LAST, p.created_at, p.id` : 'p.created_at, p.id'
  const seed = `INSERT INTO aonida_ordering.cms_ordering_positions (model, source, context_id, locale, document_id, rank)
      SELECT ${model}, 'global', '', '', p.id,
        (row_number() OVER (ORDER BY ${order}) * 4294967296)::bigint
      FROM ${table} p
      ON CONFLICT DO NOTHING`
  return [
    `INSERT INTO aonida_ordering.cms_ordering_rankings (model, source) VALUES (${model}, 'global') ON CONFLICT DO NOTHING`,
    `INSERT INTO aonida_ordering.cms_ordering_scope_versions (model, source, context_id, locale) VALUES (${model}, 'global', '', '') ON CONFLICT DO NOTHING`,
    namespace === 'public' ? seed :
      `DO $seed$ BEGIN IF to_regclass('${table.replaceAll("'", "''")}') IS NOT NULL THEN ${seed}; END IF; END $seed$`,
  ]
}
