import { expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { access, articles, products } from './catalog.js'
import { checkpoint, login, open, release, reserve } from './checkpoint.js'
import { Step, Workflow, type Steps } from './contracts.js'
import { fixture } from './fixture.js'
import { compensate, journal, replay } from './replay.js'

test('article and product imports replay in a new App and refuse incompatible histories', async () => {
  await fixture(async context => {
    const { sql, actor, host, config, email, password } = context
    await journal(sql)
    const article = await replay(context, 'article', articles, ' News ')
    const input = [{ sku: 'a', title: ' Hat ', publish: true }, { sku: 'b', title: 'Bag', publish: false }]
    const published = await replay(context, 'products', products, input)
    expect(published).toHaveLength(1)
    expect(await host.app.api.find({ pagination: { total: true }, model: 'product', stage: 'published' }, { actor }))
      .toMatchObject({ pagination: { total: { items: 1 } }, results: [{ id: published[0], title: 'HAT' }] })
    const fresh = await open(config)
    try {
      const resumed = { host: fresh, actor: await login(fresh, email, password), sql }
      expect(await replay(resumed, 'article', articles, ' News ')).toEqual(article)
      expect(await replay(resumed, 'products', products, input)).toEqual(published)
      expect(await fresh.app.api.find({ pagination: { total: true }, model: 'article' }, { actor: resumed.actor }))
        .toMatchObject({ pagination: { total: { items: 1 } } })
      expect(await fresh.app.api.find({ pagination: { total: true }, model: 'product' }, { actor: resumed.actor }))
        .toMatchObject({ pagination: { total: { items: 2 } } })
    } finally { await fresh.close() }
    await expect(replay(context, 'article', articles, 'different')).rejects.toThrow('conflicting start')
    await expect(replay(context, 'article', { ...articles, version: 2 }, ' News ')).rejects.toThrow('version')
    await expect(replay(context, 'article', articles, ' News ', 'changed-operation')).rejects.toThrow('version')
    await expect(replay(context, 'article', { ...articles, async run() { return article } }, ' News '))
      .rejects.toThrow('incompatible history')
    await expect(replay(context, 'article', { ...articles, async run({ step }) {
      return step.run('fetch', reserve, { title: 'wrong action' })
    } }, ' News ')).rejects.toThrow('incompatible history')
    expect(await sql`SELECT * FROM probe_receipt`).toHaveLength(4)
    await expect(replay(context, 'invalid', articles, ' ')).rejects.toThrow()
    await expect(replay(context, 'invalid-result', {
      ...articles, output: z.object({ id: z.string(), version: z.number().min(1000) }),
    }, 'valid')).rejects.toThrow()
    // Workflow output rejection cannot roll back an earlier committed Operation.
    expect(await sql`SELECT * FROM probe_receipt`).toHaveLength(5)
  })
}, 30000)

const book = (step: Steps, name: string) => step.run(name, reserve, { title: name }, {
  compensate: release, prepare: output => output,
})
const provision = Workflow({
  name: 'tenant.provision', version: 1, access, input: z.string(),
  async run({ step, input }) {
    const tenant = await book(step, 'tenant')
    const result = await step.parallel('resources', [
      branch => book(branch, 'storage'),
      async branch => {
        const seat = await book(branch, 'seat')
        if (input === 'fail') throw new Error('provision failed')
        return seat.id
      },
    ])
    return { tenant, storage: result[0].id, seat: result[1] }
  },
})
const order = Workflow({
  name: 'orders.fulfil', version: 1, access, input: z.string(),
  async run({ step, input }) {
    await book(step, 'stock')
    return step.workflow('provision', provision, input)
  },
})

test('nested and parallel work joins before reverse compensation, resuming after partial failure', async () => {
  await fixture(async context => {
    const { sql, host, actor } = context
    await journal(sql)
    const success = await replay(context, 'saas', order, 'ok')
    expect(await replay(context, 'saas', order, 'ok')).toEqual(success)
    expect(success.storage).not.toBe(success.seat)
    await expect(replay(context, 'order', order, 'fail')).rejects.toThrow('provision failed')
    const orderKeys = async () => (await sql`SELECT key FROM probe_receipt WHERE key LIKE 'undo:%' ORDER BY xid`)
      .map(row => String(row.key))
    // Reject the tenant release after both branches have settled, before its transaction commits.
    await sql.unsafe(`ALTER TABLE probe_receipt ADD CONSTRAINT stop_tenant
      CHECK (key <> 'undo:["order","provision","tenant"]')`)
    await expect(compensate(context, 'order', release)).rejects.toThrow()
    const partial = await orderKeys()
    expect(partial).toHaveLength(2)
    expect(partial.sort()).toEqual(['undo:["order","provision","resources","0","storage"]',
      'undo:["order","provision","resources","1","seat"]'])
    await sql.unsafe('ALTER TABLE probe_receipt DROP CONSTRAINT stop_tenant')
    await compensate(context, 'order', release)
    expect((await orderKeys()).slice(2)).toEqual(['undo:["order","provision","tenant"]', 'undo:["order","stock"]'])
    await compensate(context, 'order', release)
    expect(await orderKeys()).toHaveLength(4)
    const rows = await host.app.api.find({ pagination: { total: true }, model: 'reservation' }, { actor })
    expect(rows.results.filter(row => row.title === 'released')).toHaveLength(4)
    // Another writer already changed the business object. A stale release must not overwrite it.
    await checkpoint(host, actor, 'other-writer', release, success.tenant)
    await expect(compensate(context, 'saas', release)).rejects.toThrow()
    expect(await sql`SELECT key FROM probe_receipt WHERE key='undo:["saas","provision","tenant"]'`).toEqual([])
  })
}, 30000)

test('ambiguous external effect stops on replay, idempotent retry preserves its key', async () => {
  await fixture(async context => {
    await journal(context.sql)
    const calls: string[] = []
    const flow = (mode: 'external' | 'idempotent') => Workflow({
      name: 'billing.charge', version: 1, access, input: z.string(),
      run: ({ input, step }) => step.run('charge', Step({
        name: 'billing.provider', mode, input: z.string(), output: z.number(),
        async run({ key }) {
          calls.push(key)
          if (calls.length < 3) throw new Error('response lost')
          return 42
        },
      }), input),
    })
    await expect(replay(context, 'unsafe', flow('external'), 'x')).rejects.toThrow('response lost')
    await expect(replay(context, 'unsafe', flow('external'), 'x')).rejects.toThrow('reconciliation required')
    await expect(replay(context, 'safe', flow('idempotent'), 'x')).rejects.toThrow('response lost')
    expect(await replay(context, 'safe', flow('idempotent'), 'x')).toBe(42)
    expect(await replay(context, 'safe', flow('idempotent'), 'x')).toBe(42)
    expect(calls).toHaveLength(3)
    expect(calls[1]).toBe(calls[2])
  })
}, 30000)
