import { describe, expect, it } from 'bun:test'
import { createRedirectAPI, MAX_REDIRECT_CHAIN_HOPS, normalizeRedirectSourcePath, normalizeRelativeRedirectPath, persistAutomaticRedirect, redirectRequestKey, redirectsModule, resolveConfiguredPath, validateRedirectConfiguration } from './redirects.js'
import type { RedirectDatabaseOperations, RedirectRecord, RedirectRecordInput } from './database/types.js'
import { PermissionRegistry } from './permissions.js'

function fixture() {
  const rows = new Map<string, RedirectRecord>()
  const store: RedirectDatabaseOperations = {
    lockGraph: async () => {}, isReadCommitted: async () => true,
    findBySource: async source => [...rows.values()].find(row => row.sourcePath === source) ?? null,
    findById: async id => rows.get(id) ?? null,
    resolve: async source => { const row = [...rows.values()].find(item => item.sourcePath === source && item.enabled); return row ? { destinationPath: row.destinationPath, statusCode: row.statusCode } : null },
    list: async () => ({ items: [...rows.values()], total: rows.size }),
    create: async input => { const row = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; rows.set(row.id, row); return row },
    update: async (id, input) => { const old = rows.get(id); if (!old) return null; const row = { ...old, ...input, updatedAt: new Date().toISOString() }; rows.set(id, row); return row },
    delete: async id => rows.delete(id),
  }
  const api = createRedirectAPI({ redirects: store, transaction: async callback => callback({ redirects: store }) }, true)!
  return { api, rows }
}

describe('redirect URL contract (ported from payload-redirect)', () => {
  it('normalizes slash and dot segments while preserving query bytes and fragments', () => {
    for (const [input, expected] of [['blog//old/', '/blog/old'], ['/a/../b', '/b'], ['/%2e%2e/b', '/b'], ['/a/.%2e/b', '/b']] as const) {
      expect(normalizeRelativeRedirectPath(input)).toBe(expected)
    }
    expect(normalizeRedirectSourcePath('/q?b=2&a=1&a=&v=%2f')).toBe('/q?b=2&a=1&a=&v=%2f')
    expect(normalizeRelativeRedirectPath('/new#part')).toBe('/new#part')
    expect(redirectRequestKey('/q?b=2&a=1&a=&v=%2f')).toBe('/q?b=2&a=1&a=&v=%2f')
  })

  it('rejects unsafe and self-referencing paths', async () => {
    for (const input of ['https://example.com/a', '//example.com/a', '/\\host', '/a\n', '   ']) {
      expect(() => normalizeRelativeRedirectPath(input)).toThrow()
    }
    expect(() => normalizeRedirectSourcePath('/old#fragment')).toThrow(/fragment/)
    const { api } = fixture()
    await expect(api.create({ sourcePath: '/same/', destinationPath: '/same', statusCode: 301, enabled: true })).rejects.toThrow(/itself|cycle/i)
  })
})

