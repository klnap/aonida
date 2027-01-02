import { expect, test, vi } from 'vite-plus/test'
import type { AppServices } from 'aonida/internal'
import { createAdminAPI } from './admin-api.js'
import { signCheck } from '../presentation/protocol.js'

const origin = 'http://localhost:4179'
const secret = 'presentation fixture secret 0123456789'

function fixture(presentation: boolean, grants: readonly string[] = ['presentation:use', 'presentation:share', 'documents:read', 'model.article:read', 'field.article.slug:read']) {
  const actor = { type: 'user', id: 'user:editor', name: 'Editor', email: 'e@example.test', superAdmin: false, permissions: grants, roles: ['editors'] }
  const logged: unknown[] = []
  const sessions = [{ id: 'session-1', expiresAt: new Date(Date.now() + 60_000).toISOString() }]
  const model = { id: 'article', presentation, singleton: false, publishing: true, localization: 'document', fields: [
    { name: 'slug', path: 'slug', type: 'text', dataType: 'string', required: true },
    { name: 'private', path: 'private', type: 'text', dataType: 'string', sensitive: true },
  ] }
  const runtime = {
    config: { presentation: presentation ? { url: 'https://web.example', secret } : undefined },
    logger: (event: unknown) => logged.push(event),
    schema: { models: [model] }, modules: { ordered: [] },
    execution: { current: () => ({ actor, context: { actor } }) },
    api: { findById: vi.fn(async () => ({ id: 'doc_1', slug: 'correct-slug', private: 'never expose' })),
      findOne: vi.fn(async () => ({ id: 'doc_1', slug: 'correct-slug' })) },
    accessManagement: { resolveUser: async () => ({ status: 'active', superAdmin: false, permissions: grants, roles: [] }) },
    project: { get: async () => ({ initialized: true, locales: [{ code: 'en', label: 'English', direction: 'ltr' }], defaultLocale: 'en' }) },
  } as unknown as AppServices
  const authentication = {
    actor: async () => ({ status: 'ok', actor, setCookies: [] }),
    humanActor: async () => ({ status: 'ok', actor, setCookies: [] }),
    sessionId: () => 'session-1',
    listUserSessions: async () => sessions,
    status: async () => ({ schema: 'available', superAdmin: 'provisioned' }),
  }
  const api = createAdminAPI(runtime, { authentication: authentication as never, origin, production: false,
    allowLocalMutations: true, runRequest: async (principal, _surface, work) => work(principal) })
  return { api, logged, runtime, sessions }
}

async function issue(api: ReturnType<typeof fixture>['api'], extra: object = {}) {
  const response = await api.request(origin + '/api/admin/presentation', {
    method: 'POST', headers: { host: 'localhost:4179', origin, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'issue', model: 'article', documentId: 'doc_1', locale: 'en', mode: 'live', ...extra }),
  })
  return { response, body: await response.json() as { token?: string; jti?: string; frontendUrl?: string } }
}

test('issues only for enabled models and resolves safe route values from the stored document', async () => {
  const enabled = fixture(true)
  const result = await issue(enabled.api)
  expect(result.response.status).toBe(201)
  expect(result.body).toMatchObject({ jti: expect.any(String), frontendUrl: 'https://web.example/api/presentation' })
  expect(enabled.runtime.api.findById).toHaveBeenCalledWith(expect.objectContaining({ model: 'article', id: 'doc_1', stage: 'draft' }))
  expect(enabled.logged).toContainEqual(expect.objectContaining({ event: 'token.issued', actor: 'user:editor', model: 'article', documentId: 'doc_1', surface: 'live' }))
  const disabled = fixture(false)
  expect((await issue(disabled.api)).response.status).toBe(405)
})

