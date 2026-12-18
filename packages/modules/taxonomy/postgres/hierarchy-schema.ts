import type { PostgresModelSchema } from 'aonida/database/postgres'

/** Adapter-owned tables that require PostgreSQL's native ltree type and GiST index. */
export const hierarchySchemaStatements = [
  'CREATE EXTENSION IF NOT EXISTS ltree WITH SCHEMA public',
  `CREATE TABLE cms_hierarchy_settings (
    model text PRIMARY KEY,
    mode text NOT NULL DEFAULT 'global' CHECK (mode IN ('global', 'per-locale')),
    version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  )`,
  `CREATE TABLE cms_hierarchy_nodes (
    model text NOT NULL,
    locale text NOT NULL DEFAULT '',
    stage text NOT NULL CHECK (stage IN ('draft', 'published')),
    document_id text NOT NULL,
    parent_id text,
    mpath ltree NOT NULL,
    sibling_rank integer NOT NULL CHECK (sibling_rank >= 0),
    icon text,
    PRIMARY KEY (model, locale, stage, document_id),
    CHECK (parent_id IS DISTINCT FROM document_id)
  )`,
  'CREATE INDEX cms_hierarchy_nodes_mpath_gist ON cms_hierarchy_nodes USING gist (mpath)',
  'CREATE INDEX cms_hierarchy_nodes_parent_rank ON cms_hierarchy_nodes (model, locale, stage, parent_id, sibling_rank, document_id)',
] as const

export function hierarchyRootStatements(entry: PostgresModelSchema, namespace = 'public'): readonly string[] {
  const model = `'${entry.model.id.replaceAll("'", "''")}'`
  const roots = (stage: 'draft' | 'published', table: string) => {
    const source = `"${namespace.replaceAll('"', '""')}"."${table.replaceAll('"', '""')}"`
    const seed = `INSERT INTO aonida_hierarchy.cms_hierarchy_nodes
    (model, locale, stage, document_id, parent_id, mpath, sibling_rank)
    SELECT ${model}, '', '${stage}', p.id, NULL, p.id::ltree, (row_number() OVER (ORDER BY p.created_at, p.id) - 1)::integer
    FROM ${source} p ${stage === 'published' ? 'WHERE p.published_at IS NOT NULL' : ''}
    ON CONFLICT (model, locale, stage, document_id) DO NOTHING`
    return namespace === 'public' ? seed :
      `DO $seed$ BEGIN IF to_regclass('${source.replaceAll("'", "''")}') IS NOT NULL THEN ${seed}; END IF; END $seed$`
  }
  return [
    `INSERT INTO aonida_hierarchy.cms_hierarchy_settings (model) VALUES (${model}) ON CONFLICT (model) DO NOTHING`,
    roots('draft', entry.document.name),
    ...(entry.model.publishing ? [roots('published', entry.document.name)] : []),
  ]
}
