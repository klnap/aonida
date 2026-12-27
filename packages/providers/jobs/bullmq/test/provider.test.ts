import { expect, test } from 'vite-plus/test'
import { bullmq } from '../src/index.js'

test('queue configuration stays offline and excludes connection secrets', () => {
  const provider = bullmq({ url: 'redis://:private@127.0.0.1:1', namespace: 'catalog' })
  expect(typeof provider.start).toBe('function')
  expect(JSON.stringify(provider)).not.toContain('private')
  expect(() => bullmq({ url: 'https://example.test' })).toThrow(/redis/)
  expect(() => bullmq({ url: 'redis://localhost', namespace: 'bad:name' })).toThrow(/namespace/)
  expect(() => bullmq({ url: 'redis://localhost', pollIntervalMs: 0 })).toThrow(/interval/)
})
