import { inspect } from 'node:util'
import { expect, test } from 'vite-plus/test'
import { deactivate, withinApp } from './runtime.js'
import {
  api,
  cache,
  email,
  importExport,
  jobs,
  logger,
  modules,
  notifications,
  storage,
} from './facades.js'
import { createModuleLifecycle } from './module-lifecycle.js'
import type { App } from './instance.js'

const { get, remember } = cache
const failure = new Error('test failure')
function fixture(name: string) {
  const values = {
    name,
    async get() {
      return this.name
    },
    async remember(_key: string, load: () => unknown) {
      return load()
    },
  }
  return {
    cache: values,
    logger() {
      throw failure
    },
    email: { adapterName: name, deliveryAvailable: false },
    notifications: { types: [], categories: [name] },
    storage: { use: (provider: string) => ({ get: () => name + provider }) },
    modules: { get: () => ({ read: () => name }), optional: () => undefined },
  } as unknown as App
}

test('evaluation, inspection and capture are inert, invocation requires a live host', async () => {
  expect(await Promise.resolve(cache)).toBe(cache)
  expect(inspect(email)).toContain('Getter')
  expect(Reflect.get(cache, Symbol.iterator)).toBeUndefined()
  expect(Object.isFrozen(cache)).toBe(true)
  expect('processBatch' in jobs).toBe(false)
  expect(() => get('key')).toThrow(/app.run/)
  expect(() => api.find({ model: 'article' })).toThrow(/No active execution/)
})

test('captured methods resolve on use, preserve errors and isolate concurrent and nested executions', async () => {
  const a = fixture('a'),
    b = fixture('b')
  expect(() => get('key')).toThrow(/No active execution/)
  await withinApp(a, async () => {
    expect(await get('key')).toBe('a')
    expect(importExport.available).toBe(false)
    expect(() => importExport.inspect({ bytes: new Uint8Array(), filename: 'test.csv' })).toThrow(
      /importExportModule/,
    )
    expect(await remember('key', () => 42)).toBe(42)
    await expect(
      remember('key', () => {
        throw failure
      }),
    ).rejects.toBe(failure)
    expect(() => logger({ level: 'info', event: 'test', component: 'test' })).toThrow(failure)
    const read = storage.use('files').get
    const peer = (modules.get('peer') as { read(): string }).read
    expect(await get('key')).toBe('a')
    const results = await Promise.all(
      [a, b].map((app) =>
        withinApp(app, async () => {
          await Promise.resolve()
          const captured = withinApp(b, () => cache.get)
          expect(withinApp(a, () => email.adapterName)).toBe('a')
          return [await captured('key'), await read('key'), peer(), ...notifications.categories]
        }),
      ),
    )
    expect(results).toEqual([
      ['a', 'afiles', 'a', 'a'],
      ['b', 'bfiles', 'b', 'b'],
    ])
    withinApp(b, () => {
      deactivate(b)
      expect(() => get('key')).toThrow(/closing/)
    })
    expect(await get('key')).toBe('a')
  })
  expect(() => get('key')).toThrow(/No active execution/)
  deactivate(a)
  deactivate(b)
})

test('detached continuations cannot fall through to another default', async () => {
  const a = fixture('a'),
    b = fixture('b')
  try {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let detached!: Promise<unknown>
    await withinApp(a, async () => {
      detached = gate.then(() => get('key'))
    })
    deactivate(a)
    release()
    await expect(detached).rejects.toThrow(/expired/)
    expect(await withinApp(b, () => get('key'))).toBe('b')
  } finally {
    deactivate(b)
  }
})

test('peer methods recheck dependencies and restore the caller after nested synchronous calls', async () => {
  const lifecycle = createModuleLifecycle()
  const root = { ...fixture('root'), modules: lifecycle.resolver }
  let secret!: () => string
  try {
    await lifecycle.initialize(
      [
        {
          name: 'base',
          api: () => ({
            read: () => {
              expect(() => modules.has('base')).toThrow(/must declare/)
              return 'base'
            },
          }),
        },
        {
          name: 'feature',
          modules: { required: ['base'], optional: ['missing'] },
          api: () => ({
            read: () => {
              expect(modules.optional('missing')).toBeUndefined()
              const value = modules.optional('base', (peer) => (peer as { read(): string }).read())
              expect(modules.has('base')).toBe(true)
              expect(() => secret()).toThrow(/must declare/)
              return value
            },
          }),
        },
        { name: 'private', api: () => ({ secret: () => 'secret' }) },
      ],
      root,
      new AbortController().signal,
    )
    withinApp(root, () => {
      secret = (modules.get('private') as { secret(): string }).secret
      expect((modules.get('feature') as { read(): string }).read()).toBe('base')
      expect(secret()).toBe('secret')
    })
  } finally {
    deactivate(root)
    await lifecycle.close()
  }
})

test('captured optional methods cannot cross inactive or disabled application scopes', async () => {
  const active = createModuleLifecycle()
  const disabled = createModuleLifecycle(undefined, ['inventory'])
  const a = { ...fixture('a'), modules: active.resolver }
  const b = { ...fixture('b'), modules: disabled.resolver }
  try {
    await active.initialize(
      [{ name: 'inventory', api: () => ({ available: () => true }) }],
      a,
      new AbortController().signal,
    )
    await disabled.initialize([], b, new AbortController().signal)
    const available = withinApp(a, () =>
      (modules.optional('inventory') as { available(): boolean }).available,
    )
    expect(withinApp(a, available)).toBe(true)
    withinApp(b, () => {
      expect(modules.optional('inventory')).toBeUndefined()
      expect(available).toThrow(/disabled/)
    })
    expect(available).toThrow(/No active execution/)
  } finally {
    await active.close()
    await disabled.close()
  }
})
