import { expect, test, vi } from 'vite-plus/test'
import { createExecutionScope } from 'aonida/internal'
import { createAdminAPI } from './admin-api.js'

const origin = 'http://localhost'
const documentPath = '/models/articles/documents/doc_01ar8z5nr9rdqag8m75zcdr001'
function fixture(outcome) {
  const runRequest = vi.fn()
  const sessionIdentity = vi.fn(async () => ({
    status: 'ok',
    user: { id: 'stale' },
    setCookies: ['identity=stale'],
  }))
  const roleActor = vi.fn(async () => outcome)
  const api = createAdminAPI(
    {
      execution: createExecutionScope(),
      logger: () => {},
      config: {},
      modules: { ordered: [] },
      schema: { models: [] },
    },
    {
      production: false,
      allowLocalMutations: true,
      runRequest,
      authentication: { actor: async () => ({ status: 'forbidden' }), roleActor, sessionIdentity },
    },
  )
  async function deny(method, path, headers = {}) {
    const response = await api.request(origin + '/api/admin' + path, {
      method,
      headers: { host: 'localhost', origin, 'content-type': 'application/json', ...headers },
      ...(method === 'GET' ? {} : { body: '{}' }),
    })
    expect(response.status, path).toBe(403)
    expect((await response.json()).error.code, path).toBe('FORBIDDEN')
    expect(response.headers.has('set-cookie')).toBe(false)
    expect(runRequest).not.toHaveBeenCalled()
    expect(sessionIdentity).not.toHaveBeenCalled()
  }
  return { deny, roleActor }
}

test.each(['forbidden', 'unauthenticated', 'unavailable', 'promoted'])(
  'direct role resolution is authoritative when %s, including collaboration and destructive requests',
  async (state) => {
    const outcome =
      state === 'promoted'
        ? {
            status: 'ok',
            actor: {
              type: 'user',
              id: 'user:promoted',
              superAdmin: true,
              permissions: [],
              roles: [],
            },
            setCookies: ['refresh=private'],
          }
        : { status: state }
    const { deny, roleActor } = fixture(outcome)
    const requests = [
      ['POST', documentPath + '/comments'],
      ['DELETE', documentPath + '/presence'],
      ['PATCH', documentPath],
      ['DELETE', '/management/v1' + documentPath],
      ['POST', '/media/delete'],
      ['GET', '/trash'],
      ['PUT', '/notification-preferences'],
      ['PUT', '/perspectives/articles'],
    ]
    for (const [method, path] of requests) await deny(method, path)
    expect(roleActor).toHaveBeenCalledTimes(requests.length)
  },
)

test('machine credential denial never borrows a browser role or cookie on personal or document routes', async () => {
  const { deny, roleActor } = fixture({
    status: 'ok',
    actor: { type: 'user', id: 'user:reader', superAdmin: false, permissions: [], roles: [] },
    setCookies: ['refresh=private'],
  })
  for (const path of [
    '/notifications',
    documentPath + '/comments',
    '/management/v1/account/profile',
  ])
    await deny('GET', path, { 'x-api-key': 'invalid', cookie: 'session=browser' })
  expect(roleActor).not.toHaveBeenCalled()
})
