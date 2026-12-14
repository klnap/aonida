import { sql } from 'aonida/database/postgres/orm/sql'

export function hierarchyNodeProjection(model: string, locale: string | undefined, stage: 'draft' | 'published', alias: string) {
  return sql`(SELECT * FROM aonida_hierarchy.cms_hierarchy_nodes WHERE model = ${model}
    AND locale = CASE WHEN COALESCE((SELECT mode FROM aonida_hierarchy.cms_hierarchy_settings WHERE model = ${model}), 'global') = 'global'
      THEN '' ELSE ${locale ?? ''} END
    AND stage = ${stage}) AS ${sql.identifier(alias)}`
}
