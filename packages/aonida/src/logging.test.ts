import { expect, test } from 'vite-plus/test'
import { jsonLogger } from './logging.js'

test('structured logging drops sensitive keys, getters and circular objects', () => {
  const lines: string[] = []
  const entry = { level: 'error' as const, component: 'example', event: 'failed', requestId: 'request-1',
    apiKey: 'secret', get detail(): string { throw new Error('secret') } }
  Object.assign(entry, { circular: entry })
  jsonLogger(line => lines.push(line))(entry)
  expect(JSON.parse(lines[0]!)).toEqual({ level: 'error', component: 'example', event: 'failed', requestId: 'request-1', time: expect.any(String) })
})
