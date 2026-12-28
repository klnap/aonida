import { test, expect } from 'vite-plus/test'
import { runTransaction } from './transaction.js'
import { OperationError } from '../errors.js'
import type { DatabaseTransaction } from '../database/types.js'

test('after-commit failures cannot be mistaken for a rejected write', async () => {
  const cause = new Error('sensitive')
  const events: unknown[] = []
  const work = runTransaction({ transaction: async callback => callback({} as DatabaseTransaction) }, async (_, after) => {
    after.push(async () => { throw cause })
  }, entry => {
    events.push(entry)
    throw Error('sink failed')
  })
  await expect(work).rejects.toMatchObject({ outcome: 'committed', code: 'AFTER_COMMIT_FAILED', cause })
  expect(events).toEqual([{ level: 'error', component: 'transaction', event: 'afterCommit', outcome: 'committed',
    code: 'AFTER_COMMIT_FAILED', durationMs: expect.any(Number) }])
  const error = new OperationError('INVALID_OPERATION', 'private', { domainCode: 'orders.alreadyShipped', cause })
  expect(JSON.parse(JSON.stringify(error))).toEqual({ category: 'invalid_input', code: 'INVALID_OPERATION', domainCode: 'orders.alreadyShipped' })
})

import { acceptSavepoint, collectCommittedModels, recordModelChange, type AfterCommit } from './transaction.js'

test('model evidence follows savepoint acceptance and adapter commit, with bounded retention', async () => {
  const adapter = { transaction: async <T>(callback: (tx: DatabaseTransaction) => Promise<T>) => callback({} as DatabaseTransaction) }
  const captured = await collectCommittedModels(async () => {
    await runTransaction(adapter, async (_, parent) => {
      recordModelChange(parent, 'orders')
      const child: AfterCommit[] = []
      recordModelChange(child, 'orders')
      recordModelChange(child, 'stock')
      const rejected: AfterCommit[] = []
      recordModelChange(rejected, 'abandoned')
      acceptSavepoint(parent, child)
    })
    await expect(runTransaction(adapter, async (_, queue) => {
      recordModelChange(queue, 'failed')
      throw Error('rollback')
    })).rejects.toThrow('rollback')
  })
  expect(captured.models).toEqual(['orders', 'stock'])
  expect(captured.overflow).toBe(false)
  const many = await collectCommittedModels(() => runTransaction(adapter, async (_, queue) => {
    for (let i = 0; i < 80; i++) recordModelChange(queue, 'model' + i)
  }))
  expect(many.models).toHaveLength(64)
  expect(many.overflow).toBe(true)
})
