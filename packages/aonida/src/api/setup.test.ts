import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import type { AppServices } from 'aonida/internal'
import { createAdminAPI } from './admin-api.js'

const host = '127.0.0.1:4178'
const origin = 'http://' + host
const headers = { host, origin, 'content-type': 'application/json' }
const local = { requestIP: () => ({ address: '127.0.0.1' }) }

function fixture(production: boolean, initialized = true) {
  const provisionSuperAdmin = vi.fn()
  const runtime = {
    logger: () => {}, config: {}, modules: { ordered: [] }, schema: { models: [] },
    project: { get: async () => ({ initialized }) },
  } as unknown as AppServices
  const authentication = {
    humanActor: async () => ({ status: 'unauthenticated' }),
    status: async () => ({ schema: 'available', superAdmin: 'unprovisioned' }),
    provisionSuperAdmin,
  }
  const api = createAdminAPI(runtime, {
    authentication: authentication as never, origin, production, allowLocalMutations: true, runRequest: vi.fn(),
  })
  const bootstrap = async () => (await api.request(origin + '/api/admin/bootstrap', { headers }, local)).json()
  const submit = (path: string, peer = local) => api.request(origin + '/api/admin/setup' + path, {
    method: 'POST', headers, body: JSON.stringify({
      administrator: { name: 'Editor', email: 'editor@example.test', password: crypto.randomUUID() },
      ...(!initialized ? { projectName: 'Example', locale: { code: 'en' } } : {}),
    }),
  }, peer)
  return { bootstrap, submit, provisionSuperAdmin }
}

beforeEach(() => {
  vi.stubEnv('AONIDA_PLAYGROUND_SETUP', '1')
  vi.stubEnv('AONIDA_SETUP_TOKEN', undefined)
  vi.stubEnv('DASHBOARD_SETUP_TOKEN', undefined)
})
afterEach(() => { vi.unstubAllEnvs() })

test('production never offers or mounts initial setup, even with a configured token', async () => {
  vi.stubEnv('AONIDA_SETUP_TOKEN', 'a'.repeat(64))
  const { bootstrap, submit, provisionSuperAdmin } = fixture(true)
  expect(await bootstrap()).toMatchObject({ setupAvailable: false, authentication: { status: 'unavailable' } })
  for (const path of ['', '/administrator']) expect((await submit(path)).status).toBe(404)
  expect(provisionSuperAdmin).not.toHaveBeenCalled()
})

test('the local Playground offers both first-run forms without a credential', async () => {
  for (const initialized of [true, false]) {
    const { bootstrap, submit, provisionSuperAdmin } = fixture(false, initialized)
    expect(await bootstrap()).toMatchObject({ setupAvailable: true, authentication: { localProvisioning: true } })
    expect((await submit(initialized ? '/administrator' : '')).status).toBe(200)
    expect(provisionSuperAdmin).toHaveBeenCalledOnce()
  }
})

test('local setup requires a loopback peer and explicit opt-in and respects configured tokens', async () => {
  expect((await fixture(false).submit('/administrator', { requestIP: () => ({ address: '192.0.2.1' }) })).status).toBe(403)
  vi.stubEnv('AONIDA_PLAYGROUND_SETUP', undefined)
  expect((await fixture(false).submit('/administrator')).status).toBe(403)
  vi.stubEnv('AONIDA_PLAYGROUND_SETUP', '1')
  vi.stubEnv('AONIDA_SETUP_TOKEN', 'a'.repeat(64))
  expect((await fixture(false).submit('/administrator')).status).toBe(403)
})
