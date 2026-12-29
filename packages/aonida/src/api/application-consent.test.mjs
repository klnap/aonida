import { expect, test } from 'vite-plus/test'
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
function fixture(actor = owner) {
  const execution = createExecutionScope()
  const api = createAdminAPI(
    {
      execution,
      logger: () => {},
      config: {},
      modules: { ordered: [] },
      schema: { models: [] },
      project: { get: async () => ({ locales: [{ code: 'en-US' }, { code: 'pl' }] }) },
    },
    {
      production: false,
      allowLocalMutations: true,
      authentication: {
        actor: async () => ({ status: 'ok', actor, setCookies: [] }),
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
    expect(response.status).toBe(status)
    const result = await response.json()
    if (status >= 400) expect(result.error.code).toBeTruthy()
    return result
  }
  return { request }
}

test('disabled applications expose only readiness and decline mutations and consent', async () => {
  const { request } = fixture()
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
    expect((await request(path, method, body, 405)).error.code).toBe('METHOD_NOT_ALLOWED')
  }
})

test('machine authority cannot inspect the disabled application list', async () => {
  const { request } = fixture({
    type: 'machine',
    id: 'key:test',
    kind: 'secret',
    access: {
      models: '*',
      locales: '*',
      permissions: ['configuration:write', 'configuration:read'],
    },
  })
  await request(applications, 'GET', undefined, 403)
})
