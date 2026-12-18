import { expect, test, vi } from 'vite-plus/test'
import { actorOperationContext, createExecutionScope } from 'aonida/internal'
import { createAdminAPI } from './admin-api.js'

const applications = '/management/v1/applications'
const describe = '/oauth/authorization?oauth_query=review'
const consent = '/oauth/consent'
const grant = {
  oauthQuery: 'review',
  accept: true,
  permissions: ['documents:read'],
  models: ['articles'],
  locales: ['en-US'],
}
const origin = 'http://localhost'
const owner = { id: 'user:owner', type: 'user', superAdmin: true, permissions: [] }
const application = {
  id: 'client',
  name: 'Reader',
  redirectUris: ['https://reader.example.test/return'],
  grants: [],
}
function fixture(enabled = true, actor = owner, ids = ['articles']) {
  const remote = {
    resource: origin + '/mcp',
    permissions: ['documents:read'],
    listApplications: vi.fn(async () => [application]),
    registerApplication: vi.fn(async () => application),
    removeApplication: vi.fn(async (id) => id === application.id),
    describeAuthorization: vi.fn(async (query) =>
      query === 'review' ? { clientName: 'Reader' } : undefined,
    ),
    decideAuthorization: vi.fn(async () => ({ url: application.redirectUris[0] })),
  }
  const execution = createExecutionScope()
  const api = createAdminAPI(
    {
      execution,
      logger: () => {},
      config: {},
      modules: { ordered: [] },
      schema: { models: ids.map((id) => ({ id, fields: [] })) },
      project: { get: async () => ({ locales: [{ code: 'en-US' }, { code: 'pl' }] }) },
    },
    {
      production: false,
      allowLocalMutations: true,
      authentication: {
        actor: async () => ({ status: 'ok', actor, setCookies: [] }),
        remote: enabled ? remote : undefined,
      },
      runRequest: (actor, source, work) =>
        execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor)),
    },
  )
  const request = async (path, method = 'GET', body, status = 200) => {
    const response = await api.request(origin + '/api/admin' + path, {
      method,
      headers: { host: 'localhost', origin, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const result = await response.json()
    expect(response.status, JSON.stringify({ body, result })).toBe(status)
    if (status >= 400) expect(result.error.code).toBeTruthy()
    return result
  }
  return { request, remote }
}

test('disabled applications expose only readiness and decline mutations and consent', async () => {
  const { request } = fixture(false)
  expect(await request(applications)).toMatchObject({
    remote: { enabled: false, resource: null, permissions: [] },
    applications: [],
  })
  for (const [path, method, body] of [
    [applications, 'POST', application],
    [applications + '/client', 'DELETE'],
    [describe, 'GET'],
    [consent, 'POST', grant],
  ]) {
    expect((await request(path, method, body, 404)).error.code).toBe('OPERATION_NOT_FOUND')
  }
})

test('application lifecycle distinguishes missing registrations and invalid provider input', async () => {
  const { request, remote } = fixture()
  const { name, redirectUris } = application
  expect(await request(applications)).toMatchObject({
    remote: { enabled: true, resource: remote.resource },
    applications: [application],
  })
  expect(await request(applications, 'POST', { name, redirectUris }, 201)).toMatchObject({
    application,
  })
  expect(remote.registerApplication).toHaveBeenCalledWith(expect.any(Headers), {
    name,
    redirectUris,
  })
  remote.registerApplication.mockRejectedValueOnce(new RangeError('Check the registration.'))
  expect((await request(applications, 'POST', { name, redirectUris }, 400)).error.code).toBe(
    'INVALID_OPERATION',
  )
  await request(applications + '/absent', 'DELETE', undefined, 404)
  expect(await request(applications + '/client', 'DELETE')).toMatchObject({
    removed: true,
    id: 'client',
  })
})

test('consent presents only resolved application facts and registered scope choices', async () => {
  const { request } = fixture()
  expect(await request(describe)).toEqual({
    contractVersion: 1,
    request: { clientName: 'Reader' },
    models: [{ id: 'articles' }],
    locales: [{ code: 'en-US' }, { code: 'pl' }],
  })
  expect((await request('/oauth/authorization', 'GET', undefined, 400)).error.code).toBe(
    'INVALID_AUTHORIZATION_REQUEST',
  )
})

test('approval canonicalizes locales and refusal drops all suggested authority', async () => {
  const { request, remote } = fixture()
  const approve = { ...grant, locales: ['en-us'], offlineAccess: true }
  expect(await request(consent, 'POST', approve)).toEqual({
    contractVersion: 1,
    redirectUrl: application.redirectUris[0],
  })
  expect(remote.decideAuthorization).toHaveBeenLastCalledWith(expect.any(Headers), owner, {
    ...grant,
    offlineAccess: true,
  })
  await request(consent, 'POST', { ...approve, accept: false })
  expect(remote.decideAuthorization).toHaveBeenLastCalledWith(expect.any(Headers), owner, {
    oauthQuery: 'review',
    accept: false,
    permissions: [],
    locales: '*',
    models: '*',
    offlineAccess: false,
  })
})

test('invalid consent scope never reaches the provider', async () => {
  const { request, remote } = fixture()
  for (const patch of [
    { accept: 1 },
    { oauthQuery: null },
    { extra: true },
    { permissions: ['unknown:access'] },
    { permissions: [1] },
    { models: [] },
    { models: ['articles', 'articles'] },
    { models: ['unknown'] },
    { locales: [] },
    { locales: ['de'] },
    { locales: ['pl', 'pl'] },
    { locales: ['en-US', 'en-us'] },
  ]) {
    await request(consent, 'POST', { ...grant, ...patch }, 400)
  }
  expect(remote.decideAuthorization).not.toHaveBeenCalled()
})

test('explicit all-model and all-locale approval does not imply offline access', async () => {
  const { request, remote } = fixture()
  const input = { ...grant, models: '*', locales: '*' }
  await request(consent, 'POST', input)
  expect(remote.decideAuthorization).toHaveBeenCalledWith(expect.any(Headers), owner, {
    ...input,
    offlineAccess: false,
  })
})

test('application and consent endpoints refuse machine authority before provider calls', async () => {
  const { request, remote } = fixture(true, {
    type: 'machine',
    id: 'key:test',
    kind: 'secret',
    access: {
      models: '*',
      locales: '*',
      permissions: ['configuration:write', 'configuration:read'],
    },
  })
  for (const [path, method, body] of [
    [applications, 'GET'],
    [applications, 'POST', application],
    [applications + '/client', 'DELETE'],
    [describe, 'GET'],
    [consent, 'POST', grant],
  ])
    await request(path, method, body, 403)
  for (const fn of [
    remote.listApplications,
    remote.registerApplication,
    remote.removeApplication,
    remote.describeAuthorization,
    remote.decideAuthorization,
  ])
    expect(fn).not.toHaveBeenCalled()
})

test('consent validates the complete list before checking registration and preserves model identifiers', async () => {
  const ids = Array.from({ length: 100 }, (_, i) => 'model' + i)
  ids[0] = 'en-us'
  ids[1] = 'a'.repeat(128)
  const { request, remote } = fixture(true, owner, ids)
  await request(consent, 'POST', { ...grant, models: ids })
  expect(remote.decideAuthorization).toHaveBeenCalledWith(expect.any(Headers), owner, {
    ...grant,
    models: ids,
    offlineAccess: false,
  })
  for (const models of [
    null,
    'articles',
    [...ids, 'extra'],
    [ids[0], null],
    [ids[0], 'a'.repeat(129)],
  ]) {
    const result = await request(consent, 'POST', { ...grant, models }, 400)
    expect(result.error.message).toBe('models must be a list of strings.')
  }
  const result = await request(consent, 'POST', { ...grant, models: [ids[0], 'missing'] }, 400)
  expect(result.error.message).toBe('Choose existing models, or all.')
  expect(remote.decideAuthorization).toHaveBeenCalledTimes(1)
})
