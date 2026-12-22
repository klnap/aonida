import { expect, test, vi } from 'vite-plus/test'
import { MutationObserver } from '@tanstack/react-query'
import { bindMutation, bindPages, bindQuery, api } from './facades.js'
import { composeDashboardFacade } from './facade-hooks.js'
import { createDashboardQueryClient, retireDashboardQueries } from './dashboard-queries.js'
import { DashboardClient } from './client.js'

const name = 'loans.statistics'
const fields = []
test('facade requests deduplicate, cancel and isolate each session', async () => {
  const operation = bindQuery({ name, fields })
  const queries = createDashboardQueryClient()
  const gate = Promise.withResolvers()
  const execute = vi.fn(() => gate.promise)
  const options = operation.queryOptions({ execute }, { year: 2027 })
  const pending = Promise.allSettled([queries.fetchQuery(options), queries.fetchQuery(options)])
  expect(execute).toHaveBeenCalledTimes(1)
  const signal = execute.mock.calls[0][2].signal
  retireDashboardQueries(queries)
  expect(signal.aborted).toBe(true)
  gate.resolve('first account')
  await pending
  expect(queries.getQueryData(options.queryKey)).toBeUndefined()
  execute.mockResolvedValueOnce('other account')
  expect(await createDashboardQueryClient().fetchQuery(options)).toBe('other account')
})

test('mutation never retries, updates only changed model keys and leaves the operation result intact', async () => {
  const queries = createDashboardQueryClient()
  const keys = [api.find.queryOptions({}, { model: 'loan' }), api.findById.queryOptions({}, { model: 'loan', id: 'one' }),
    api.find.queryOptions({}, { model: 'article' })].map(option => option.queryKey)
  keys.forEach(key => queries.setQueryData(key, {}))
  const fetcher = vi.fn(async () => Response.json({
    contractVersion: 1, result: 3, changes: { models: ['loan'], overflow: false },
  }))
  const client = new DashboardClient('/api/admin', fetcher)
  const approve = bindMutation({ name: 'loans.approve', fields, idempotent: false })
  const observer = new MutationObserver(queries, approve.mutationOptions(client, queries))
  expect(await observer.mutate({})).toBe(3)
  expect(keys.map(key => queries.getQueryState(key).isInvalidated)).toEqual([true, true, false])
  queries.setQueryData(['dashboard', 'bootstrap'], {})
  fetcher.mockResolvedValueOnce(Response.json({ contractVersion: 1, result: 3, changes: { models: [], overflow: true } }))
  await observer.mutate({})
  expect(queries.getQueryState(keys[2]).isInvalidated).toBe(true)
  expect(queries.getQueryState(['dashboard', 'bootstrap']).isInvalidated).toBe(false)
  fetcher.mockRejectedValueOnce(Error('lost'))
  await expect(observer.mutate({})).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' })
  expect(fetcher).toHaveBeenCalledTimes(3)
})

test('compatible queries use server page or cursor navigation with bounded retention', async () => {
  for (const pagination of ['page', 'cursor']) {
    const operation = bindPages({ name, fields, pagination })
    const execute = vi.fn(async () => ({ pagination: { nav: { pages: { next: 2 }, cursors: { next: 'more' } } } }))
    const options = operation.infiniteQueryOptions({ execute }, { year: 2027, pagination: { mode: pagination, limit: 10 } })
    await createDashboardQueryClient().fetchInfiniteQuery({ ...options, pages: 2 })
    expect(options.maxPages).toBe(5)
    expect(options.getNextPageParam({ pagination: { nav: { pages: { next: null }, cursors: { next: null } } } })).toBeUndefined()
    expect(execute.mock.calls[1][1]).toEqual({ year: 2027, pagination: {
      mode: pagination, limit: 10, ...(pagination === 'page' ? { page: 2 } : { after: 'more' }),
    } })
  }
})

test('external hooks cannot replace a registered hook or mutate the shared facade', () => {
  const base = { useState: () => true }
  expect(composeDashboardFacade(base, { useLocal: () => 1 }).useLocal()).toBe(1)
  expect(base.useLocal).toBeUndefined()
  expect(() => composeDashboardFacade(base, base)).toThrow(/duplicate/)
  expect(() => composeDashboardFacade(base, { run() {} })).toThrow(/Invalid/)
})
