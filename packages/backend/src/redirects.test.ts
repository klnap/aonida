import { describe, expect, it } from 'bun:test'
import { configuredRedirectTransition, createRedirectAPI, MAX_REDIRECT_CHAIN_HOPS, normalizeRedirectSourcePath, normalizeRelativeRedirectPath, persistAutomaticRedirect, persistAutomaticRedirectBatch, redirectRequestKey, redirectsModule, resolveConfiguredPath, validateRedirectConfiguration } from './redirects.js'
import type { RedirectDatabaseOperations, RedirectRecord, RedirectRecordInput, RedirectScopeRecord } from './database/types.js'
import type { RedirectsConfiguration } from './types.js'
import { PermissionRegistry } from './permissions.js'

function fixture(configuration: RedirectsConfiguration = {}) {
  const rows = new Map<string, RedirectRecord>()
  const scopes = new Map<string, RedirectScopeRecord>()
  const makeScope = (key: string, name = key): RedirectScopeRecord => ({ id: key === 'default' ? 'scope-default' : crypto.randomUUID(), key, name, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
  scopes.set('default', makeScope('default', 'Default'))
  const store: RedirectDatabaseOperations = {
    lockGraph: async () => {}, isReadCommitted: async () => true,
    findScopeByKey: async key => scopes.get(key) ?? null,
    findScopeById: async id => [...scopes.values()].find(scope => scope.id === id) ?? null,
    listScopes: async () => [...scopes.values()],
    createScope: async input => { const scope = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; scopes.set(scope.key, scope); return scope },
    updateScope: async (id, input) => { const old = [...scopes.values()].find(scope => scope.id === id); if (!old) return null; const scope = { ...old, ...input, updatedAt: new Date().toISOString() }; scopes.set(scope.key, scope); return scope },
    deleteScope: async id => { const scope = [...scopes.values()].find(item => item.id === id); return scope ? scopes.delete(scope.key) : false },
    countScopeRules: async id => [...rows.values()].filter(row => row.scopeId === id).length,
    findBySource: async (scopeId, source) => [...rows.values()].find(row => row.scopeId === scopeId && row.sourcePath === source) ?? null,
    findGraphTarget: async (scopeId, source) => { const row = [...rows.values()].find(item => item.scopeId === scopeId && item.sourcePath === source); return row ? { id: row.id, destinationPath: row.destinationPath, enabled: row.enabled } : null },
    findById: async id => rows.get(id) ?? null,
    resolve: async (scopeKey, source) => { const scope = scopes.get(scopeKey); const row = scope ? [...rows.values()].find(item => item.scopeId === scope.id && item.sourcePath === source && item.enabled) : null; return { scopeFound: Boolean(scope), redirect: row ? { destinationPath: row.destinationPath, statusCode: row.statusCode } : null } },
    list: async () => ({ items: [...rows.values()], total: rows.size }),
    create: async input => { const scope = [...scopes.values()].find(item => item.id === input.scopeId)!; const row = { ...input, scopeKey: scope.key, scopeName: scope.name, id: crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; rows.set(row.id, row); return row },
    update: async (id, input) => { const old = rows.get(id); if (!old) return null; const row = { ...old, ...input, updatedAt: new Date().toISOString() }; rows.set(id, row); return row },
    delete: async id => rows.delete(id),
  }
  const api = createRedirectAPI({ redirects: store, transaction: async callback => callback({ redirects: store }) }, true, configuration)!
  return { api, rows, scopes, store }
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

  it('matches the reference bounded traversal at the 1,000 hop boundary', async () => {
    const { api, rows, scopes } = fixture()
    const scope = scopes.get('default')!
    const timestamp = new Date().toISOString()
    for (let index = 0; index < MAX_REDIRECT_CHAIN_HOPS - 1; index++) {
      const sourcePath = `/node-${index}`
      rows.set(`chain-${index}`, { id: `chain-${index}`, scopeId: scope.id, scopeKey: scope.key, scopeName: scope.name, sourcePath,
        destinationPath: index === MAX_REDIRECT_CHAIN_HOPS - 2 ? '/terminal' : `/node-${index + 1}`, statusCode: 301, enabled: true, origin: 'manual', createdAt: timestamp, updatedAt: timestamp })
    }
    await expect(api.create({ sourcePath: '/entry', destinationPath: '/node-0', statusCode: 301, enabled: true })).resolves.toBeDefined()
    rows.delete([...rows.keys()].find(id => rows.get(id)?.sourcePath === '/entry')!)
    const last = rows.get(`chain-${MAX_REDIRECT_CHAIN_HOPS - 2}`)!
    rows.set(last.id, { ...last, destinationPath: `/node-${MAX_REDIRECT_CHAIN_HOPS - 1}` })
    rows.set(`chain-${MAX_REDIRECT_CHAIN_HOPS - 1}`, { ...last, id: `chain-${MAX_REDIRECT_CHAIN_HOPS - 1}`, sourcePath: `/node-${MAX_REDIRECT_CHAIN_HOPS - 1}`, destinationPath: '/terminal' })
    await expect(api.create({ sourcePath: '/entry', destinationPath: '/node-0', statusCode: 301, enabled: true })).rejects.toThrow(/cannot be verified beyond 1000 hops/i)
  })

  it('takes one graph lock for an automatic publication batch spanning scopes', async () => {
    const { store, scopes, rows } = fixture()
    const website = scopes.get('default')!
    const guide = await store.createScope({ key: 'guide', name: 'Guide' })
    let locks = 0
    const coordinated = { ...store, lockGraph: async () => { locks++ } }
    const result = await persistAutomaticRedirectBatch(coordinated, [
      { scopeId: website.id, sourcePath: '/old', destinationPath: '/new' },
      { scopeId: guide.id, sourcePath: '/old', destinationPath: '/start' },
    ])
    expect(result).toEqual(['created', 'created'])
    expect(locks).toBe(1)
    expect(rows.size).toBe(2)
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
    await expect(api.create({ sourcePath: '/b', destinationPath: '/a', statusCode: 301, enabled: true })).rejects.toMatchObject({ presentation: { key: 'modules.redirects.redirectCycle' } })
    await api.create({ sourcePath: '/x', destinationPath: '/y', statusCode: 301, enabled: false })
    await api.create({ sourcePath: '/y', destinationPath: '/x', statusCode: 301, enabled: true })
    const { api: bounded, rows } = fixture()
    const now = new Date().toISOString()
    for (let index = 0; index <= MAX_REDIRECT_CHAIN_HOPS; index++) {
      const row: RedirectRecord = { id: String(index), scopeId: 'scope-default', scopeKey: 'default', scopeName: 'Default', sourcePath: `/n${index}`, destinationPath: `/n${index + 1}`, statusCode: 301, enabled: true, origin: 'manual', createdAt: now, updatedAt: now }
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
    await expect(api.create({ sourcePath: '/old', destinationPath: '/other', statusCode: 301, enabled: true })).rejects.toMatchObject({ presentation: { key: 'modules.redirects.duplicateSource' } })
    expect(await api.resolve('/old')).toBeNull()
    const saved = await api.update(record.id, { sourcePath: '/old', destinationPath: '/new', statusCode: 302, enabled: true, expectedUpdatedAt: record.updatedAt })
    expect(saved.origin).toBe('manual')
    expect(await api.resolve('/old')).toEqual({ destinationPath: '/new', statusCode: 302 })
  })

  it('isolates uniqueness, graphs, ownership and lookup between scopes', async () => {
    const { api } = fixture()
    const guide = await api.scopes.create({ key: 'guide', name: 'Guide' })
    await api.create({ scopeKey: 'default', sourcePath: '/about', destinationPath: '/about-us', statusCode: 301, enabled: true })
    await api.create({ scopeKey: 'guide', sourcePath: '/about', destinationPath: '/introduction', statusCode: 301, enabled: true })
    await expect(api.create({ scopeKey: 'guide', sourcePath: '/about/', destinationPath: '/other', statusCode: 302, enabled: false })).rejects.toThrow(/already exists/i)
    await api.create({ scopeKey: 'default', sourcePath: '/introduction', destinationPath: '/about', statusCode: 301, enabled: true })
    expect(await api.resolve({ scope: 'default', path: '/about' })).toEqual({ destinationPath: '/about-us', statusCode: 301 })
    expect(await api.resolve({ scope: 'guide', path: '/about' })).toEqual({ destinationPath: '/introduction', statusCode: 301 })
    expect(await api.resolve('/about')).toEqual({ destinationPath: '/about-us', statusCode: 301 })
    await expect(api.resolve({ scope: 'missing', path: '/about' })).rejects.toThrow(/scope "missing" was not found/i)
    await expect(api.scopes.delete(guide.id)).rejects.toThrow(/still contains rules/i)
  })

  it('protects configured scopes and preserves stable keys when renaming scope labels', async () => {
    const config: RedirectsConfiguration = { paths: { article: { scopes: { website: { path: '/articles/[slug]' } } } } }
    const { api } = fixture(config)
    const scope = await api.scopes.create({ key: 'website', name: 'Website' })
    await expect(api.scopes.delete(scope.id)).rejects.toThrow(/configured for automatic content paths/i)
    const renamed = await api.scopes.update(scope.id, { name: 'Public site', description: 'Main website', expectedUpdatedAt: scope.updatedAt })
    expect(renamed.key).toBe('website')
    expect(renamed.name).toBe('Public site')
    await expect(api.scopes.delete((await api.scopes.list()).find(item => item.key === 'default')!.id)).rejects.toThrow(/default redirect scope cannot be deleted/i)
    const unused = await api.scopes.create({ key: 'unused', name: 'Unused' })
    expect(await api.scopes.delete(unused.id)).toBe(true)
    await expect(api.scopes.create({ key: 'website', name: 'Duplicate' })).rejects.toThrow(/already in use/i)
  })

  it('preserves manual ownership and updates only automatic rules', async () => {
    const { api, rows, store } = fixture()
    const manual = await api.create({ sourcePath: '/manual-source', destinationPath: '/editorial-target', statusCode: 302, enabled: true })
    const guide = await api.scopes.create({ key: 'guide', name: 'Guide' })
    expect(await persistAutomaticRedirect(store, guide.id, '/manual-source', '/guide-target')).toBe('created')
    expect([...rows.values()].find(row => row.scopeId === guide.id)?.origin).toBe('automatic')
    const manualStore = {
      lockGraph: async () => {}, findBySource: async (scopeId: string, source: string) => [...rows.values()].find(row => row.scopeId === scopeId && row.sourcePath === source) ?? null,
      findGraphTarget: async (scopeId: string, source: string) => { const row = [...rows.values()].find(item => item.scopeId === scopeId && item.sourcePath === source); return row ? { id: row.id, destinationPath: row.destinationPath, enabled: row.enabled } : null },
      create: async (input: RedirectRecordInput) => { const record: RedirectRecord = { ...input, scopeKey: 'default', scopeName: 'Default', id: crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; rows.set(record.id, record); return record },
      update: async (id: string, input: RedirectRecordInput) => { const old = rows.get(id)!; const record = { ...old, ...input, updatedAt: new Date().toISOString() }; rows.set(id, record); return record },
    }
    expect(await persistAutomaticRedirect(manualStore as RedirectDatabaseOperations, 'scope-default', '/manual-source', '/automatic-target')).toBe('skipped')
    expect(rows.get(manual.id)?.destinationPath).toBe('/editorial-target')
    expect(await persistAutomaticRedirect(manualStore as RedirectDatabaseOperations, 'scope-default', '/old-auto', '/first')).toBe('created')
    expect(await persistAutomaticRedirect(manualStore as RedirectDatabaseOperations, 'scope-default', '/old-auto', '/second')).toBe('updated')
    const automatic = [...rows.values()].find(row => row.sourcePath === '/old-auto')!
    await api.update(automatic.id, { sourcePath: automatic.sourcePath, destinationPath: '/editorial-choice', statusCode: 302, enabled: false, expectedUpdatedAt: automatic.updatedAt })
    expect(rows.get(automatic.id)?.origin).toBe('manual')
    expect(await persistAutomaticRedirect(manualStore as RedirectDatabaseOperations, 'scope-default', '/old-auto', '/third')).toBe('skipped')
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

  it('validates multiple explicit scope associations with scope-specific locale templates', () => {
    const config: RedirectsConfiguration = { paths: { article: { scopes: {
      website: { path: '/articles/[slug]', localePrefixes: { en: '', fr: '/fr' } },
      guide: { paths: { en: '/guide/[slug]', fr: '/guide/[slug]' } },
    } } } }
    validateRedirectConfiguration(config, new Map([['article', { publishing: true, localization: 'document', fields: [{ path: 'slug' }] }]]))
    expect(resolveConfiguredPath(config.paths!.article && 'scopes' in config.paths!.article ? config.paths!.article.scopes.website : undefined,
      { slug: { en: 'start', fr: 'demarrer' } }, 'fr', { fr: '/fr' })).toBe('/fr/articles/demarrer')
    expect(() => validateRedirectConfiguration(
      { paths: { article: { scopes: { 'Bad Scope': { path: '/[slug]' } } } } },
      new Map([['article', { publishing: true, fields: [{ path: 'slug' }] }]]),
    )).toThrow(/scope key/i)
  })

  it('computes publication transitions per locale without inventing missing paths', () => {
    const options = { path: '/articles/[slug]', localePrefixes: { en: '', fr: '/fr' } }
    expect(configuredRedirectTransition(options,
      { slug: { en: 'old', fr: 'ancien' } }, { slug: { en: 'new', fr: 'nouveau' } }, 'fr', options.localePrefixes))
      .toEqual({ sourcePath: '/fr/articles/ancien', destinationPath: '/fr/articles/nouveau' })
    expect(configuredRedirectTransition(options,
      { slug: { en: 'old' } }, { slug: { en: 'new' } }, 'fr', options.localePrefixes)).toBeNull()
    expect(configuredRedirectTransition(options,
      { slug: { en: 'same' } }, { slug: { en: 'same' } }, 'en', options.localePrefixes)).toBeNull()
  })

  it('resolves shared-field path changes against each affected locale publication', () => {
    const options = { path: '/[section]/[slug]', localePrefixes: { en: '', fr: '/fr' } }
    const before = { section: 'old-section', slug: { en: 'old-en', fr: 'old-fr' } }
    const after = { section: 'new-section', slug: { en: 'old-en', fr: 'old-fr' } }
    expect(configuredRedirectTransition(options, before, after, 'en', options.localePrefixes))
      .toEqual({ sourcePath: '/old-section/old-en', destinationPath: '/new-section/old-en' })
    expect(configuredRedirectTransition(options, before, after, 'fr', options.localePrefixes))
      .toEqual({ sourcePath: '/fr/old-section/old-fr', destinationPath: '/fr/new-section/old-fr' })
  })
})

describe('optional permission registration', () => {
  it('registers Redirects permissions only with the module', () => {
    expect(new PermissionRegistry().has('redirects:read')).toBe(false)
    const active = new PermissionRegistry([redirectsModule()])
    expect(active.has('redirects:read')).toBe(true)
    expect(active.has('redirects:resolve')).toBe(true)
    expect(active.has('redirects:scopes-delete')).toBe(true)
  })
})
