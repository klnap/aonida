import { beforeEach, expect, test, vi } from 'vite-plus/test'
import { attemptLimiter, createAuthentication } from './authentication.js'
import { authorizeAccess } from './authorization.js'
import type { DelegatedActor, HumanActor } from 'aonida/contracts/actor'

// Only the provider verdicts and persistence are synthetic. No listener or database is started.
const query = vi.fn()
const browserRequest = () => new Request(baseURL, { headers: { cookie: 'tbd.session_token=' + 'a'.repeat(43) } })
const active = { status: 'active', id: 'verified', userId: 'editor', name: 'Editor', email: 'editor@example.test' }
const verifyApiKey = vi.fn()
const createApiKey = vi.fn()
vi.mock('pg', () => ({ Pool: class {
  query = query
  on() {}
  async end() {}
} }))
vi.mock('./development-oauth.js', async importOriginal => {
  const { developmentOAuth } = await importOriginal<typeof import('./development-oauth.js')>()
  return { developmentOAuth: () => ({
    ...developmentOAuth(),
    betterAuth: () => ({ api: {} }),
    verifyOAuthQueryParams: async () => true,
  }) }
})
vi.mock('./machine-keys.js', () => ({ machineKeys: () => ({ verify: verifyApiKey, issue: createApiKey }) }))

const baseURL = 'https://editor.example.test'
const resource = baseURL + '/mcp'
const options = {
  baseURL, databaseUrl: 'unused', trustedOrigins: [baseURL], production: false,
  logger: () => {}, remote: { resource, permissions: ['schema:read'] },
} as const
const administrator: HumanActor = {
  type: 'user', id: 'user:editor', name: 'Editor', email: 'editor@example.test', superAdmin: true, permissions: [],
}

beforeEach(() => {
  query.mockReset()
  verifyApiKey.mockReset()
  createApiKey.mockReset()
})

test('Remote MCP requires a same-origin resource and explicit valid permission bounds', () => {
  expect(() => createAuthentication({ ...options, secret: crypto.randomUUID(), production: true })).toThrow('only in development')
  expect(() => createAuthentication({ ...options, remote: { resource: 'https://other.example.test/mcp' } })).toThrow('same origin')
  expect(() => createAuthentication({ ...options, remote: { resource, permissions: [] } })).toThrow('non-empty')
  expect(() => createAuthentication({ ...options, remote: { resource, accessTokenSeconds: 0 } })).toThrow('60 to 3600')
})

test('consent requires exactly one resource equal to the configured audience', async () => {
  const auth = createAuthentication(options)
  try {
    const remote = auth.remote!
    query.mockResolvedValue({ rows: [{ name: 'Reader', redirectUris: [] }] })
    const request = 'client_id=reader&scope=schema%3Aread'
    const target = '&resource=' + encodeURIComponent(resource)
    expect(await remote.describeAuthorization(request + target)).toMatchObject({
      resourceMatches: true, requested: ['schema:read'], available: ['schema:read'],
    })
    for (const suffix of ['', target + '-other', target + target]) {
      const oauthQuery = request + suffix
      expect(await remote.describeAuthorization(oauthQuery)).toMatchObject({ resourceMatches: false })
      await expect(remote.decideAuthorization(new Headers(), administrator, {
        oauthQuery, accept: true, permissions: ['schema:read'], models: '*', locales: '*', offlineAccess: false,
      })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    }
  } finally { await auth.close() }
})

test('malformed machine input stops before verification, session resolution or storage', async () => {
  const auth = createAuthentication(options)
  try {
    for (const value of ['', 'short', 'invalid whitespace', 'x'.repeat(257)]) {
      const request = new Request(baseURL, { headers: { 'x-api-key': value } })
      expect(await auth.actor(request)).toEqual({ status: 'unauthenticated' })
    }
    expect(verifyApiKey).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  } finally { await auth.close() }
})

test('a provider verdict requires current administrator authority before establishing a session actor', async () => {
  const auth = createAuthentication(options)
  try {
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ ...active, id: 'session', granted: false }] }).mockResolvedValueOnce({ rowCount: 1, rows: [{ ...active, id: 'session', granted: true }] })
    expect(await auth.actor(browserRequest())).toEqual({ status: 'forbidden' })
    const result = await auth.actor(browserRequest())
    if (result.status !== 'ok') throw new Error('Expected a verified session')
    expect(auth.sessionId(result.actor)).toBe('session')
    expect(authorizeAccess(result.actor, { permission: 'human' }, {})).toEqual({ allowed: true })
    expect(auth.isTrustedActor({ ...result.actor })).toBe(false)
  } finally { await auth.close() }
})

