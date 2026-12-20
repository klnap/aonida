import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, text } from '../src/models/declarations.js'

const model = 'memos'
const memos = Model.collection({
  name: model,
  localization: 'none',
  lifecycle: { drafts: true, revisions: true },
  fields: { title: text() },
})
test(
  'permanent deletion rolls back with its audit record and retries erase only owned history',
  () =>
    customScenario([memos], async ({ services: { api }, dashboard, sql, request }) => {
      const client = await dashboard()
      const create = async (title) => {
        const doc = await api.create({ model, data: { title } })
        const id = doc.id
        const revisionId = (await api.findRevisions({ model, id })).results[0].id
        await api.setRevisionCheckpoint({ model, id, revisionId, name: title + ' label' })
        return { model, id, revisionId, version: doc.version }
      }
      const target = await create('Retired memo')
      const other = await create('Surviving memo')
      const { id, revisionId } = target
      const { trashReceipt } = await client.moveToTrash(model, id, target.version)
      const { trashedAt, version: expectedVersion } = trashReceipt
      const impact = await client.previewImpact({ model, id, operation: 'purge' })
      expect(impact.permanentDeletion).toMatchObject({
        revisions: 1,
        checkpoints: 1,
        comments: 0,
        threads: 0,
      })
      const body = { trashedAt, expectedVersion, impactToken: impact.token }
      const path = '/api/admin/models/memos/documents/' + id + '/trash'
      const history = async () =>
        await sql`SELECT id,action,changes,revision_references FROM aonida_content.operation_logs WHERE resource_id IN (${id},${revisionId}) ORDER BY id`
      const original = await history()
      expect(JSON.stringify(original)).toContain('Retired memo label')
      for (const invalid of [
        { impactToken: '' },
        { impactToken: 'invalid' },
        { trashedAt: 'today' },
        { extra: true },
      ])
        await request(path, 'DELETE', { ...body, ...invalid }, 400)
      await request(path + '?stage=published', 'DELETE', body, 403)
      for (const stale of [
        { trashedAt: '2020-01-01T00:00:00.000Z' },
        { expectedVersion: expectedVersion + 1 },
        { expectedVersion: 0 },
        { impactToken: '0'.repeat(64) },
      ]) {
        await request(path, 'DELETE', { ...body, ...stale }, 409)
      }
      expect(await history()).toEqual(original)
      await sql`ALTER TABLE aonida_content.operation_logs ADD CONSTRAINT reject_purge CHECK (action <> 'content.purge') NOT VALID`
      try {
        await expect(client.purgeTrash({ model, id, ...body })).rejects.toMatchObject({
          code: 'DATABASE_OPERATION_ERROR',
        })
      } finally {
        await sql`ALTER TABLE aonida_content.operation_logs DROP CONSTRAINT reject_purge`
      }
      expect(await history()).toEqual(original)
      expect((await api.listTrash({ pagination: { total: true }, model })).results).toMatchObject([
        { id, trashedAt, version: expectedVersion },
      ])
      expect((await api.findRevision(target)).snapshot.title).toBe('Retired memo')
      const deleted = await client.purgeTrash({ model, id, ...body })
      expect(deleted).toMatchObject({ model, id, deleted: true })
      await request(path, 'DELETE', body, 409)
      expect(await api.findRevision(target)).toBeNull()
      expect(await api.listTrash({ pagination: { total: true }, model })).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
      const log = await history()
      expect(log).toHaveLength(original.length + 1)
      expect(log.filter((entry) => entry.action === 'content.purge')).toHaveLength(1)
      for (const row of log) expect(row).toMatchObject({ changes: [], revision_references: [] })
      expect(await sql`SELECT id FROM memos WHERE id=${id}`).toEqual([])
      expect((await api.findRevision(other)).snapshot.title).toBe('Surviving memo')
      expect(await api.getRevisionCheckpoint(other)).toMatchObject({ name: 'Surviving memo label' })
    }),
  60000,
)

test(
  'two confirmations of the same reviewed Trash entry produce one deletion and one conflict',
  () =>
    customScenario([memos], async ({ services: { api }, dashboard, sql }) => {
      const client = await dashboard()
      const { id, version } = await api.create({ model, data: { title: 'Reviewed' } })
      const { trashReceipt } = await client.moveToTrash(model, id, version)
      const impact = await client.previewImpact({ model, id, operation: 'purge' })
      const confirm = () =>
        client.purgeTrash({
          model,
          id,
          expectedVersion: trashReceipt.version,
          trashedAt: trashReceipt.trashedAt,
          impactToken: impact.token,
        })
      const results = await Promise.allSettled([confirm(), confirm()])
      const accepted = results.filter((item) => item.status === 'fulfilled')
      expect(accepted).toMatchObject([{ value: { id, deleted: true } }])
      // A contender can encounter the held lock or arrive after the entry is gone.
      const rejected = results.find((item) => item.status === 'rejected')
      expect(['REFERENCE_BUSY', 'CONCURRENCY_CONFLICT']).toContain(rejected.reason.code)
      await expect(confirm()).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      const audit =
        await sql`SELECT operation_id FROM aonida_content.operation_logs WHERE action='content.purge' AND resource_id=${id}`
      expect(audit).toEqual([{ operation_id: accepted[0].value.operationId }])
      expect(await api.listTrash({ pagination: { total: true }, model })).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
    }),
  60000,
)
