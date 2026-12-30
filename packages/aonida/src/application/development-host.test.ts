import { expect, test, vi } from 'vite-plus/test'
import { DevelopmentHost } from './development-host.js'
import { invalidateDevelopmentHostAfterFacadeReload } from './development-watch.js'

function resource() { return { close: vi.fn(async () => {}) } }

test('a cancelled waiter does not abort shared startup and another host stays independent', async () => {
  const gate = Promise.withResolvers<ReturnType<typeof resource>>()
  const start = vi.fn(() => gate.promise)
  const host = new DevelopmentHost(start)
  const other = new DevelopmentHost(async () => resource())
  const controller = new AbortController()
  const waiting = host.acquire(controller.signal)
  const survivor = host.acquire()
  controller.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  const first = resource()
  gate.resolve(first)
  expect((await survivor)?.resource).toBe(first)
  expect(start).toHaveBeenCalledTimes(1)
  await other.acquire()
  await Promise.all([host.close(), host.close()])
  expect(first.close).toHaveBeenCalledTimes(1)
  expect(other.active?.resource.close).not.toHaveBeenCalled()
  await other.close()
})

test('failed candidates keep the active host and late starts cannot replace a newer revision', async () => {
  const gate = Promise.withResolvers<ReturnType<typeof resource>>()
  const a = resource(), b = resource(), c = resource()
  const start = vi.fn(async (revision: number) => {
    if (revision === 2) throw new Error('Invalid declaration')
    return revision === 1 ? a : revision === 3 ? gate.promise : c
  })
  const host = new DevelopmentHost(start)
  await host.acquire()
  host.invalidate()
  const failed = await Promise.allSettled([host.acquire(), host.acquire()])
  expect(failed.map(result => result.status)).toEqual(['rejected', 'rejected'])
  expect(host.active?.resource).toBe(a)
  host.invalidate()
  const slow = host.acquire()
  host.invalidate()
  await host.acquire()
  expect(a.close).toHaveBeenCalledTimes(1)
  gate.resolve(b)
  expect(await slow).toBeUndefined()
  expect(b.close).toHaveBeenCalledTimes(1)
  expect(host.active?.resource).toBe(c)
  expect(start).toHaveBeenCalledTimes(4)
  await host.close()
  expect(c.close).toHaveBeenCalledTimes(1)
})

test('a late rejected candidate cannot clear a newer active generation', async () => {
  const gate = Promise.withResolvers<ReturnType<typeof resource>>()
  const active = resource()
  const newest = resource()
  const start = vi.fn(async (revision: number) => {
    if (revision === 2) return gate.promise
    return revision === 1 ? active : newest
  })
  const host = new DevelopmentHost(start)
  await host.acquire()

  host.invalidate()
  const stale = host.acquire()
  host.invalidate()
  const current = await host.acquire()
  expect(current?.resource).toBe(newest)

  gate.reject(new Error('Superseded candidate failed'))
  await expect(stale).rejects.toThrow('Superseded candidate failed')
  expect((await host.acquire())?.resource).toBe(newest)
  expect(host.active?.resource).toBe(newest)
  expect(start).toHaveBeenCalledTimes(3)
  expect(newest.close).not.toHaveBeenCalled()

  await host.close()
  expect(newest.close).toHaveBeenCalledTimes(1)
})

test('facade reload exit invalidates an exited worker before the next acquire', async () => {
  const start = vi.fn(async () => resource())
  const host = new DevelopmentHost(start)
  const first = await host.acquire()
  expect(first).toBeDefined()
  expect(invalidateDevelopmentHostAfterFacadeReload(76, 76, () => host.invalidate())).toBe(true)
  expect(invalidateDevelopmentHostAfterFacadeReload(0, 76, () => host.invalidate())).toBe(false)
  const next = await host.acquire()
  expect(next?.resource).not.toBe(first?.resource)
  expect(start).toHaveBeenCalledTimes(2)
  await host.close()
})

test('invalidation during previous worker cleanup cannot return a superseded generation', async () => {
  const closing = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const first = resource(), second = resource(), latest = resource()
  first.close.mockImplementation(async () => {
    started.resolve()
    await closing.promise
  })
  const host = new DevelopmentHost(async revision => revision === 1 ? first : revision === 2 ? second : latest)
  await host.acquire()
  host.invalidate()
  const pending = host.acquire()
  await started.promise
  host.invalidate()
  closing.resolve()
  expect(await pending).toBeUndefined()
  expect((await host.acquire())?.resource).toBe(latest)
  expect(first.close).toHaveBeenCalledTimes(1)
  expect(second.close).toHaveBeenCalledTimes(1)
  expect(latest.close).not.toHaveBeenCalled()
  await host.close()
})

test('cancellation during the synchronous part of startup only rejects that waiter', async () => {
  const controller = new AbortController()
  const worker = resource()
  const start = vi.fn(async () => {
    controller.abort()
    return worker
  })
  const host = new DevelopmentHost(start)
  const cancelled = host.acquire(controller.signal)
  const survivor = host.acquire()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  expect((await survivor)?.resource).toBe(worker)
  expect(start).toHaveBeenCalledTimes(1)
  await host.close()
  expect(worker.close).toHaveBeenCalledTimes(1)
})

test('startup callbacks share the pending generation before the first await', async () => {
  const worker = resource()
  let nested: Promise<unknown> | undefined
  let starts = 0
  const host = new DevelopmentHost(async () => {
    if (++starts === 1) nested = host.acquire()
    return worker
  })
  const first = await host.acquire()
  expect(await nested).toBe(first)
  expect(starts).toBe(1)
  await host.close()
  expect(worker.close).toHaveBeenCalledTimes(1)
})

test('shutdown requested by startup waits for late candidate disposal', async () => {
  const worker = resource()
  const gate = Promise.withResolvers<void>()
  const closed = vi.fn()
  const host = new DevelopmentHost(async () => {
    void host.close().then(closed)
    await gate.promise
    return worker
  })
  const pending = host.acquire()
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(closed).not.toHaveBeenCalled()
  gate.resolve()
  await host.close()
  expect(await pending).toBeUndefined()
  expect(worker.close).toHaveBeenCalledTimes(1)
  expect(closed).toHaveBeenCalledTimes(1)
})

test('resource cleanup observes the same shutdown promise', async () => {
  const worker = resource()
  const host = new DevelopmentHost(async () => worker)
  let nested: Promise<void> | undefined
  worker.close.mockImplementation(async () => { nested = host.close() })
  await host.acquire()
  const closing = host.close()
  await closing
  expect(nested).toBe(closing)
  expect(worker.close).toHaveBeenCalledTimes(1)
})