test('machine and delegated grants allow scoped reads but never inherit human authority', async () => {
  const auth = createAuthentication(options)
  try {
    verifyApiKey.mockResolvedValue({ valid: true, key: {
      id: 'reader', referenceId: 'editor', permissions: { documents: ['read'] }, metadata: { models: ['articles'], locales: ['en'] },
    } })
    query.mockResolvedValue({ rowCount: 1 })
    const result = await auth.actor(new Request(baseURL, { headers: { 'x-api-key': crypto.randomUUID() } }))
    if (result.status !== 'ok' || result.actor.type !== 'machine') throw new Error('Expected a verified machine')
    const delegated: DelegatedActor = {
      type: 'delegated', id: 'grant:reader:editor', name: 'Reader', clientId: 'reader', grantedBy: administrator.id,
      access: { permissions: ['documents:read'], models: ['articles'], locales: ['en'] },
    }
    const read = { permission: 'documents:read', model: true, locale: 'query' } as const
    for (const actor of [result.actor, delegated]) {
      expect(auth.sessionId(actor)).toBeUndefined()
      expect(authorizeAccess(actor, read, { model: 'articles', locale: 'en' })).toEqual({ allowed: true })
      expect(authorizeAccess(actor, read, { model: 'articles' }).allowed).toBe(false)
      expect(authorizeAccess(actor, read, { model: 'other', locale: 'en' }).allowed).toBe(false)
      expect(authorizeAccess(actor, undefined, {}).allowed).toBe(false)
      expect(authorizeAccess(actor, { permission: 'human' }, {}).allowed).toBe(false)
      expect(authorizeAccess(actor, { permission: 'documents:read', humanOnly: true }, {}).allowed).toBe(false)
      expect(authorizeAccess(actor, { permission: 'documents:write' }, {}).allowed).toBe(false)
    }
  } finally { await auth.close() }
})

test('the configured edge alone supplies the client address and empty values preserve the socket', async () => {
  const local = createAuthentication(options)
  const edge = createAuthentication({ ...options, trustedProxyHeader: 'X-Edge-Address' })
  try {
    const request = new Request(baseURL, { headers: { 'x-edge-address': '192.0.2.1, 192.0.2.2', 'x-forwarded-for': '192.0.2.3' } })
    expect(local.resolveClientAddress(request, '127.0.0.1')).toBe('127.0.0.1')
    expect(edge.resolveClientAddress(request, '127.0.0.1')).toBe('192.0.2.1')
    request.headers.set('x-edge-address', ' ')
    expect(edge.resolveClientAddress(request, '127.0.0.1')).toBe('127.0.0.1')
    expect(edge.resolveClientAddress(request, undefined)).toBeUndefined()
  } finally { await Promise.all([local.close(), edge.close()]) }
})

test('fixed admission windows are independent and rejected activity cannot prolong a window', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    const admit = attemptLimiter(2, 100)
    expect([admit('first'), admit('first'), admit('first')]).toEqual([true, true, false])
    now.mockReturnValue(1099)
    expect(admit('second')).toBe(true)
    expect(admit('first')).toBe(false)
    now.mockReturnValue(1100)
    expect(admit('first')).toBe(true)
    expect([admit('second'), admit('second')]).toEqual([true, false])
  } finally { now.mockRestore() }
})