test('signed bootstrap checks consume a live token once and reject invalid signatures uniformly', async () => {
  const { api, sessions } = fixture(true)
  const { body } = await issue(api)
  expect(body.jti).toBeTruthy()
  const request = async (jti: string, signatureSecret = secret) => {
    const raw = JSON.stringify({ jti, action: 'consume' })
    return api.request(origin + '/api/presentation/check', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-aonida-signature': signCheck(signatureSecret, raw),
    }, body: raw })
  }
  const first = await request(body.jti!)
  expect(first.status).toBe(200)
  expect(await first.json()).toEqual({ ok: true })
  expect(await (await request(body.jti!)).json()).toEqual({ ok: false })
  sessions.length = 0
  const activeBody = JSON.stringify({ jti: body.jti, action: 'active' })
  expect(await (await api.request(origin + '/api/presentation/check', { method: 'POST', headers: {
    'content-type': 'application/json', 'x-aonida-signature': signCheck(secret, activeBody),
  }, body: activeBody })).json()).toEqual({ ok: false })
  expect((await request(body.jti!, 'wrong signing key definitely')).status).toBe(403)
})

test('share links require their dedicated permission and can be listed and revoked', async () => {
  const denied = fixture(true, ['presentation:use', 'documents:read', 'model.article:read'])
  expect((await issue(denied.api, { mode: 'share' })).response.status).toBe(403)
  const { api } = fixture(true)
  const { body } = await issue(api, { mode: 'share', useLimit: 2, password: 'shared-secret' })
  const list = await api.request(origin + '/api/admin/presentation', { method: 'POST', headers: {
    host: 'localhost:4179', origin, 'content-type': 'application/json',
  }, body: JSON.stringify({ action: 'list' }) })
  expect(await list.json()).toMatchObject({ shares: [{ jti: body.jti, uses: 0, limit: 2 }] })
  const revoke = await api.request(origin + '/api/admin/presentation', { method: 'POST', headers: {
    host: 'localhost:4179', origin, 'content-type': 'application/json',
  }, body: JSON.stringify({ action: 'revoke', jti: body.jti }) })
  expect(await revoke.json()).toEqual({ ok: true })
  const raw = JSON.stringify({ jti: body.jti, action: 'consume', password: 'shared-secret' })
  const check = await api.request(origin + '/api/presentation/check', { method: 'POST', headers: {
    'content-type': 'application/json', 'x-aonida-signature': signCheck(secret, raw),
  }, body: raw })
  expect(await check.json()).toEqual({ ok: false })
})

test('share password and use limit are checked at exchange', async () => {
  const { api } = fixture(true)
  const { body } = await issue(api, { mode: 'share', useLimit: 1, password: 'shared-secret' })
  const check = async (password: string) => {
    const raw = JSON.stringify({ jti: body.jti, action: 'consume', password })
    const response = await api.request(origin + '/api/presentation/check', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-aonida-signature': signCheck(secret, raw),
    }, body: raw })
    return response.json()
  }
  expect(await check('incorrect')).toEqual({ ok: false })
  expect(await check('shared-secret')).toEqual({ ok: true })
  expect(await check('shared-secret')).toEqual({ ok: false })
})

test('iframe navigation resolves only an accessible Presentation document from route fields', async () => {
  const { api, runtime } = fixture(true)
  const response = await api.request(origin + '/api/admin/presentation', { method: 'POST', headers: {
    host: 'localhost:4179', origin, 'content-type': 'application/json',
  }, body: JSON.stringify({ action: 'resolve', model: 'article', locale: 'en', params: { slug: 'correct-slug' } }) })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ documentId: 'doc_1' })
  expect(runtime.api.findOne).toHaveBeenCalledWith(expect.objectContaining({ model: 'article', stage: 'draft', where: { slug: { eq: 'correct-slug' } } }))
})

test('release member access requires Presentation permission and the existing campaign read check', async () => {
  const request = { action: 'member', release: '01234567-1234-4234-8234-0123456789ab' }
  expect((await issue(fixture(true, []).api, request)).response.status).toBe(403)
  const { api, runtime } = fixture(true)
  const member = { model: 'article', documentId: 'doc_1', locale: 'en', id: 'm' }
  const campaign = vi.fn(async () => ({ member }))
  Object.assign(runtime, {
    readDocuments: (read: (api: object, db: object) => Promise<unknown>) => read({}, { previewCampaign: async () => [{ ...member, locale: 'pl', id: 'other' }, member] }),
    contentReleases: { campaign },
  })
  const { response } = await issue(api, request)
  expect(response.status).toBe(200)
  expect(campaign).toHaveBeenCalledWith(request.release, { action: 'read', memberId: 'm' }, expect.any(String))
})
