import { expect, test } from 'vite-plus/test'
import { runTransaction, settleTransactionWork } from './transaction.js'

test('after-commit effects run in order only after durable success', async () => {
  const events = []
  const commit = Promise.withResolvers()
  const transaction = async (callback) => {
    const result = await callback({})
    await commit.promise
    events.push('committed')
    return result
  }
  const result = runTransaction({ transaction }, async (_, after) => {
    after.push(
      async () => {
        events.push('first')
      },
      async () => {
        events.push('second')
      },
    )
    return 'saved'
  })
  expect(events).toEqual([])
  commit.resolve()
  expect(await result).toBe('saved')
  expect(events).toEqual(['committed', 'first', 'second'])
})

test('commit rejection discards queued effects and preserves the database error', async () => {
  const events = []
  const failure = new Error('deferred constraint')
  await expect(
    runTransaction(
      {
        transaction: async (callback) => {
          await callback({})
          throw failure
        },
      },
      async (_, after) => {
        after.push(async () => {
          events.push('sent')
        })
      },
    ),
  ).rejects.toBe(failure)
  expect(events).toEqual([])
})

test('a failed effect stops later delivery and identifies the committed outcome', async () => {
  const events = []
  const failure = new Error('delivery failure')
  await expect(
    runTransaction({ transaction: (callback) => callback({}) }, async (_, after) => {
      after.push(
        async () => {
          events.push('sent')
        },
        async () => {
          throw failure
        },
        async () => {
          events.push('later')
        },
      )
    }),
  ).rejects.toMatchObject({
    code: 'AFTER_COMMIT_FAILED',
    message: expect.stringMatching(/committed.*failed/i),
    outcome: 'committed',
    cause: failure,
  })
  expect(events).toEqual(['sent'])
})

test('closing drains descendants of active work but rejects outside callers and detached handles', async () => {
  const parent = Promise.withResolvers()
  const child = Promise.withResolvers()
  const started = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const events = []
  let handle
  const pending = settleTransactionWork(
    {
      name: 'documents',
      async parent() {
        started.resolve()
        await parent.promise
        void handle.write('child')
      },
      async write(value) {
        events.push(value)
        entered.resolve()
        await child.promise
        events.push('persisted')
      },
    },
    (tx) => {
      handle = tx
      void tx.parent()
      return Promise.resolve('saved')
    },
  ).then((result) => {
    events.push('closed')
    return result
  })
  await started.promise
  expect(handle.name).toBe('documents')
  await expect(handle.write('outside')).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
  parent.resolve()
  await entered.promise
  child.resolve()
  expect(await pending).toBe('saved')
  await expect(handle.write('late')).rejects.toMatchObject({
    code: 'INVALID_OPERATION',
    message: expect.stringMatching(/no longer accepting/i),
  })
  expect(events).toEqual(['child', 'persisted', 'closed'])
})

test('the first operation failure is retained even when caught by the callback', async () => {
  const first = new Error('first')
  await expect(
    settleTransactionWork(
      {
        fail(error) {
          throw error
        },
      },
      async (tx) => {
        await expect(tx.fail(first)).rejects.toBe(first)
        await expect(tx.fail(new Error('second'))).rejects.toThrow('second')
        return 'ignored'
      },
    ),
  ).rejects.toBe(first)
})

test('callback failure wins after all admitted work is settled', async () => {
  const failure = new Error('callback')
  const held = Promise.withResolvers()
  const events = []
  const pending = settleTransactionWork(
    {
      async write() {
        await held.promise
        events.push('settled')
        throw new Error('write')
      },
    },
    async (tx) => {
      void tx.write()
      throw failure
    },
  ).catch((error) => {
    events.push('rejected')
    throw error
  })
  held.resolve()
  await expect(pending).rejects.toBe(failure)
  expect(events).toEqual(['settled', 'rejected'])
})

for (const failed of [false, true]) {
  test(
    'detached continuations of ' +
      (failed ? 'failed' : 'completed') +
      ' operations cannot join draining work',
    async () => {
      const trigger = Promise.withResolvers()
      const blocker = Promise.withResolvers()
      const draining = Promise.withResolvers()
      const writes = []
      const error = new Error('operation rejected')
      let detached, handle
      const pending = settleTransactionWork(
        {
          start() {
            detached = trigger.promise.then(() => handle.write('stale'))
            if (failed) throw error
          },
          async hold() {
            draining.resolve()
            await blocker.promise
          },
          write(value) {
            writes.push(value)
          },
        },
        async (tx) => {
          handle = tx
          await tx.start().catch((reason) => expect(reason).toBe(error))
          void tx.hold()
          return 'complete'
        },
      )
      await draining.promise
      trigger.resolve()
      try {
        await expect(detached).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        expect(writes).toEqual([])
      } finally {
        blocker.resolve()
        if (failed) await expect(pending).rejects.toBe(error)
        else expect(await pending).toBe('complete')
      }
    },
  )
}