test('identity coalesces per request while role refresh revokes stale authority', async () => {
  const resolveUserAccess = vi.fn()
  const logger = vi.fn()
  const auth = createAuthentication({ ...options, resolveUserAccess, logger })
  logger.mockClear()
  const request = browserRequest()
  const key = new Request(baseURL, { headers: { 'x-api-key': crypto.randomUUID() } })
  try {
    expect(await auth.sessionIdentity(key)).toEqual({ status: 'unauthenticated' })
    expect(await auth.roleActor(key)).toEqual({ status: 'forbidden' })
    expect(query).not.toHaveBeenCalled()
    query.mockResolvedValue({ rowCount: 1, rows: [active] })
    const identity = await Promise.all([auth.sessionIdentity(request), auth.sessionIdentity(request)])
    expect(query).toHaveBeenCalledTimes(1)
    expect(identity[0]).toEqual({ status: 'ok', sessionId: 'verified', user: { id: 'editor', name: 'Editor', email: administrator.email }, setCookies: [] })
    expect(identity[1]).toEqual(identity[0])
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ status: 'inactive' }] })
    expect(await auth.sessionIdentity(browserRequest())).toEqual({ status: 'forbidden' })
    const access = { status: 'active', superAdmin: false, permissions: ['documents:read'], roles: [{ id: 'reader' }] }
    resolveUserAccess.mockResolvedValue(access)
    const result = await auth.roleActor(request)
    if (result.status !== 'ok') throw Error('Expected current role')
    expect(result.actor).toMatchObject({ superAdmin: false, permissions: ['documents:read'], roles: ['reader'] })
    resolveUserAccess.mockResolvedValueOnce({ ...access, permissions: [], roles: [] })
    expect(await auth.currentActor({ ...result.actor, superAdmin: true })).toBeUndefined()
    const narrowed = await auth.currentActor(result.actor)
    expect(narrowed).toMatchObject({ permissions: [], roles: [] })
    expect(auth.sessionId(narrowed!)).toBe('verified')
    for (const changed of [null, { ...access, status: 'inactive' }, { ...access, superAdmin: true }]) {
      resolveUserAccess.mockResolvedValueOnce(changed)
      expect(await auth.currentActor(result.actor)).toBeUndefined()
    }
    query.mockResolvedValueOnce({ rowCount: 0 })
    expect(await auth.currentActor(result.actor)).toBeUndefined()
    resolveUserAccess.mockRejectedValueOnce(Error('private provider details'))
    expect(await auth.currentActor(result.actor)).toBeUndefined()
    resolveUserAccess.mockRejectedValueOnce(Error('private provider details'))
    expect(await auth.roleActor(request)).toEqual({ status: 'unavailable' })
    query.mockRejectedValueOnce(Object.assign(Error('private database details'), { code: '42P01' }))
    expect(await auth.sessionIdentity(browserRequest())).toEqual({ status: 'unavailable' })
    expect(logger.mock.calls.flat()).toEqual([
      { level: 'debug', component: 'authentication', event: 'identity.reused', count: 1 },
      { level: 'debug', component: 'authentication', event: 'identity.loaded', count: 1 },
      { level: 'debug', component: 'authentication', event: 'identity.denied', count: 1 },
      { level: 'error', component: 'authentication', event: 'role-refresh.failed', code: 'AUTH_UNAVAILABLE' },
      { level: 'error', component: 'authentication', event: 'role-actor.failed', code: 'AUTH_UNAVAILABLE' },
      { level: 'error', component: 'authentication', event: 'identity.failed', code: 'AUTH_SCHEMA_MISSING' },
    ])
  } finally { await auth.close() }
})

const credential = {
  name: 'Reader', expiresInDays: 1, permissions: ['documents:read'], models: '*', locales: '*', fieldGrants: [],
} as const
const publishable = {
  ...credential, kind: 'publishable', permissions: ['content:read'], fieldGrants: undefined,
  contentGrants: [{ model: 'post', locales: '*', operations: ['count'], fields: [] }],
} as const

test('invalid credential contracts stop before capacity lookup and provider issuance', async () => {
  const auth = createAuthentication(options)
  try {
    for (const change of [
      { name: '  ' }, { name: 'x'.repeat(33) },
      ...[0, -1, 1.5, 366, NaN].map(expiresInDays => ({ expiresInDays })),
      ...[[], ['documents:read', 'unknown:read'], ['documents:read', 'documents:read'], ['content:draft']].map(permissions => ({ permissions })),
      { models: [] }, { locales: [] }, { models: Array(101).fill('post') }, { locales: Array(101).fill('en') },
      { fieldGrants: undefined }, { contentGrants: [] },
    ]) {
      await expect(auth.createCredential('owner', { ...credential, ...change })).rejects.toMatchObject({
        name: 'RangeError', message: expect.stringMatching(/\S/),
      })
    }
    for (const change of [
      { fieldGrants: [] }, { contentGrants: [] }, { contentGrants: undefined },
      { permissions: ['redirects:resolve'] }, { permissions: ['content:read', 'documents:read'] },
    ]) {
      await expect(auth.createCredential('owner', { ...publishable, ...change })).rejects.toMatchObject({
        name: 'RangeError', message: expect.stringMatching(/\S/),
      })
    }
    expect(query).not.toHaveBeenCalled()
    expect(createApiKey).not.toHaveBeenCalled()
  } finally { await auth.close() }
})

