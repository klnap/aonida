import { test, expect } from 'vite-plus/test'
import { runTransaction } from './transaction.js'
import { OperationError } from '../errors.js'
import type { DatabaseTransaction } from '../database/types.js'

test('after-commit failures cannot be mistaken for a rejected write', async () => {
  const cause = new Error('sensitive')
  const work = runTransaction({ transaction: async callback => callback({} as DatabaseTransaction) }, async (_, after) => {
    after.push(async () => { throw cause })
  })
  await expect(work).rejects.toMatchObject({ outcome: 'committed', code: 'AFTER_COMMIT_FAILED', cause })
  const error = new OperationError('INVALID_OPERATION', 'private', { domainCode: 'orders.alreadyShipped', cause })
  expect(JSON.parse(JSON.stringify(error))).toEqual({ category: 'invalid_input', code: 'INVALID_OPERATION', domainCode: 'orders.alreadyShipped' })
})
