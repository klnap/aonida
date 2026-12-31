import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { Operation, invokeOperation } from './instance.js'
import type { App, AppContext } from './instance.js'

describe('operation output contracts', () => {
  test('validates handler output before the caller can commit it', async () => {
    const operation = Operation.mutation({
      name: 'catalog.lookup',
      input: z.object({ id: z.string() }),
      output: z.object({ id: z.string().min(2) }),
      access: { permission: 'documents:read' },
      run: ({ input }) => ({ id: input.id }),
    })
    const args = { input: { id: 'x' }, app: {} as App, ctx: {} as AppContext }
    await expect(invokeOperation(operation, args)).rejects.toMatchObject({
      code: 'INVALID_OPERATION_OUTPUT',
    })
    await expect(invokeOperation(operation, { ...args, input: { id: 'valid' } })).resolves.toEqual({
      id: 'valid',
    })
  })

  test('does not disclose invalid output values in contract errors', async () => {
    const operation = Operation.mutation({
      name: 'catalog.lookup',
      input: z.object({}),
      output: z.object({ secret: z.literal('expected') }),
      access: { permission: 'documents:read' },
      run: () => ({ secret: 'private-value' }) as never,
    })
    await expect(
      invokeOperation(operation, { input: {}, app: {} as App, ctx: {} as AppContext }),
    ).rejects.toThrow('returned a value that does not match its output schema')
    await expect(
      invokeOperation(operation, { input: {}, app: {} as App, ctx: {} as AppContext }),
    ).rejects.not.toThrow('private-value')
  })

  test('snapshots operation access rules so callers cannot mutate authorization after definition', () => {
    const additionalPermissions: Array<`${string}:${string}`> = ['media:read']
    const access = { permission: 'documents:read' as const, additionalPermissions }
    const operation = Operation.mutation({
      name: 'catalog.lookup',
      input: z.object({}),
      access,
      run: () => null,
    })
    additionalPermissions.push('documents:delete')
    expect(operation.access.additionalPermissions).toEqual(['media:read'])
    expect(Object.isFrozen(operation.access.additionalPermissions)).toBe(true)
  })
})

test('unknown handler outcomes retain the original cause only in process', async () => {
  for (const cause of [new Error('private'), new DOMException('private', 'AbortError')]) {
    const operation = Operation.mutation({
      name: 'catalog.submit', input: z.object({}), access: { permission: 'documents:read' },
      run() { throw cause },
    })
    await expect(invokeOperation(operation, { input: {}, app: {} as App, ctx: {} as AppContext })).rejects.toMatchObject({
      cause, code: cause.name === 'AbortError' ? 'CANCELLED' : 'OPERATION_FAILED', operation: 'catalog.submit', outcome: 'unknown',
    })
  }
})
