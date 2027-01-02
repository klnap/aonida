import { describe, expect, test } from 'vite-plus/test'
import { Config, requireProductionLogin } from './config.js'
import { compileAppSchema } from './app-services.js'
import type { StorageAdapter } from '../providers/storage/types.js'

const storage = (): StorageAdapter => ({
  id: 'checked-storage',
  durable: true,
  capabilities: { rangeReads: true, directUpload: false, imageTransformations: false, videoTransformations: false, signedDelivery: false, publiclyReadable: false },
  async put() { throw new Error('not used') },
  async get() { return null },
  async stat() { return null },
  async delete() {},
})

describe('application schema configuration validation', () => {
  test('validates Presentation only when configured and accepts an HTTP origin with a strong secret', () => {
    expect(() => Config({ models: [] })).not.toThrow()
    expect(Config({ models: [], presentation: { url: 'https://web.example', secret: 'a'.repeat(24) } }).presentation?.url)
      .toBe('https://web.example')
    for (const presentation of [
      { url: '/relative', secret: 'a'.repeat(24) },
      { url: 'https://web.example/path', secret: 'a'.repeat(24) },
      { url: 'https://user@web.example', secret: 'a'.repeat(24) },
      { url: 'https://web.example', secret: 'short' },
      { url: 'https://web.example', secret: 'a'.repeat(24), previousSecret: 'short' },
      { url: 'https://web.example', secret: 'a'.repeat(24), share: { ttl: 'forever' } },
      { url: 'https://web.example', secret: 'a'.repeat(24), breakpoints: [390, 0] },
      { url: 'https://web.example', secret: 'a'.repeat(24), surprise: true },
    ]) expect(() => Config({ models: [], presentation } as never)).toThrow()
  })

  test('production login rejects a single factor and requires independent recovery approval', () => {
    const database = { url: 'postgres://cms@127.0.0.1/cms' }
    for (const authentication of [{}, { requireEmailCode: false }, { emailOtp: true }]) {
      expect(() => requireProductionLogin(Config({ database, authentication }))).toThrow('authentication.requireEmailCode')
    }
    const providers = { email: { name: 'capture', delivers: true, defaultFrom: 'test@example.test', async send() { return { accepted: true } } } }
    const authentication = { requireEmailCode: true, async authorizePasswordRecovery() { return false } }
    expect(() => Config({ database, authentication })).toThrow('Combined login')
    expect(() => Config({ database, providers, authentication: { requireEmailCode: true } })).toThrow('Combined login')
    expect(() => requireProductionLogin(Config({ database, providers, authentication }))).not.toThrow()
  })

  test('accepts explicit anonymous access policy and rejects invalid technical options', () => {
    const database = { url: 'postgres://cms@127.0.0.1/cms' }
    for (const anonymous of [false, true]) {
      expect(Config({ database, contentAPI: { anonymous } }).contentAPI.anonymous).toBe(anonymous)
    }
    for (const options of [
      { contentAPI: { anonymous: 'false' } },
      { contentAPI: { anonymuos: false } },
      { dashboard: { developerTools: { queryPlayground: 'false' } } },
      { administration: { readOnly: 1 } },
      { authentication: { emailOtp: 'false' } },
      { database: { ...database, migrations: ' ' } },
    ]) expect(() => Config({ database, ...options } as never)).toThrow(/INVALID_CONFIG/)
  })

  test('validates the application pool limit before connecting', () => {
    const url = 'postgres://cms@127.0.0.1/cms'
    expect(Config({ database: { url, maxConnections: 3 } }).database.maxConnections).toBe(3)
    for (const maxConnections of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
      expect(() => Config({ database: { url, maxConnections } })).toThrow('database.maxConnections')
    expect(Config({ database: { url, receiptScope: 'catalog-production' } }).database.receiptScope).toBe('catalog-production')
    for (const receiptScope of ['', 'two apps', 'x'.repeat(129), 1, true, null])
      expect(() => Config({ database: { url, receiptScope } } as never)).toThrow('database.receiptScope')
  })

  test('validates the database URL and complete model schema while loading the application config', () => {
    expect(() => Config({ database: { url: 'postgres://cms@127.0.0.1/cms' }, models: [] })).not.toThrow()
    expect(() => Config({ database: { url: 'mysql://127.0.0.1/cms' }, models: [] }))
      .toThrow('database.url must use postgres:// or postgresql://')
    expect(() => Config({ database: { url: 'postgres://cms@127.0.0.1/cms' }, models: [
      { id: 'articles', fields: [{ name: 'body', type: 'not-registered' }] },
    ] as never })) .toThrow('Unknown field type')
  })

  test('accepts named storage providers and rejects incomplete runtime adapters', () => {
    expect(() => compileAppSchema({ models: [], providers: { storage: { media: storage(), archive: { ...storage(), id: 'archive' } } } })).not.toThrow()
    const invalid = { ...storage(), put: undefined }
    expect(() => compileAppSchema({ models: [], providers: { storage: { media: invalid as unknown as StorageAdapter } } }))
      .toThrow('must implement put()')
  })

  test('validates named private storage before it can be used by a transfer module', () => {
    const invalid = { ...storage(), stat: undefined }
    expect(() => compileAppSchema({ models: [], providers: { storage: { private: invalid as unknown as StorageAdapter } } }))
      .toThrow('must implement stat()')
    expect(() => compileAppSchema({ models: [], providers: { storage: { media: storage(), 'Bad Purpose': storage() } } }))
      .toThrow('lowercase identifier')
    expect(() => compileAppSchema({ models: [], providers: { storage: { media: storage(), archive: storage() } } }))
      .toThrow('refers to different adapter instances')
  })

  test('rejects legacy storage selectors and malformed media processing providers', () => {
    expect(() => compileAppSchema({ models: [], defaultStorage: storage() } as never))
      .toThrow('Configure provider selections under AppConfig.providers.')
    expect(() => compileAppSchema({ models: [], media: { serverProcessor: { process() {} } } } as never))
      .toThrow('must implement process and captureVideoPoster')
  })

  test('binds an external upload transport to the selected media storage purpose', () => {
    const direct = { ...storage(), id: 'media-direct', capabilities: { ...storage().capabilities, directUpload: true, directUploadProtocols: ['fixture-v1'] } }
    const archive = { ...storage(), id: 'archive' }
    const upload = { id: 'fixture', endpoint: 'https://upload.example.test', storage: 'archive', protocol: 'fixture-v1', secret: crypto.randomUUID() }
    expect(() => compileAppSchema({ models: [], providers: { storage: { media: direct, archive }, upload } }))
      .toThrow('AppConfig.providers.upload')
    expect(() => compileAppSchema({ models: [], providers: { storage: { media: direct, archive }, upload: { ...upload, storage: 'media-direct' } } })).not.toThrow()
  })

  test('accepts provider managed multipart only when the selected adapter supports its protocol', () => {
    const protocol = 's3-multipart-v1'
    const multipart = { create: async () => 'id', uploadPart: async () => ({ partNumber: 1, size: 1, etag: 'etag' }),
      listParts: async () => [], complete: async () => {}, abort: async () => {} }
    const advertised = { ...storage(), id: 'media-multipart', capabilities: { ...storage().capabilities,
      directUpload: true, directUploadProtocols: [protocol] } }
    const direct = { ...advertised, multipart }
    const upload = { id: 'fixture-multipart', storage: direct.id, protocol }
    expect(() => compileAppSchema({ models: [], providers: { storage: { media: direct }, upload } })).not.toThrow()
    expect(() => compileAppSchema({ models: [], providers: { storage: { media: advertised }, upload } }))
      .toThrow('AppConfig.providers.upload')
    expect(() => compileAppSchema({ models: [], providers: { storage: { media: direct }, upload: { ...upload, endpoint: 'https://upload.example.test' } } }))
      .toThrow('AppConfig.providers.upload')
  })
})

test('rejects malformed screening, legacy deadlines and proxy names before starting services', () => {
  const database = { url: 'postgres://cms@127.0.0.1/cms' }
  const sentinel = 'sensitive-fixture-value'
  for (const [key, values] of Object.entries({
    passwordBlocklistSha256: [null, {}, [], [sentinel], ['0'.repeat(64)]],
    blockedPasswordSha256: [null, '', {}, [sentinel], ['A'.repeat(64)], ['0'.repeat(63)], [null]],
    legacyPasswordUntil: ['2024-02-31T12:00:00Z', '2020-01-01', null, 0],
    trustedProxyHeader: ['', 'client ip', 'client:ip', 'client\naddress', null],
  })) {
    for (const value of values) {
      const load = () => Config({ database, authentication: { [key]: value } } as never)
      expect(load).toThrow(key)
      expect(load).not.toThrow(sentinel)
    }
  }
  expect(() => Config({ database, authentication: {
    blockedPasswordSha256: ['0'.repeat(64)], legacyPasswordUntil: '2024-02-29T12:00:00.001Z', trustedProxyHeader: 'X-Client-IP',
  } })).not.toThrow()
})

test.each(['auth', 'rbac', 'inboxNotifications'])('host module %s cannot be replaced or disabled', name => {
  for (const enabled of [true, false])
    expect(() => compileAppSchema({ models: [], modules: [{ name, enabled }] })).toThrow()
})

test('normalizes independent Dashboard and API paths without changing the source configuration', () => {
  const dashboard = Object.freeze({ path: '/workspace/studio', i18n: { defaultLanguage: 'en' } })
  const custom = Config({ dashboard, api: { path: '/backend' } })
  const minimal = Config({ models: [] })
  expect([minimal.dashboard.path, minimal.api.path]).toEqual(['/dashboard', '/api'])
  expect([custom.dashboard.path, custom.api.path]).toEqual(['/workspace/studio', '/backend'])
  expect(custom.dashboard).toEqual(dashboard)
  expect(Config({ api: { path: '/backend/' } }).api.path).toBe('/backend')
  expect(() => Config({ dashboard: { path: '/api/editor' }, api: { path: '/backend' } })).toThrow('dashboard.path')
  expect(() => Config({ database: { url: '' } })).toThrow('DATABASE_URL')
  expect(Config(custom).dashboard).toEqual(dashboard)
  expect(Config({ api: { path: '/studio-api' }, dashboard: { path: '/studio' } }).api.path).toBe('/studio-api')
})

test('rejects ambiguous mounts, protocol-relative paths, traversal and route conflicts before startup', () => {
  for (const path of ['', '/', 'relative', '//host', '/a//b', '/a//', '/a/../b', '/%2fother', '/a?query', '/b#hash', '/health/live', '/a:*']) {
    for (const owner of ['api', 'dashboard']) {
      expect(() => Config(owner === 'api' ? { api: { path } } : { dashboard: { path } })).toThrow(owner + '.path')
    }
  }
  for (const path of ['https://user:private@example.test/', '/api?key=private', '/cms#private']) {
    const load = () => Config({ api: { path } })
    expect(load).toThrow('api.path')
    expect(load).not.toThrow('private')
  }
  for (const path of ['/studio', '/STUDIO', '/studio/api']) {
    expect(() => Config({ dashboard: { path: '/studio' }, api: { path } })).toThrow('must not overlap')
  }
})

test('legacy Remote MCP settings fail before any host starts', () => {
  const legacy = { database: { url: 'postgres://cms@127.0.0.1/cms' }, remoteMcp: { resource: 'https://example.test/mcp' } }
  expect(() => Config(legacy as unknown as Pick<typeof legacy, 'database'>)).toThrow(/remoteMcp.*stdio/)
})
