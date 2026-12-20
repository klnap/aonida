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
function scenario(name, exercise) {
  test(
    name,
    () =>
      customScenario([memos], async ({ services: { api }, dashboard, sql }) => {
        const client = await dashboard()
        const { id, version } = await api.create({ model, data: { title: 'Original' } })
        const identity = { model, id }
        const revisionId = (await api.findRevisions(identity)).results[0].id
        const { trashReceipt } = await client.moveToTrash(model, id, version)
        const receipt = {
          ...identity,
          trashedAt: trashReceipt.trashedAt,
          expectedVersion: trashReceipt.version,
        }
        const purge = {
          ...receipt,
          impactToken: (await client.previewImpact({ ...identity, operation: 'purge' })).token,
        }
        const audit = () =>
          sql`SELECT action,version_before,version_after FROM aonida_content.operation_logs WHERE resource_id=${id} AND action IN ('content.restoreTrash','content.purge')`
        const unchanged = async () => {
          expect(await audit()).toEqual([])
          expect((await api.listTrash({ pagination: { total: true }, model })).results).toMatchObject([
            { id, trashedAt: receipt.trashedAt, version: receipt.expectedVersion },
          ])
          expect((await api.findRevision({ ...identity, revisionId })).snapshot.title).toBe(
            'Original',
          )
        }
        const restored = async () => {
          expect(await audit()).toEqual([
            {
              action: 'content.restoreTrash',
              version_before: receipt.expectedVersion,
              version_after: receipt.expectedVersion + 1,
            },
          ])
          expect((await api.listTrash({ pagination: { total: true }, model })).pagination.total.items).toBe(0)
          expect(await api.findById({ ...identity, stage: 'draft' })).toMatchObject({
            title: 'Original',
            version: receipt.expectedVersion + 1,
          })
        }
        await exercise({ api, client, sql, receipt, purge, unchanged, restored, audit })
      }),
    60000,
  )
}

for (const [first, second] of [
  ['restoreTrash', 'restoreTrash'],
  ['restoreTrash', 'purgeTrash'],
  ['purgeTrash', 'restoreTrash'],
]) {
  scenario(
    'uncommitted ' +
      first +
      ' excludes competing ' +
      second +
      ' and rollback preserves the receipt',
    async ({ api, client, receipt, purge, unchanged, restored, audit }) => {
      const ready = Promise.withResolvers()
      const release = Promise.withResolvers()
      const input = (method) => (method === 'restoreTrash' ? receipt : purge)
      const pending = api.transaction(async (tx) => {
        const result = await tx[first](input(first))
        ready.resolve(result)
        await release.promise
        throw new Error('abort first transaction')
      })
      try {
        const result = await Promise.race([ready.promise, pending])
        if (first === 'restoreTrash') expect(result).toBe(true)
        else expect(result).toMatchObject({ deleted: true })
        await unchanged()
        await expect(client[second](input(second))).rejects.toMatchObject({
          code: 'REFERENCE_BUSY',
        })
      } finally {
        release.resolve()
        await expect(pending).rejects.toThrow('abort first transaction')
      }
      await unchanged()
      if (first === 'restoreTrash') {
        expect(await client.restoreTrash(receipt)).toBe(true)
        await restored()
        await expect(api.purgeTrash(purge)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
        await restored()
      } else {
        expect(await client.purgeTrash(purge)).toMatchObject({ deleted: true })
        await expect(api.restoreTrash(receipt)).rejects.toMatchObject({
          code: 'CONCURRENCY_CONFLICT',
        })
        expect(await audit()).toEqual([
          { action: 'content.purge', version_before: receipt.expectedVersion, version_after: null },
        ])
      }
    },
  )
}

scenario(
  'a caught restore audit failure rolls back the entire transaction including later writes',
  async ({ api, receipt, sql, unchanged, restored }) => {
    await sql`ALTER TABLE aonida_content.operation_logs ADD CONSTRAINT refuse_restore CHECK(action <> 'content.restoreTrash') NOT VALID`
    try {
      let other
      await expect(
        api.transaction(async (tx) => {
          await expect(tx.restoreTrash(receipt)).rejects.toMatchObject({
            code: 'DATABASE_OPERATION_ERROR',
          })
          other = await tx.create({ model, data: { title: 'Independent' } })
        }),
      ).rejects.toMatchObject({ code: 'DATABASE_OPERATION_ERROR' })
      expect(other.title).toBe('Independent')
      expect(await sql`SELECT id FROM memos WHERE id=${other.id}`).toEqual([])
    } finally {
      await sql`ALTER TABLE aonida_content.operation_logs DROP CONSTRAINT refuse_restore`
    }
    await unchanged()
    expect(await api.restoreTrash(receipt)).toBe(true)
    await restored()
  },
)
