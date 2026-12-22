import { test, expect } from 'vite-plus/test'
import { createExecutionScope } from 'aonida/internal'
import { recordModelChange, runTransaction } from 'aonida/execution/transaction'
import { createAdminAPI } from './admin-api.js'

// Isolate the post-commit visibility projection. Real commit and rollback run
// through the PostgreSQL business HTTP suite.
test('change hints follow the current Dashboard grants without a project lookup', async () => {
  const operation = { name: 'stock.reserve', management: true, kind: 'mutation' }
  const modules = { ordered: [], management: new Map([[operation.name, { operation }]]), getOperation: () => operation }
  const actor = { type: 'user', id: 'u', superAdmin: false, permissions: ['model.stock:read'] }
  const execution = createExecutionScope()
  const models = ['stock', 'hidden'].map(id => ({ id, fields: [] }))
  const api = createAdminAPI({ execution, config: {}, logger() {}, modules, schema: { models } }, {
    authentication: { actor: async () => ({ status: 'ok', actor, setCookies: [] }) },
    production: false, allowLocalMutations: true,
    runRequest: (actor, source, work) => execution.run({ actor, context: { source } }, () => work(actor)),
    execute: async (_, input) => runTransaction({ transaction: work => work({}) }, async (_, after) => {
      for (const id of input) recordModelChange(after, id)
      return true
    }),
  })
  async function submit(input) {
    const response = await api.request('http://localhost/api/admin/management/v1/operations/stock.reserve', {
      method: 'POST', headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ contractVersion: 1, input }),
    })
    expect(response.status).toBe(200)
    return response.json()
  }
  expect((await submit(['stock', 'hidden'])).changes).toEqual({ models: ['stock'], overflow: false })
  actor.permissions = []
  expect(await submit(['stock', 'hidden'])).toEqual({ contractVersion: 1, result: true })
  expect((await submit(Array.from({ length: 65 }, (_, i) => 'hidden' + i))).changes).toEqual({ models: [], overflow: true })
})