test('issuance preserves scope and expiry boundaries and never logs the returned secret', async () => {
  const logger = vi.fn()
  const auth = createAuthentication({ ...options, logger })
  try {
    const models = Array.from({ length: 100 }, (_, i) => 'model' + i)
    const secret = crypto.randomUUID()
    query.mockResolvedValue({ rows: [{ count: 199 }] })
    createApiKey.mockResolvedValue({ id: 'key', key: secret })
    for (const days of [1, 365, null]) {
      const input = { ...credential, models, name: ' ' + 'x'.repeat(32), expiresInDays: days, permissions: ['content:read', 'content:draft'] }
      expect(await auth.createCredential('owner', input)).toEqual({ id: 'key', secret })
      expect(createApiKey).toHaveBeenLastCalledWith({
        userId: 'owner', name: 'x'.repeat(32), prefix: 'sk_', permissions: { content: ['read', 'draft'] },
        metadata: { kind: 'secret', models, locales: '*', fieldGrants: [] },
        ...(days === null ? {} : { expiresIn: days === 1 ? 86400 : 31536000 }),
      })
    }
    await auth.createCredential('owner', { ...publishable, permissions: ['content:read', 'redirects:resolve'] })
    expect(createApiKey).toHaveBeenLastCalledWith(expect.objectContaining({
      prefix: 'pk_', permissions: { content: ['read'], redirects: ['resolve'] },
      metadata: { kind: 'publishable', contentGrants: publishable.contentGrants, models: '*', locales: '*' },
    }))
    expect(JSON.stringify(logger.mock.calls)).not.toContain(secret)
    query.mockResolvedValue({ rows: [{ count: 200 }] })
    await expect(auth.createCredential('owner', credential)).rejects.toThrow('Too many active credentials')
    query.mockRejectedValue(new Error('offline'))
    await expect(auth.createCredential('owner', credential)).rejects.toThrow('offline')
    expect(createApiKey).toHaveBeenCalledTimes(4)
  } finally { await auth.close() }
})

const machineRequest = () => new Request(baseURL, { headers: { 'x-api-key': crypto.randomUUID() } })

test('key verification failures and issuer loss never fall back to a session', async () => {
  const auth = createAuthentication(options)
  try {
    for (const [result, status] of [
      [{ valid: false, error: { code: 'RATE_LIMITED' } }, 'rate-limited'],
      [{ valid: false }, 'unauthenticated'], [{ valid: true }, 'unauthenticated'],
      [{ valid: true, key: {} }, 'forbidden'],
    ] as const) {
      verifyApiKey.mockResolvedValue(result)
      expect(await auth.actor(machineRequest())).toEqual({ status })
    }
    expect(query).not.toHaveBeenCalled()
    verifyApiKey.mockResolvedValue({ valid: true, key: { referenceId: 'owner' } })
    query.mockResolvedValue({ rowCount: 0 })
    expect(await auth.actor(machineRequest())).toEqual({ status: 'forbidden' })
    query.mockRejectedValue(new Error('offline'))
    expect(await auth.actor(machineRequest())).toEqual({ status: 'unavailable' })
    verifyApiKey.mockRejectedValue(new Error('unavailable'))
    expect(await auth.actor(machineRequest())).toEqual({ status: 'unavailable' })
    expect(query).toHaveBeenCalledTimes(2)
    expect(query.mock.calls.every(([statement]) => statement.includes('cms_administrators') && !statement.includes('public.session'))).toBe(true)
  } finally { await auth.close() }
})