describe('redirect graph integrity', () => {
  it('rejects direct, indirect and existing cyclic chains; disabled edges do not participate', async () => {
    const { api } = fixture()
    await api.create({ sourcePath: '/a', destinationPath: '/b', statusCode: 301, enabled: true })
    await expect(api.create({ sourcePath: '/b', destinationPath: '/a', statusCode: 301, enabled: true })).rejects.toThrow(/cycle/i)
    await api.create({ sourcePath: '/x', destinationPath: '/y', statusCode: 301, enabled: false })
    await api.create({ sourcePath: '/y', destinationPath: '/x', statusCode: 301, enabled: true })
    const { api: bounded, rows } = fixture()
    const now = new Date().toISOString()
    for (let index = 0; index <= MAX_REDIRECT_CHAIN_HOPS; index++) {
      const row: RedirectRecord = { id: String(index), sourcePath: `/n${index}`, destinationPath: `/n${index + 1}`, statusCode: 301, enabled: true, origin: 'manual', createdAt: now, updatedAt: now }
      rows.set(row.id, row)
    }
    await expect(bounded.create({ sourcePath: '/entry', destinationPath: '/n0', statusCode: 301, enabled: true })).rejects.toThrow(/cannot be verified/i)
  })

  it('compares paths using the browser request key without decoding stored sources', async () => {
    const { api } = fixture()
    await api.create({ sourcePath: '/caf%C3%A9', destinationPath: '/start', statusCode: 301, enabled: true })
    await expect(api.create({ sourcePath: '/start', destinationPath: '/café', statusCode: 301, enabled: true })).rejects.toThrow(/cycle/i)
    expect(await api.resolve('/café')).toEqual({ destinationPath: '/start', statusCode: 301 })
    await api.create({ sourcePath: '/literal-café', destinationPath: '/target', statusCode: 301, enabled: true })
    expect(await api.resolve('/literal-café')).toBeNull()
    expect(await api.resolve('/caf%C3%A9')).toEqual({ destinationPath: '/start', statusCode: 301 })
  })

  it('enforces source uniqueness including disabled entries and serves only enabled rules', async () => {
    const { api } = fixture()
    const record = await api.create({ sourcePath: '/old/', destinationPath: '/new', statusCode: 302, enabled: false })
    await expect(api.create({ sourcePath: '/old', destinationPath: '/other', statusCode: 301, enabled: true })).rejects.toThrow(/already exists/i)
    expect(await api.resolve('/old')).toBeNull()
    const saved = await api.update(record.id, { sourcePath: '/old', destinationPath: '/new', statusCode: 302, enabled: true, expectedUpdatedAt: record.updatedAt })
    expect(saved.origin).toBe('manual')
    expect(await api.resolve('/old')).toEqual({ destinationPath: '/new', statusCode: 302 })
  })

  it('preserves manual ownership and updates only automatic rules', async () => {
    const { api, rows } = fixture()
    const manual = await api.create({ sourcePath: '/manual-source', destinationPath: '/editorial-target', statusCode: 302, enabled: true })
    const manualStore = {
      lockGraph: async () => {}, findBySource: async (source: string) => [...rows.values()].find(row => row.sourcePath === source) ?? null,
      create: async (input: RedirectRecordInput) => { const record: RedirectRecord = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; rows.set(record.id, record); return record },
      update: async (id: string, input: RedirectRecordInput) => { const old = rows.get(id)!; const record = { ...old, ...input, updatedAt: new Date().toISOString() }; rows.set(id, record); return record },
    }
    expect(await persistAutomaticRedirect(manualStore as RedirectDatabaseOperations, '/manual-source', '/automatic-target')).toBe('skipped')
    expect(rows.get(manual.id)?.destinationPath).toBe('/editorial-target')
    expect(await persistAutomaticRedirect(manualStore as RedirectDatabaseOperations, '/old-auto', '/first')).toBe('created')
    expect(await persistAutomaticRedirect(manualStore as RedirectDatabaseOperations, '/old-auto', '/second')).toBe('updated')
    const automatic = [...rows.values()].find(row => row.sourcePath === '/old-auto')!
    await api.update(automatic.id, { sourcePath: automatic.sourcePath, destinationPath: '/editorial-choice', statusCode: 302, enabled: false, expectedUpdatedAt: automatic.updatedAt })
    expect(rows.get(automatic.id)?.origin).toBe('manual')
    expect(await persistAutomaticRedirect(manualStore as RedirectDatabaseOperations, '/old-auto', '/third')).toBe('skipped')
  })
})

describe('configured published paths', () => {
  it('resolves nested localized templates and explicit locale prefixes without fallback', () => {
    const config = { paths: { article: { paths: { en: '/articles/[category.slug]/[slug]', fr: '/articles/[category.slug]/[slug]' } } } }
    validateRedirectConfiguration(config, new Map([['article', { publishing: true, localization: 'document', fields: [{ path: 'category' }, { path: 'slug' }, { path: 'category.slug' }] }]]))
    expect(resolveConfiguredPath(config.paths.article, { category: { slug: 'news' }, slug: { en: 'hello', fr: 'bonjour' } }, 'fr', { fr: '/fr' })).toBe('/fr/articles/news/bonjour')
    expect(resolveConfiguredPath(config.paths.article, { category: { slug: 'news' }, slug: { en: 'hello' } }, 'fr')).toBeUndefined()
    expect(() => validateRedirectConfiguration(
      { paths: { article: { path: '/articles/[missing]' } } },
      new Map([['article', { publishing: true, fields: [{ path: 'slug' }] }]]),
    )).toThrow(/field path/i)
    expect(() => validateRedirectConfiguration(
      { paths: { static: { paths: { en: '/[slug]' } } } },
      new Map([['static', { publishing: true, localization: 'none', fields: [{ path: 'slug' }] }]]),
    )).toThrow(/localized model/i)
  })
})

describe('optional permission registration', () => {
  it('registers Redirects permissions only with the module', () => {
    expect(new PermissionRegistry().has('redirects:read')).toBe(false)
    const active = new PermissionRegistry([redirectsModule()])
    expect(active.has('redirects:read')).toBe(true)
    expect(active.has('redirects:resolve')).toBe(true)
  })
})
