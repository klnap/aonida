import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { Operation } from './instance.js'
import { createAppServices } from './app-services.js'
import type { StorageAdapter } from '../providers/storage/types.js'

function storage(close: () => void): StorageAdapter {
  return {
    id: 'test-storage',
    durable: true,
    capabilities: { rangeReads: true, directUpload: false, imageTransformations: false, videoTransformations: false, signedDelivery: false, publiclyReadable: false },
    async put() { throw new Error('not used') },
    async get() { return null },
    async stat() { return null },
    async delete() {},
    close,
  }
}

describe('AppServices provider ownership', () => {
  test('closes configured providers once after normal shutdown, including repeated close calls', async () => {
    let closed = 0
    const adapter = storage(() => { closed += 1 })
    const runtime = await createAppServices({ models: [], providers: { storage: { media: adapter } } })
    await Promise.all([runtime.close(), runtime.close()])
    expect(closed).toBe(1)
  })

  test('provider failure still releases peers exactly once and is reported on repeated close', async () => {
    const released: string[] = []
    const media = storage(() => { released.push('media'); throw new Error('private storage detail') })
    const backups = { ...storage(() => { released.push('backups') }), id: 'backups' }
    const runtime = await createAppServices({ models: [], providers: { storage: { media, backups } } })
    await expect(runtime.close()).rejects.toThrow('One or more providers failed to close.')
    await expect(runtime.close()).rejects.toThrow('One or more providers failed to close.')
    expect(released.sort()).toEqual(['backups', 'media'])
  })

  test('closes configured providers when module validation fails before database initialization', async () => {
    let closed = 0
    const adapter = storage(() => { closed += 1 })
    await expect(createAppServices({
      models: [],
      modules: [{ name: 'brokenModule', modules: { required: ['missingModule'] } }],
      providers: { storage: { media: adapter } },
    })).rejects.toThrow('dependency')
    expect(closed).toBe(1)
  })

  test('rejects duplicate module operations before opening the database', async () => {
    let databaseOpened = 0
    const lookup = Operation.mutation({ name: 'catalog.lookup', input: z.object({}), access: { permission: 'documents:read' }, run: () => null })
    await expect(createAppServices({
      models: [],
      modules: [{ name: 'catalog', operations: [lookup] }, { name: 'search', operations: [lookup] }],
      database: { id: 'must-not-open', async initialize() { databaseOpened++; throw new Error('database must not initialize') } },
    })).rejects.toMatchObject({ code: 'DUPLICATE_OPERATION' })
    expect(databaseOpened).toBe(0)
  })

  test('rejects operations with unregistered authorization permissions before opening the database', async () => {
    let databaseOpened = 0
    const operation = Operation.mutation({ name: 'catalog.lookup', input: z.object({}), access: { permission: 'catalog:read' }, run: () => null })
    await expect(createAppServices({
      models: [], modules: [{ name: 'catalog', operations: [operation] }],
      database: { id: 'must-not-open', async initialize() { databaseOpened++; throw new Error('database must not initialize') } },
    })).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    expect(databaseOpened).toBe(0)
  })

  test('closes each configured storage instance once', async () => {
    let closed = 0
    const adapter = storage(() => { closed += 1 })
    const privateAdapter = { ...storage(() => { closed += 1 }), id: 'private-storage' }
    const runtime = await createAppServices({
      models: [], providers: { storage: { media: adapter, private: privateAdapter } },
    })
    await runtime.close()
    expect(closed).toBe(2)
  })
})
