import { expect, test } from 'vite-plus/test'
import { inventoryFixture } from '../../packages/aonida/postgres-test/testing/inventory.js'
import { createAppServices } from '../../packages/aonida/src/application/app-services.js'
import { migrate, postgres } from '../../packages/aonida/src/database/postgres/index.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

test('disabled module jobs survive deployment and execute once after reactivation', async () => {
  await withDatabase(async url => {
    await migrate({ url, folder: playgroundMigrations })
    const receipts: string[] = []
    const inventory = inventoryFixture(receipts)
    const start = (enabled: boolean) => createAppServices({
      models: [], modules: [inventory({ enabled })], database: postgres({ url }),
    })
    const first = await start(true)
    const pending = await first.jobs.enqueue('inventory.rebuild', { sku: 'A' }).finally(() => first.close())
    const disabled = await start(false)
    try {
      await expect(disabled.jobs.enqueue('inventory.rebuild', { sku: 'B' })).rejects.toMatchObject({ code: 'OPERATION_NOT_FOUND' })
      expect((await disabled.jobs.processBatch()).claimed).toBe(0)
      expect(receipts).toEqual([])
    } finally { await disabled.close() }
    for (const claimed of [1, 0]) {
      const restored = await start(true)
      try {
        expect((await restored.jobs.processBatch()).claimed).toBe(claimed)
        expect(await restored.jobs.get(pending.id)).toMatchObject({
          status: 'succeeded', result: { indexed: 'A' }, attemptHistory: [{ status: 'succeeded' }],
        })
        expect(receipts).toEqual(['A'])
      } finally { await restored.close() }
    }
  })
}, 30000)
