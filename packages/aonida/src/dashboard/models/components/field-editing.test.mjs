import { afterEach, expect, test, vi } from 'vite-plus/test'
import { FieldEditing, patchPaths } from './field-editing.js'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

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
