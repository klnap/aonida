import { afterEach, expect, test, vi } from 'vite-plus/test'
import { applyFieldPatch, FieldEditing, omitFieldPaths, patchPaths, pendingAfterFieldDiscard } from './field-editing.js'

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

test('filtering one locked group field preserves sibling patches and acknowledged values', () => {
  const fields = [
    { name: 'seo', type: 'group', fields: [{ name: 'title', type: 'text' }, { name: 'canonical', type: 'url' }] },
    { name: 'slug', type: 'text' },
    { name: 'rows', type: 'array' },
  ]
  const before = { seo: { title: 'old title', canonical: 'old url' }, slug: 'old slug', rows: [{ id: 'one' }] }
  const patch = { seo: { title: 'new title', canonical: 'new url' }, slug: 'new slug', rows: [{ id: 'two' }] }
  const writable = omitFieldPaths(fields, patch, [['seo', 'title']])
  expect(writable).toEqual({ seo: { canonical: 'new url' }, slug: 'new slug', rows: [{ id: 'two' }] })
  expect(applyFieldPatch(fields, before, writable)).toEqual({
    seo: { title: 'old title', canonical: 'new url' }, slug: 'new slug', rows: [{ id: 'two' }],
  })
})

test('discarding one lost field keeps sibling edits in the queued snapshot', () => {
  const current = { translations: { l0: { title: 'acknowledged', slug: 'new slug' } } }
  const pending = { translations: { l0: { title: 'lost local title', slug: 'new slug' } } }
  const retained = pendingAfterFieldDiscard(pending, current)
  expect(retained).toEqual(current)
  expect(retained).not.toBe(current)
  expect(pendingAfterFieldDiscard('latest', current)).toBe('latest')
  expect(pendingAfterFieldDiscard(undefined, current)).toBeUndefined()
})

test('a contended path preserves its local failure without blocking a sibling field', async () => {
  const calls = []
  const failures = []
  let titleBusy = true
  const editing = new FieldEditing({ async coordinateDocument(_model, _id, input) {
    calls.push(input.paths)
    if (titleBusy && input.action === 'acquire' && input.paths.some(path => path[0] === 'title')) {
      throw Object.assign(new Error('Field is occupied.'), { code: 'REFERENCE_BUSY' })
    }
    const requested = [...input.paths, ...Object.keys(input.fences ?? {}).map(key => JSON.parse(key))]
    const allPaths = [...new Map(requested.map(path => [JSON.stringify(path), path])).values()]
    return { now: new Date().toISOString(), participants: [], leases: allPaths.map(path => ({
      mine: true, path, key: JSON.stringify(path), fence: `fence:${path.join('.')}`,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })) }
  } }, 'posts', 'doc', undefined, undefined, error => failures.push(error))

  await expect(editing.proof([['title'], ['slug']], true)).rejects.toMatchObject({
    name: 'FieldEditOwnershipError', paths: [['title']],
  })
  await expect(editing.proof([['slug']], true)).resolves.toMatchObject({ paths: [['slug']] })
  expect(failures[0].paths).toEqual([['title']])
  expect(calls.map(paths => paths.map(path => path.join('.')))).toEqual([['title'], ['slug']])
  titleBusy = false
  await expect(editing.reacquire([['title']])).resolves.toMatchObject({ paths: [['title']] })
  await editing.close()
})

test('a conflicted save verifies stale fences and isolates the lost field from a sibling', async () => {
  const calls = []
  let titleHeld = true
  const client = { async coordinateDocument(_model, _id, input) {
    calls.push(input.action)
    const requested = [...input.paths, ...Object.keys(input.fences ?? {}).map(key => JSON.parse(key))]
    const paths = [...new Map(requested.map(path => [JSON.stringify(path), path])).values()]
      .filter(path => titleHeld || path[0] !== 'title')
    return { now: new Date().toISOString(), participants: [], leases: paths.map(path => ({
      mine: true, path, key: JSON.stringify(path), fence: `fence:${path.join('.')}`,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })) }
  } }
  const failures = []
  const editing = new FieldEditing(client, 'posts', 'doc', undefined, undefined, error => failures.push(error))
  await editing.proof([['title'], ['slug']])
  titleHeld = false
  await expect(editing.verify([['title']])).rejects.toMatchObject({
    name: 'FieldEditOwnershipError', paths: [['title']],
  })
  expect(failures[0].paths).toEqual([['title']])
  await expect(editing.proof([['title']])).rejects.toMatchObject({ name: 'FieldEditOwnershipError' })
  await expect(editing.proof([['slug']])).resolves.toMatchObject({ paths: [['slug']] })
  expect(calls).toEqual(['acquire', 'acquire', 'sync'])
  await editing.close()
})

test('a background renewal rejects a field taken over before its lease refresh', async () => {
  vi.useFakeTimers()
  const calls = []
  const failures = []
  let owner = 'first'
  const editing = new FieldEditing({ async coordinateDocument(_model, _id, input) {
    calls.push(input.action)
    return { now: new Date().toISOString(), participants: [], leases: [{
      mine: owner === 'first', path: ['title'], key: 'title', ...(owner === 'first' ? { fence: 'first' } : {}),
      ...(owner === 'other' ? { holder: { id: 'other', name: 'Other editor' } } : {}),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }] }
  } }, 'posts', 'doc', undefined, undefined, error => failures.push(error))
  await editing.proof([['title']])
  owner = 'other'
  await vi.advanceTimersByTimeAsync(30_000)
  expect(calls).toEqual(['acquire', 'sync'])
  await expect(editing.proof([['title']])).rejects.toMatchObject({ name: 'FieldEditOwnershipError', paths: [['title']] })
  expect(failures[0].paths).toEqual([['title']])
  expect(calls).toEqual(['acquire', 'sync'])
  await editing.close()
  expect(vi.getTimerCount()).toBe(0)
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
  await expect(editing.proof([['title']])).rejects.toMatchObject({ name: 'FieldEditOwnershipError', cause: { message: 'Ownership expired' } })
  await expect(editing.proof([['title']])).rejects.toMatchObject({ name: 'FieldEditOwnershipError', cause: { message: 'Ownership expired' } })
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
  await expect(editing.proof([['title']])).rejects.toMatchObject({
    name: 'FieldEditOwnershipError', cause: { code: 'CONCURRENCY_CONFLICT' },
  })
  await editing.close()
})