test('malformed explicit matrices cannot restore legacy draft access on verification or refresh', async () => {
  const auth = createAuthentication(options)
  try {
    const field = { path: 'title', read: true, write: false }
    const model = { model: 'post', fields: [field] }
    for (const fieldGrants of [
      null, 'invalid', {}, [null], [[]], [model, model], [{ ...model, model: '' }],
      ...[null, [], { ...field, path: '' }, { ...field, read: 1 }, { ...field, write: 'false' }]
        .map(invalid => [{ ...model, fields: [field, invalid] }]),
      [{ ...model, fields: [field, field] }],
    ]) {
      const key = { id: 'reader', referenceId: 'owner', permissions: JSON.stringify({ documents: ['read', 'read', 1, 'unknown'], extra: true }),
        metadata: JSON.stringify({ models: ['post'], locales: '*', fieldGrants }) }
      verifyApiKey.mockResolvedValue({ valid: true, key })
      query.mockResolvedValue({ rowCount: 1, rows: [key] })
      const result = await auth.actor(machineRequest())
      if (result.status !== 'ok') throw new Error('Expected verified identity')
      for (const actor of [result.actor, await auth.currentActor(result.actor)]) {
        if (actor?.type !== 'machine') throw new Error('Expected machine')
        expect(actor.access).toEqual({ permissions: ['documents:read'], models: ['post'], locales: '*', fields: [] })
        expect(authorizeAccess(actor, { permission: 'documents:read', draft: true }, {}).allowed).toBe(false)
      }
    }
  } finally { await auth.close() }
})

test('machine revalidation replaces grants from storage and stops trusting a revoked key', async () => {
  const auth = createAuthentication(options)
  try {
    const field = { path: 'title', read: true, write: false }
    const fields = [{ model: 'post', fields: [field] }]
    const key = { id: 'editor', referenceId: 'owner', permissions: { documents: ['read', 'write'] },
      metadata: { models: '*', locales: '*', fieldGrants: JSON.stringify(fields) } }
    verifyApiKey.mockResolvedValue({ valid: true, key })
    query.mockResolvedValueOnce({ rowCount: 1 })
    const result = await auth.actor(machineRequest())
    if (result.status !== 'ok' || result.actor.type !== 'machine') throw new Error('Expected machine')
    expect(result.actor.access).toEqual({ permissions: ['documents:read', 'documents:write'], models: '*', locales: '*', fields })
    expect(await auth.currentActor({ ...result.actor })).toBeUndefined()
    expect(query).toHaveBeenCalledTimes(1)
    query.mockResolvedValueOnce({ rows: [{ ...key, permissions: { documents: ['read'] },
      metadata: { models: ['post'], locales: ['pl'], fieldGrants: [] } }] })
    const refreshed = await auth.currentActor(result.actor)
    if (refreshed?.type !== 'machine') throw new Error('Expected refreshed machine')
    expect(refreshed.access).toEqual({ permissions: ['documents:read'], models: ['post'], locales: ['pl'], fields: [] })
    expect(authorizeAccess(refreshed, { permission: 'documents:write' }, {}).allowed).toBe(false)
    query.mockResolvedValue({ rows: [] })
    expect(await auth.currentActor(refreshed)).toBeUndefined()
  } finally { await auth.close() }
})

test('compatible accessors share one immutable proof and retry failures across credential changes', async () => {
  const request = browserRequest()
  const auth = createAuthentication(options)
  try {
    query.mockRejectedValueOnce(Error('transient')).mockResolvedValue({ rowCount: 1, rows: [{ ...active, id: 'session', granted: true }] })
    expect((await auth.sessionIdentity(request)).status).toBe('unavailable')
    const [identity, human, actor] = await Promise.all([auth.sessionIdentity(request), auth.humanActor(request), auth.actor(request)])
    expect([identity.status, human.status, actor.status]).toEqual(['ok', 'ok', 'ok'])
    expect(identity.status === 'ok' && Object.isFrozen(identity.user)).toBe(true)
    expect(query).toHaveBeenCalledTimes(2)
    request.headers.set('cookie', 'changed=yes')
    expect((await auth.actor(request)).status).toBe('unauthenticated')
    request.headers.set('x-api-key', 'invalid')
    expect((await auth.humanActor(request)).status).toBe('unauthenticated')
    expect(query).toHaveBeenCalledTimes(2)
  } finally { await auth.close() }
})
