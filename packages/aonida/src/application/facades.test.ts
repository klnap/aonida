import { inspect } from 'node:util'
import { expect, test } from 'vite-plus/test'
import { activate, deactivate, withinApp } from './runtime.js'
import {
  api,
  cache,
  email,
  importExport,
  jobs,
  logger,
  module,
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
    module: { get: () => ({ read: () => name }), optional: () => undefined },
  } as unknown as App
}

test('evaluation, inspection and capture are inert, invocation requires a live host', async () => {
  expect(await Promise.resolve(cache)).toBe(cache)
  expect(inspect(email)).toContain('Getter')
  expect(Reflect.get(cache, Symbol.iterator)).toBeUndefined()
  expect(Object.isFrozen(cache)).toBe(true)
  expect('processBatch' in jobs).toBe(false)
  expect(() => get('key')).toThrow(/Await createApp/)
  expect(() => api.find({ model: 'article' })).toThrow(/No initialized/)
})

test('captured methods resolve on use, preserve errors and isolate concurrent and nested executions', async () => {
  const a = fixture('a'),
    b = fixture('b')
  activate(a)
  try {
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
    const peer = (module.get('peer') as { read(): string }).read
    activate(b)
    expect(() => get('key')).toThrow(/Multiple/)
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
  } finally {
    deactivate(a)
    deactivate(b)
  }
})

test('detached continuations cannot fall through to another default', async () => {
  const a = fixture('a'),
    b = fixture('b')
  activate(b)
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
    expect(await get('key')).toBe('b')
  } finally {
    deactivate(b)
  }
})

test('peer methods recheck dependencies and restore the caller after nested synchronous calls', async () => {
  const lifecycle = createModuleLifecycle()
  const root = { ...fixture('root'), module: lifecycle.resolver }
  activate(root)
  let secret!: () => string
  try {
    await lifecycle.initialize(
      [
        {
          name: 'base',
          services: {
            read: () => {
              expect(() => module.has('base')).toThrow(/must declare/)
              return 'base'
            },
          },
        },
        {
          name: 'feature',
          modules: { required: ['base'], optional: ['missing'] },
          services: {
            read: () => {
              expect(module.optional('missing')).toBeUndefined()
              const value = module.optional('base', (peer) => (peer as { read(): string }).read())
              expect(module.has('base')).toBe(true)
              expect(() => secret()).toThrow(/must declare/)
              return value
            },
          },
        },
        { name: 'private', services: { secret: () => 'secret' } },
      ],
      root,
      new AbortController().signal,
    )
    secret = (module.get('private') as { secret(): string }).secret
    expect((module.get('feature') as { read(): string }).read()).toBe('base')
    expect(secret()).toBe('secret')
  } finally {
    deactivate(root)
    await lifecycle.close()
  }
})

test('captured optional methods cannot cross inactive or disabled application scopes', async () => {
  const active = createModuleLifecycle()
  const disabled = createModuleLifecycle(['inventory'])
  const a = { ...fixture('a'), module: active.resolver }
  const b = { ...fixture('b'), module: disabled.resolver }
  try {
    await active.initialize(
      [{ name: 'inventory', services: { available: () => true } }],
      a,
      new AbortController().signal,
    )
    await disabled.initialize([], b, new AbortController().signal)
    const available = withinApp(a, () =>
      (module.optional('inventory') as { available(): boolean }).available,
    )
    expect(withinApp(a, available)).toBe(true)
    withinApp(b, () => {
      expect(module.optional('inventory')).toBeUndefined()
      expect(available).toThrow(/disabled/)
    })
    expect(available).toThrow(/No initialized/)
  } finally {
    await active.close()
    await disabled.close()
  }
})

test('captured Auth services resolve each concurrent App and reject undeclared callers', async () => {
  const { nativeModules } = await import('./native-modules.js')
  const open = async (id: string) => {
    const lifecycle = createModuleLifecycle()
    const app = { ...fixture(id), module: lifecycle.resolver }
    await lifecycle.initialize([...nativeModules.filter(owner => owner.name === 'auth'), { name: 'other' }],
      app, new AbortController().signal, undefined, new Map([['auth', { profile: () => ({ id }) }]]))
    return { lifecycle, app }
  }
  const a = await open('a')
  const b = await open('b')
  try {
    const getUser = withinApp(a.app, () => module.get('auth').getUser)
    const users = await Promise.all([a, b].map(({ app }) => withinApp(app, async () => {
      await Promise.resolve()
      return getUser()?.id
    })))
    expect(users).toEqual(['a', 'b'])
    expect(() => withinApp(a.app, getUser, a.lifecycle.view('other'))).toThrow(/must declare/)
  } finally {
    await Promise.all([a.lifecycle.close(), b.lifecycle.close()])
  }
})
