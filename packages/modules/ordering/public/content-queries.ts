import { sql } from 'aonida/database/postgres/orm/sql'

export const rankingSettings = (model: string, sourceId: string, contextId: string) =>
  sql`SELECT r.mode, r.enabled, s.enabled AS source_enabled
        FROM aonida_ordering.cms_ordering_rankings r LEFT JOIN aonida_ordering.cms_ordering_sources s ON s.model = r.model AND s.source = r.source
        WHERE r.model = ${model} AND r.source = ${sourceId} AND r.context_id = ${contextId}`

export const rankingPosition = (model: string, sourceId: string, contextId: string, rankingScope: string, id: import('aonida/database/postgres/orm/sql').SQL) =>
  sql`LEFT JOIN aonida_ordering.cms_ordering_positions order_position ON order_position.model = ${model}
        AND order_position.source = ${sourceId} AND order_position.context_id = ${contextId}
        AND order_position.locale = ${rankingScope} AND order_position.document_id = ${id}`
