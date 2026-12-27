import { expect, test, vi } from 'vite-plus/test'
import { ManagementClientError, request, resolveManagementTarget } from '../src/management-client.js'

test('accepts a fixed loopback application origin', () => {
  expect(resolveManagementTarget('http://127.0.0.1:4178').origin).toBe('http://127.0.0.1:4178')
})

test.each([
  '/relative', 'https://127.0.0.1:4178', 'http://localhost:4178',
  'http://192.0.2.1:4178', 'http://127.0.0.1',
  'http://reader:password@127.0.0.1:4178',
  'http://127.0.0.1:4178/api', 'http://127.0.0.1:4178/?query',
  'http://127.0.0.1:4178/#fragment', 'http://127.0.0.1:65536',
])('rejects an invalid Management target (%s)', value => {
  expect(() => resolveManagementTarget(value)).toThrow(ManagementClientError)
})

test('a configured API prefix changes only the path on the explicit loopback origin', async () => {
  const origin = 'http://127.0.0.1:4178'
  try {
    vi.stubEnv('AONIDA_API_PATH', '/cms/backend/')
    const target = resolveManagementTarget(origin)
    let sent: URL | undefined
    await request(target, 'GET', '/api/admin/management/v1/models?view=full', undefined, undefined, async url => {
      sent = url
      return Response.json({ contractVersion: 1 })
    })
    expect(sent?.href).toBe(origin + '/cms/backend/admin/management/v1/models?view=full')
    for (const invalid of ['//host', '/cms/../api', '/api?key', '/health', 'https://other.invalid']) {
      vi.stubEnv('AONIDA_API_PATH', invalid)
      expect(() => resolveManagementTarget(origin)).toThrow(ManagementClientError)
    }
  } finally { vi.unstubAllEnvs() }
})
