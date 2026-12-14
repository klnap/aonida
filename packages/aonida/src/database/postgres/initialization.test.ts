import { describe, expect, test } from 'vite-plus/test'
import { MikroORM } from '@mikro-orm/postgresql'
import { postgres } from './index.js'
import type { CompiledSchema } from '../../models/schema.js'

describe('PostgreSQL adapter initialization cleanup', () => {
  test('closes the ORM when optional Outbox composition fails after pool creation', async () => {
    const originalInit = MikroORM.init
    let closed = 0
    MikroORM.init = async () => ({ em: {}, async close() { closed += 1 } } as never)
    try {
      const adapter = postgres({
        url: 'postgres://cms@127.0.0.1/cms',
        outbox: { source: 'not-a-url', targets: ['website'], dispatcher: { async dispatch() { return { status: 'accepted', results: [] } } } },
      })
      await expect(adapter.initialize({ version: 1, models: [] } satisfies CompiledSchema)).rejects.toThrow()
      expect(closed).toBe(1)
    } finally { MikroORM.init = originalInit }
  })
})
