import { sql, type SQL } from 'aonida/database/postgres/orm/sql'
import { OperationError } from 'aonida/errors'
import type { CampaignMember, CampaignStore } from '../persistence.js'

export function campaignStore(execute: (query: SQL) => PromiseLike<Record<string, unknown>[]>): CampaignStore {
  const conflict = () => new OperationError('CONCURRENCY_CONFLICT', 'Reload the release and campaign version before saving.')
  const memberFrom = (releaseId: string, id: string, row: Record<string, unknown>): CampaignMember => ({
    id, releaseId, model: String(row.model), documentId: String(row.document_id),
    scope: row.scope as CampaignMember['scope'], locale: String(row.locale), version: Number(row.version),
    author: String(row.author), snapshot: row.snapshot as CampaignMember['snapshot'],
  })
  return {
    async reservesIdentity(model, documentId) {
      const [row] = await execute(sql`SELECT 1 FROM public.cms_release_member
        WHERE model = ${model} AND document_id = ${documentId} AND NOT discarded LIMIT 1`)
      return Boolean(row)
    },
    async hasDocument(releaseId, model, documentId) {
      const [row] = await execute(sql`SELECT 1 FROM public.cms_release_member WHERE release_id = ${releaseId}::uuid
        AND model = ${model} AND document_id = ${documentId} AND NOT discarded LIMIT 1`)
      return Boolean(row)
    },
    async read(releaseId, id, version) {
      const [row] = await execute(sql`SELECT m.model, m.document_id, m.scope, m.locale, c.version, c.author, c.snapshot
        FROM public.cms_release_member m JOIN public.cms_release_checkpoint c
          ON c.member_id = m.id AND c.version = COALESCE(${version ?? null}::integer, m.version)
        WHERE m.release_id = ${releaseId}::uuid AND m.id = ${id}::uuid AND (NOT m.discarded OR ${version !== undefined})`)
      return row ? memberFrom(releaseId, id, row) : null
    },
    async readHeads(releaseId, expectedVersion) {
      const rows = await execute(sql`SELECT r.campaign_count, m.id, m.model, m.document_id, m.scope, m.locale,
          c.version, c.author, c.snapshot
        FROM public.cms_content_release r JOIN public.cms_release_member m ON m.release_id = r.id AND NOT m.discarded
        JOIN public.cms_release_checkpoint c ON c.member_id = m.id AND c.version = m.version
        WHERE r.id = ${releaseId}::uuid AND r.version = ${expectedVersion} AND r.status IN ('draft', 'scheduled', 'executing') AND r.entries = '[]'::jsonb
        ORDER BY m.model, m.document_id, m.scope, m.locale, m.id
        LIMIT 101`)
      if (!rows.length || rows.length > 100 || rows.length !== Number(rows[0]!.campaign_count)) return null
      return rows.map(row => memberFrom(releaseId, String(row.id), row))
    },
    async history(releaseId, id, before) {
      const rows = await execute(sql`SELECT c.version, c.author FROM public.cms_release_member m
        JOIN public.cms_release_checkpoint c ON c.member_id = m.id
        WHERE m.release_id = ${releaseId}::uuid AND m.id = ${id}::uuid AND NOT m.discarded
        AND c.version < COALESCE(${before ?? null}::bigint, 2147483648) ORDER BY c.version DESC LIMIT 50`)
      return rows.map(row => ({ version: Number(row.version), author: String(row.author) }))
    },
    async save(member, action, expectedReleaseVersion) {
      const { id, releaseId, model, documentId, scope, locale, version, snapshot, author } = member
      // Take the parent lock first. Independent edits advance the latest release version.
      const delta = action === 'add' ? 1 : action === 'discard' ? -1 : 0
      const [parent] = await execute(sql`UPDATE public.cms_content_release SET version = version + 1,
        campaign_count = campaign_count + ${delta}, updated_at = clock_timestamp()
        WHERE id = ${releaseId}::uuid AND status = 'draft' AND entries = '[]'::jsonb
        AND campaign_count + ${delta} BETWEEN 0 AND 100
        AND (${action === 'edit'} OR version = ${expectedReleaseVersion ?? null}::integer) RETURNING version`)
      if (!parent) throw conflict()
      const rows = action === 'add'
        ? await execute(sql`INSERT INTO public.cms_release_member (id, release_id, model, document_id, scope, locale, version)
          VALUES (${id}::uuid, ${releaseId}::uuid, ${model}, ${documentId}, ${scope}, ${locale}, 1)
          ON CONFLICT DO NOTHING RETURNING id`)
        : await execute(sql`UPDATE public.cms_release_member SET version = version + 1, discarded = ${action === 'discard'}
          WHERE id = ${id}::uuid AND release_id = ${releaseId}::uuid AND version = ${version - 1} AND NOT discarded RETURNING id`)
      if (!rows.length) throw conflict()
      if (action !== 'discard') await execute(sql`INSERT INTO public.cms_release_checkpoint (member_id, version, author, snapshot)
        VALUES (${id}::uuid, ${version}, ${author}, ${JSON.stringify(snapshot)}::jsonb)`)
      return Number(parent.version)
    },
  }
}
