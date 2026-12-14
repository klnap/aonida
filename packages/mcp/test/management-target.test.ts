import { expect, test } from 'vite-plus/test'
import { ManagementClientError, resolveManagementTarget } from '../src/management-client.js'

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
