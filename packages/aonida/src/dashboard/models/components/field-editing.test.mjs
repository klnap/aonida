import { afterEach, expect, test, vi } from 'vite-plus/test'
import { FieldEditing, patchPaths } from './field-editing.js'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

test('closing during acquisition releases known fences immediately and late fences on arrival', async () => {
  const pending = Promise.withResolvers()
  const firstRelease = Promise.withResolvers()
  const released = []
  const lease = key => ({ mine: true, path: [key], key, fence: key, expiresAt: new Date(Date.now() + 60_000).toISOString() })
  const editing = new FieldEditing({ async coordinateDocument(_model, _id, input) {
    if (input.action === 'release') released.push(input.fences)
    if (input.fences.title && input.action === 'release') return firstRelease.promise
    if (input.paths[0]?.[0] === 'body') return pending.promise
    return { now: new Date().toISOString(), participants: [], leases: [lease('title')] }
  } }, 'posts', 'doc')
  await editing.proof([['title']])
  const acquiring = editing.proof([['body']])
  await Promise.resolve()
  const closed = editing.close()
  expect(released).toEqual([{ title: 'title' }])
  pending.resolve({ leases: [lease('body')] })
  await acquiring
  await Promise.resolve()
  expect(released).toEqual([{ title: 'title' }, { body: 'body' }])
  firstRelease.resolve({ leases: [] })
  await closed
})

test('no idle traffic, coalesced edits, visibility pause and fenced release', async () => {
  vi.useFakeTimers()
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', page)
  const calls = []
  const client = { async coordinateDocument(_model, _id, input) {
    calls.push(input.action)
    return { now: new Date().toISOString(), participants: [], leases: [{
      mine: true, path: ['title'], key: 'title', fence: 'first', expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }] }
  } }
  const editing = new FieldEditing(client, 'posts', 'doc')
  await vi.advanceTimersByTimeAsync(120_000)
  expect(calls).toEqual([])
  await Promise.all(Array.from({ length: 20 }, () => editing.proof([['title']])))
  expect(calls).toEqual(['acquire'])
  await vi.advanceTimersByTimeAsync(30_000)
  page.visibilityState = 'hidden'
  await vi.advanceTimersByTimeAsync(60_000)
  expect(calls).toEqual(['acquire', 'sync'])
  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(1)
  await editing.close()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(calls).toEqual(['acquire', 'sync', 'sync', 'release'])
})

test('groups use child paths, replacement fields stay indivisible', () => {
  expect(patchPaths([{ name: 'seo', type: 'group', fields: [{ name: 'title' }] },
    { name: 'body', type: 'richText' }, { name: 'rows', type: 'array' }],
  { seo: { title: 'Title' }, body: { children: [] }, rows: [{ id: 'x' }] }))
    .toEqual([['seo', 'title'], ['body'], ['rows']])
})

test('inactivity stops renewals and a failed resume never reacquires or returns a stale proof', async () => {
  vi.useFakeTimers()
  const calls = []
  let expired = false
  const editing = new FieldEditing({ async coordinateDocument(_model, _id, input) {
    calls.push(input.action)
    if (expired && input.action === 'sync') throw new Error('Ownership expired')
    return { now: new Date().toISOString(), participants: [], leases: [{
      mine: true, path: ['title'], key: 'title', fence: 'first', expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }] }
  } }, 'posts', 'doc')
  await editing.proof([['title']])
  await vi.advanceTimersByTimeAsync(90_000)
  await editing.proof([['title']], false)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(calls).toEqual(['acquire', 'sync', 'sync', 'sync'])
  expect(vi.getTimerCount()).toBe(0)
  expired = true
  await expect(editing.proof([['title']])).rejects.toThrow('Ownership expired')
  await expect(editing.proof([['title']])).rejects.toThrow('Ownership expired')
  expect(calls.slice(4)).toEqual(['sync'])
  await editing.close()
  expect(vi.getTimerCount()).toBe(0)
})

test('resuming a suspended edit checks the authoritative version even when the fence survives', async () => {
  vi.useFakeTimers()
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', page)
  const failure = vi.fn()
  const editing = new FieldEditing({ async coordinateDocument(_model, _id, input) {
    return { version: input.action === 'sync' ? 2 : 1, now: new Date().toISOString(), participants: [], leases: [{
      mine: true, path: ['title'], key: 'title', fence: 'first', expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }] }
  } }, 'posts', 'doc', undefined, undefined, failure, () => 1)
  await editing.proof([['title']])
  page.visibilityState = 'hidden'
  await vi.advanceTimersByTimeAsync(30_000)
  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(1)
  expect(failure).toHaveBeenCalledOnce()
  await expect(editing.proof([['title']])).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
  await editing.close()
})
