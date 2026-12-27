import { z } from 'zod'
import { Operation, api, importExportModule, Model, Module } from '../src/index.js'
import { text } from '../src/fields.js'
import { fixture } from './testing/workflows.js'
import { expect, test } from 'vite-plus/test'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { createAppHost } from '../src/application/instance.js'
import { memoryCache } from '../src/providers/cache/memory.js'
import { cache, importExport, modules } from '../src/application/facades.js'

test('no host becomes a default and draining scopes cannot cross hosts', async () => {
  await withDatabase(async (url) => {
    await migrate({ url, folder: playgroundMigrations })
    const config = {
      database: { url, migrations: playgroundMigrations },
      models: [],
      providers: { cache: memoryCache() },
      logger: () => {},
    }
    const { get } = cache
    await expect(
      createAppHost({
        ...config,
        modules: [
          {
            name: 'failure',
            setup() {
              throw new Error('startup probe')
            },
          },
        ],
      }),
    ).rejects.toThrow(/startup probe/)
    expect(() => get('key')).toThrow(/No active execution/)
    const first = await createAppHost(config)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const pending = createAppHost({
      ...config,
      providers: { cache: memoryCache() },
      modules: [
        importExportModule,
        {
          name: 'second',
          async setup() {
            started.resolve()
            await release.promise
          },
        },
      ],
    })
    try {
      await started.promise
      expect(() => get('key')).toThrow(/No active execution/)
      await first.dispatch(async () => {
        expect(importExport.available).toBe(false)
        expect(modules.has('second')).toBe(false)
        await cache.set('key', 'first')
      })
      release.resolve()
      const second = await pending
      try {
        expect(() => get('key')).toThrow(/No active execution/)
        await second.dispatch(async () => {
          expect(importExport.available).toBe(true)
          const bytes = new TextEncoder().encode('title\nNews\n')
          expect(await importExport.inspect({ filename: 'articles.csv', bytes })).toMatchObject({
            format: 'csv', items: 1,
          })
        })
        await second.app.cache.set('key', 'second')
        const pair = await Promise.all(
          [first, second].map((host) =>
            host.dispatch(async () => {
              const value = await get('key')
              await second.dispatch(async () => expect(await get('key')).toBe('second'))
              expect(await get('key')).toBe(value)
              return value
            }),
          ),
        )
        expect(pair).toEqual(['first', 'second'])
        const finish = Promise.withResolvers<void>()
        const admitted = Promise.withResolvers<void>()
        const work = second.dispatch(async () => {
          admitted.resolve()
          await finish.promise
          expect(() => get('key')).toThrow(/closing/)
        })
        await admitted.promise
        const closing = second.close()
        finish.resolve()
        await Promise.all([work, closing])
        expect(() => get('key')).toThrow(/No active execution/)
        expect(await first.dispatch(() => get('key'))).toBe('first')
      } finally {
        await second.close()
      }
    } finally {
      release.resolve()
      await first.close()
      await (await pending).close()
    }
    expect(() => get('key')).toThrow(/No active execution/)
    const fresh = await createAppHost({ ...config, providers: { cache: memoryCache() } })
    try {
      expect(await fresh.dispatch(() => get('key'))).toBeUndefined()
    } finally {
      await fresh.close()
    }
  })
})

test('model validators and hooks restore their owning module during root writes', async () => {
  const calls: string[] = []
  const feature = Module({
    name: 'catalog',
    models: [
      Model({
        name: 'item',
        localization: 'none',
        schema: {
          title: text({
            required: false,
            validate: ({ schema }) =>
              schema.superRefine(() => {
                expect(() => modules.has('catalog')).toThrow(/must declare/)
                calls.push('validate')
              }),
          }),
        },
      }),
    ],
    hooks: [
      {
        model: 'item',
        beforeCreate() {
          expect(() => modules.has('catalog')).toThrow(/must declare/)
          calls.push('hook')
        },
      },
    ],
  })
  await fixture(feature, async ({ actor, host }) => host.dispatch(async () => {
    await api.create({ model: 'item', data: { title: 'Book' } }, { actor })
    expect(calls).toContain('validate')
    expect(calls).toContain('hook')
    expect(modules.has('catalog')).toBe(true)
  }))
})

test('transaction entry preserves transport cancellation and verified correlation', async () => {
  const request = new Request('https://example.test/')
  const probe = Operation.mutation({
    name: 'probe.inspect', access: { permission: 'documents:read' }, input: z.string(),
    async run({ ctx }) {
      expect(ctx.signal).toBe(request.signal)
      expect(ctx.correlationId).toBe('trusted-id')
      return ctx.actor.id
    },
  })
  await fixture(Module({ name: 'probe', operations: [probe] }), async ({ host, actor }) => {
    await host.runRequest(actor, 'studio', async () => {
      expect(await api.execute(probe, 'ignored')).toBe(actor.id)
    }, 'trusted-id', request)
  })
})

test('public instances expose only their own module services and explicit scopes', async () => {
  const { createApp } = await import('../src/application/instance.js')
  const atlas = Module({
    name: 'atlas', extensionPoints: { labels: z.object({ name: z.string() }) },
    api: ({ contributions }) => ({ names: () => contributions.labels.map(label => label.name) }),
  })
  const addition = atlas.extend({ labels: [{ name: 'museum' }] })
  await withDatabase(async url => {
    await migrate({ url, folder: playgroundMigrations })
    const config = { models: [], modules: [atlas], database: { url, migrations: playgroundMigrations } }
    const a = await createApp({ ...config, extensions: [addition] })
    try {
      const b = await createApp(config)
      try {
        expect(a).not.toHaveProperty('modules')
        expect(a).not.toHaveProperty('auth')
        expect(Object.isFrozen(a.services)).toBe(true)
        expect(a.services.auth.current()).toBeUndefined()
        expect(a.services.rbac.permissions()).toBeUndefined()
        expect(a.services.atlas.names()).toEqual(['museum'])
        expect(b.services.atlas.names()).toEqual([])
        expect(() => modules.get('atlas')).toThrow(/No active execution/)
        await a.run(({ auth }) => {
          expect(auth.actor).toBeUndefined()
          expect(modules.has('atlas')).toBe(true)
        })
      } finally { await b.close() }
      expect(() => b.services.atlas.names()).toThrow(/unavailable/)
      expect(a.services.atlas.names()).toEqual(['museum'])
    } finally { await a.close() }
    await expect(a.run(() => false)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
  })
})
