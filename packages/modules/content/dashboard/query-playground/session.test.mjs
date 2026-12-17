import { afterEach, expect, test, vi } from 'vite-plus/test'
import { CONTENT_QUERY_LIMITS } from '@aonida/modules/browser'
import { createSession } from './session.js'

afterEach(() => vi.unstubAllGlobals())

function workspace(fetch) {
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('window', new EventTarget())
  const s = createSession('editor')
  s.applyVisibility({ fields: ['name', 'summary'] })
  return s
}
const query = '{"model":"articles"}'
test('a late response cannot restore results after the visible schema narrows', async () => {
  const late = Promise.withResolvers()
  const s = workspace(() => late.promise)
  const result = s.run('one', query, query, '{}')
  s.applyVisibility({ fields: ['name'] })
  late.resolve(Response.json({ summary: 'no longer visible' }))
  expect(await result).toBe('cancelled')
  expect(s.results.size).toBe(0)
  s.dispose()
})

test('superseded searches cannot replace newer results and disposal releases cached responses', async () => {
  const late = Promise.withResolvers()
  let signal
  const s = workspace((url, init) => {
    expect(url).toBe('/api/content/v1/query')
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      body: query,
    })
    if (!signal) {
      signal = init.signal
      return late.promise
    }
    return Response.json({ title: 'Łódź' })
  })
  const first = s.run('search', query, 'old', '{}')
  expect(await s.run('search', query, 'new', '{}')).toBe('done')
  expect(signal.aborted).toBe(true)
  late.resolve(Response.json({ title: 'Old' }))
  expect(await first).toBe('cancelled')
  s.applyVisibility({ fields: ['name', 'summary'] })
  expect(s.results.get('search')).toMatchObject({
    source: 'new',
    response: { title: 'Łódź' },
    sizeBytes: Buffer.byteLength('{"title":"Łódź"}'),
  })
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    await s.run(id, query, id, '{}')
    s.saveHistory(id, { source: id })
  }
  s.saveHistory('large', 'ż'.repeat(81000))
  expect([...s.histories.keys()]).toEqual(['b', 'c', 'd', 'e'])
  expect([...s.results.keys()]).toEqual(['b', 'c', 'd', 'e'])
  s.applyVisibility({ fields: [] })
  expect(s.results.size).toBe(0)
  s.dispose()
  expect(s.histories.size).toBe(0)
})

test('successful draft data, invalid encoding and oversized bodies are discarded but ordinary denials remain inspectable', async () => {
  let response
  const s = workspace(() => response)
  for (const draft of [{ draft: true }, { queries: { one: { draft: true } } }]) {
    response = Response.json({ title: 'private' })
    await expect(s.run('test', JSON.stringify(draft), '', '')).rejects.toThrow('authorization')
  }
  response = new Response(new Uint8Array([0xff]))
  await expect(s.run('test', query, '', '')).rejects.toThrow()
  response = new Response(new Uint8Array(CONTENT_QUERY_LIMITS.responseBytes + 1))
  await expect(s.run('test', query, '', '')).rejects.toThrow('limit')
  expect(s.results.size).toBe(0)
  response = Response.json({ code: 'DENIED' }, { status: 403 })
  await s.run('test', '{"draft":true}', '', '')
  expect(s.results.get('test')).toMatchObject({ status: 403, response: { code: 'DENIED' } })
  s.dispose()
})

test('latest preset write owns pending state and failed local persistence guards unsaved work', async () => {
  const s = workspace(() => {
    throw Error('unexpected query')
  })
  const earlier = Promise.withResolvers(),
    latest = Promise.withResolvers()
  s.trackPresetWrite(earlier.promise)
  s.trackPresetWrite(latest.promise)
  earlier.resolve()
  await earlier.promise
  expect(s.hasPendingPresetWrite).toBe(true)
  latest.reject(Error('conflict'))
  await s.waitForPresetWrites()
  expect(s.hasPendingPresetWrite).toBe(false)
  const draft = {
    working: {
      one: {
        queryId: null,
        name: 'Local',
        querySource: query,
        variablesSource: '{}',
        baseVersion: null,
        updatedAt: Date.now(),
      },
    },
  }
  s.update(draft, () => {})
  expect(await s.flush()).toBe(false)
  expect(await s.load()).toEqual(draft)
  const unload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  expect(unload()).toBe(false)
  s.dispose()
  expect(unload()).toBe(true)
})
