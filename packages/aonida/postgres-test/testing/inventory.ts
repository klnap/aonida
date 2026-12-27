import { z } from 'zod'
import { Job, Module } from '../../src/index.js'

export function inventoryFixture(receipts: string[]) {
  return Module({
    name: 'inventory',
    jobs: [Job({
      name: 'inventory.rebuild',
      input: z.object({ sku: z.string() }),
      async run({ input }) {
        receipts.push(input.sku)
        return { indexed: input.sku }
      },
    })],
  })
}
