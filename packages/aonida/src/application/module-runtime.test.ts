import { expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { Module } from '../models/types.js'
import { resolveModules } from '../models/registry.js'
import { createModuleLifecycle } from './module-lifecycle.js'
import type { App } from './instance.js'

const host = {} as App
const signal = new AbortController().signal

test('configuration is pure, immutable, strict and redacts Zod input', () => {
  let constructions = 0
  const inventory = Module({
    name: 'inventory',
    title: ' Inventory ',
    author: 'Owner',
    license: 'Proprietary',
    options: z.strictObject({ items: z.array(z.string()).default([]) }),
    services: { repository: () => ++constructions },
  })
  const items = ['one']
  const custom = inventory({ items })
  items.push('two')
  const [direct] = resolveModules([inventory])
  expect(direct).toEqual(inventory())
  expect(direct).toEqual(inventory({ enabled: true }))
  expect(direct).toMatchObject({
    title: 'Inventory',
    license: 'Proprietary',
    options: { items: [] },
  })
  expect(custom).toMatchObject({ options: { items: ['one'] } })
  expect(
    [inventory, inventory.descriptor, custom, (custom as Module).options].every(Object.isFrozen),
  ).toBe(true)
  expect(constructions).toBe(0)
  expect(() => inventory({ other: 1 } as never)).toThrow(/Unknown option/)
  expect(() =>
    Module({ name: 'invalid', options: z.object({ enabled: z.boolean() }) }),
  ).toThrow(/reserved/)
  const payments = Module({
    name: 'payments',
    options: z.object({ key: z.literal('expected') }),
  })
  expect(() => payments({ key: 'secret' } as never)).toThrow(
    /modules.payments.options.key\. Check required options and types\.$/,
  )
  expect(resolveModules([payments({ enabled: false })])).toEqual([])
  expect(() => resolveModules([inventory, inventory({ enabled: false })])).toThrow(/inventory/)
  for (const name of ['constructor', 'prototype', 'then', 'toString', 'bad-name'])
    expect(() => Module({ name })).toThrow()
  let invoked = false
  expect(() =>
    resolveModules([
      (() => {
        invoked = true
      }) as never,
    ]),
  ).toThrow()
  expect(invoked).toBe(false)
})

test('runtime-only edges, private lazy services and direct boundaries survive multiple hosts', async () => {
  let created = 0
  const disposed: string[] = []
  const base = Module({
    name: 'base',
    modules: { optional: ['feature', 'absent'] },
    services: {
      repository: ({ onDispose }) => {
        onDispose(() => {
          disposed.push('base')
        })
        return ++created
      },
    },
    api: ({ services, modules }) => ({
      value: () => services.repository,
      feature: () => modules.optional('feature'),
      absent: () =>
        modules.optional('absent', () => {
          throw Error('unexpected')
        }),
    }),
    setup: ({ modules }) => {
      expect(() => modules.optional('feature')).toThrow(/starting/)
    },
  })
  const feature = Module({
    name: 'feature',
    modules: { required: ['base'] },
    services: { repository: () => 'feature' },
    api: ({ services, modules }) => ({
      value: () => services.repository,
      base: () => modules.get('base'),
    }),
  })
  const list = resolveModules([
    feature,
    base,
    { name: 'consumer', modules: { required: ['feature'] } },
  ])
  const first = createModuleLifecycle(undefined, ['offline'])
  const second = createModuleLifecycle()
  for (const runtime of [first, second]) await runtime.initialize(list, host, signal)
  expect(created).toBe(0)
  const resolver = first.resolver
  expect(resolver.has('offline')).toBe(false)
  expect(resolver.optional('offline')).toBeUndefined()
  expect(() => resolver.get('offline')).toThrow(/disabled/)
  expect(() => resolver.get('missing')).toThrow(/not registered/)
  const api = resolver.get('base') as { value(): number; feature(): unknown; absent(): unknown }
  expect(api).not.toHaveProperty('repository')
  expect(api.feature()).toBe(resolver.get('feature'))
  expect(api.absent()).toBeUndefined()
  expect(api.value()).toBe(api.value())
  expect((second.resolver.get('base') as typeof api).value()).not.toBe(api.value())
  expect((resolver.get('feature') as typeof api).value()).toBe('feature')
  const scoped = first.view('consumer').modules
  expect(() => scoped.has('base')).toThrow(/must declare/)
  expect(() => scoped.optional('base')).toThrow(/must declare/)
  expect(() => scoped.get('base')).toThrow(/must declare/)
  let calls = 0
  expect(
    await resolver.optional('base', async (value) => {
      calls++
      return value
    }),
  ).toBe(api)
  expect(resolver.optional('base', () => ++calls)).toBe(2)
  expect(resolver.optional('missing', () => ++calls)).toBeUndefined()
  expect(calls).toBe(2)
  expect(() =>
    resolver.optional('base', () => {
      throw Error('broken')
    }),
  ).toThrow(/broken/)
  await expect(
    resolver.optional('base', async () => {
      throw Error('denied')
    }),
  ).rejects.toThrow(/denied/)
  await Promise.all([first.close(), second.close(), first.close()])
  expect(disposed).toEqual(['base', 'base'])
  expect(() => api.value()).toThrow(/closed/)
  expect(() => resolver.optional('missing')).toThrow(/closed/)
})

test('failed startup releases partial acquisitions and never reports optional absence', async () => {
  const events: string[] = []
  const broken = Module({
    name: 'broken',
    setup({ onDispose }) {
      onDispose(() => {
        events.push('closed')
      })
      throw Error('broken')
    },
  })
  const lifecycle = createModuleLifecycle()
  await expect(lifecycle.initialize(resolveModules([broken]), host, signal)).rejects.toThrow(
    /broken/,
  )
  expect(() => lifecycle.resolver.optional('broken')).toThrow(/failed/)
  await lifecycle.close()
  expect(events).toEqual(['closed'])
  expect(() =>
    resolveModules([{ name: 'a', modules: { required: ['broken'] } }, broken({ enabled: false })]),
  ).toThrow(/a -> broken/)
})

test('in-process subscriptions retain their own resolver and cannot start host workers', async () => {
  const lifecycle = createModuleLifecycle()
  let listener!: (context: { app: App }) => void
  const application = {
    modules: lifecycle.resolver,
    events: {
      on: (_: unknown, handler: typeof listener) => {
        listener = handler
      },
      emit: async () => listener({ app: application }),
    },
  } as unknown as App
  const event = { name: 'notice.sent', schema: z.string() }
  let calls = 0
  await lifecycle.initialize(
    [
      { name: 'secret' },
      {
        name: 'listener',
        subscriptions: [
          (app) =>
            app.events.on(event, ({ app: scoped }) => {
              expect(scoped).toBe(app)
              expect(() => scoped.modules.has('secret')).toThrow(/must declare/)
              calls++
            }),
        ],
      },
    ],
    application,
    signal,
  )
  expect(application.modules.has('secret')).toBe(true)
  const scoped = lifecycle.view('listener')
  await scoped.events.emit(event, 'hello')
  expect(calls).toBe(1)
  await expect(scoped.close()).rejects.toThrow(/application host/)
  await expect(scoped.jobs.processBatch()).rejects.toThrow(/application host/)
  await lifecycle.close()
})

test('lazy resources acquired after dependent setup are released in reverse dependency order', async () => {
  const releases: string[] = []
  const source = Module({
    name: 'source',
    services: {
      repository: ({ onDispose }) => {
        onDispose(() => {
          releases.push('source')
        })
        return 1
      },
    },
    api: ({ services }) => ({ read: () => services.repository }),
  })
  const consumer = Module({
    name: 'consumer',
    modules: { required: ['source'] },
    setup: () => () => {
      releases.push('consumer')
    },
  })
  const lifecycle = createModuleLifecycle()
  await lifecycle.initialize(resolveModules([consumer, source]), host, signal)
  expect((lifecycle.resolver.get('source') as { read(): number }).read()).toBe(1)
  await lifecycle.close()
  expect(releases).toEqual(['consumer', 'source'])
})

test('the same portable integration resolves only the direct providers in its current host', async () => {
  const inventory = Module({
    name: 'inventory',
    api: { available: (sku: string) => sku === 'book' },
  })
  const calendar = Module({
    name: 'calendar',
    api: { next: () => 'Monday' },
  })
  const shipping = Module<{
    inventory: { available(sku: string): boolean }
    calendar: { next(): string }
  }>()({
    name: 'shipping',
    modules: { required: ['inventory'], optional: ['calendar'] },
    api: ({ modules }) => ({
      estimate: (sku: string) => modules.get('inventory').available(sku)
        ? modules.optional('calendar', peer => peer.next()) ?? 'unknown'
        : 'out of stock',
    }),
  })
  expect(() => resolveModules([shipping, { name: 'warehouse' }])).toThrow(/Missing module dependency/)
  expect(() => resolveModules([shipping, inventory({ enabled: false })])).toThrow(/Disabled module dependency/)
  const online = createModuleLifecycle()
  const offline = createModuleLifecycle(undefined, ['calendar'])
  const consumer = Module({ name: 'store', modules: { required: ['shipping'] } })
  try {
    await online.initialize(resolveModules([consumer, shipping, inventory, calendar]), host, signal)
    await offline.initialize(resolveModules([consumer, shipping, inventory, calendar({ enabled: false })]), host, signal)
    const estimate = (runtime: typeof online) =>
      (runtime.view('store').modules.get('shipping') as { estimate(sku: string): string }).estimate
    expect(estimate(online)('book')).toBe('Monday')
    expect(estimate(offline)('book')).toBe('unknown')
    expect(estimate(online)('other')).toBe('out of stock')
    expect(() => online.view('store').modules.get('inventory')).toThrow(/must declare/)
  } finally {
    await online.close()
    await offline.close()
  }
})

test('module-owned points validate before setup, carry parsed outputs and isolate applications', async () => {
  const atlas = Module({
    name: 'atlas', version: '1',
    extensionPoints: { exporters: z.strictObject({ name: z.string(), limit: z.number().default(2) }) },
    services: {
      limits: ({ contributions }) => contributions.exporters.map(item => item.limit),
    },
    api: ({ services }) => ({ list: () => services.limits }),
  })
  const raw = { name: 'label' }
  const addition = atlas.extend({ exporters: [raw] })
  raw.name = 'changed'
  expect(addition.values.exporters).toEqual([{ name: 'label' }])
  const labels = Module({ name: 'labels', extensions: [addition] })
  const { resolveContributions } = await import('../models/module-extensions.js')
  const { Config } = await import('./config.js')
  for (const modules of [[atlas, labels], [labels, atlas], [atlas]]) {
    const runtime = createModuleLifecycle()
    try {
      await runtime.initialize(resolveContributions(resolveModules(modules), []), host, signal)
      expect((runtime.resolver.get('atlas') as { list(): number[] }).list()).toEqual(modules.length === 1 ? [] : [2])
    } finally { await runtime.close() }
  }
  expect(() => Config({ modules: [labels] })).toThrow(/atlas.*labels/)
  expect(() => Config({ modules: [Module({ name: 'atlas', version: '2' }), labels] })).toThrow(/incompatible.*atlas/)
  expect(() => Config({ modules: [labels, atlas], extensions: [addition] })).toThrow(/atlas.exporters.*labels.*Config.extensions/)
  expect(() => Config({ modules: [atlas], extensions: [{
    ...addition, values: { exporters: [{ name: 'sensitive', limit: false }] },
  }] })).toThrow(/Invalid named contribution atlas.exporters/)
})
