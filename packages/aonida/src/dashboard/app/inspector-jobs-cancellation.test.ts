import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, test, vi } from 'vite-plus/test'
import type { DashboardClient } from '../api/client.js'
import { inspectorJobsQueryOptions } from './inspector-runtime.js'

test('cancelling the jobs request prevents a late response from replacing reopened data', async () => {
  type JobsResponse = Awaited<ReturnType<DashboardClient['listJobs']>>
  const response = (name: string): JobsResponse => ({
    contractVersion: 1,
    results: [{
      id: name, name, status: 'queued', attempts: 0,
      scheduledAt: '2026-01-02T03:04:05.000Z',
    }],
    pagination: false,
  }) as JobsResponse
  let resolveFirst!: (result: JobsResponse) => void
  const firstRequest = new Promise<JobsResponse>(resolve => { resolveFirst = resolve })
  const listJobs = vi.fn<DashboardClient['listJobs']>()
    .mockReturnValueOnce(firstRequest)
    .mockResolvedValueOnce(response('fresh-job'))
  const client = { listJobs } as unknown as Pick<DashboardClient, 'listJobs'>
  const queryClient = new QueryClient()
  const options = inspectorJobsQueryOptions(client, 'scope')
  const firstObserver = new QueryObserver(queryClient, options)
  const unsubscribeFirst = firstObserver.subscribe(() => undefined)

  try {
    await vi.waitFor(() => expect(listJobs).toHaveBeenCalledTimes(1))
    const firstSignal = listJobs.mock.calls[0]![1]!
    expect(firstSignal.aborted).toBe(false)
    expect(listJobs).toHaveBeenCalledWith({ pagination: { page: 1, limit: 10 } }, firstSignal)

    unsubscribeFirst()
    await vi.waitFor(() => expect(firstSignal.aborted).toBe(true))
    await vi.waitFor(() => expect(queryClient.getQueryCache().getAll()).toHaveLength(0))

    const reopenedObserver = new QueryObserver(queryClient, options)
    const unsubscribeReopened = reopenedObserver.subscribe(() => undefined)
    try {
      await vi.waitFor(() => expect(reopenedObserver.getCurrentResult().isSuccess).toBe(true))
      expect(reopenedObserver.getCurrentResult().data).toEqual([{
        id: 'fresh-job', name: 'fresh-job', status: 'queued', attempts: 0,
        scheduledAt: '2026-01-02T03:04:05.000Z', percent: undefined,
      }])

      resolveFirst(response('stale-job'))
      await firstRequest
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(reopenedObserver.getCurrentResult().data?.map(job => job.id)).toEqual(['fresh-job'])
      expect(queryClient.getQueryData(options.queryKey)).toEqual(reopenedObserver.getCurrentResult().data)
      expect(listJobs).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribeReopened()
    }
  } finally {
    unsubscribeFirst()
    queryClient.clear()
  }
})
