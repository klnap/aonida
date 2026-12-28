import { workerBatch } from '../../packages/aonida/src/application/worker-batch.js'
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
    const independent: string[] = []
    const catalog = inventoryFixture(independent, 'catalog')
    const start = (enabled: boolean) => createAppServices({
      models: [], modules: [inventory({ enabled }), catalog], database: postgres({ url }),
    })
    const first = await start(true)
    const pending = await first.jobs.enqueue('inventory.rebuild', { sku: 'A' }).finally(() => first.close())
    const disabled = await start(false)
    try {
      await expect(disabled.jobs.enqueue('inventory.rebuild', { sku: 'B' })).rejects.toMatchObject({ code: 'OPERATION_NOT_FOUND' })
      const other = await disabled.jobs.enqueue('catalog.rebuild', { sku: 'C' })
      await disabled.jobs.enqueue('catalog.rebuild', { sku: 'D' })
      const processBatch = workerBatch(options => disabled.jobs.processBatch(options), 1, new AbortController().signal)
      expect((await processBatch({ limit: 10 })).claimed).toBe(1)
      expect((await processBatch()).claimed).toBe(1)
      expect(await disabled.jobs.get(other.id)).toMatchObject({ status: 'succeeded' })
      expect(await disabled.jobs.get(pending.id)).toMatchObject({ status: 'queued', attemptHistory: [] })
      expect([...independent].sort()).toEqual(['C', 'D'])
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
        expect([...independent].sort()).toEqual(['C', 'D'])
      } finally { await restored.close() }
    }
  })
}, 30000)
