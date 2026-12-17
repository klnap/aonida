import { afterEach, expect, test, vi } from 'vite-plus/test'
import { createSession } from './session.js'
import { createWorkspace } from './workspace-state.js'
afterEach(() => vi.unstubAllGlobals())

// Only the IndexedDB request boundary is simulated. Drive tabs in an explicit commit order.
function storage() {
  const rows = new Map()
  let abort = false
  function request(result) {
    const event = { result }
    queueMicrotask(() => event.onsuccess())
    return event
  }
  const close = vi.fn()
  vi.stubGlobal('indexedDB', {
    open: () =>
      request({
        close,
        transaction() {
          const tx = {
            objectStore: () => ({
              get: (key) => request(structuredClone(rows.get(key))),
              getAll: () => request(structuredClone([...rows.values()])),
              delete: (key) => rows.delete(key),
              put: (row) =>
                queueMicrotask(() => {
                  if (abort) {
                    tx.onabort()
                    return
                  }
                  rows.set(row.id, structuredClone(row))
                  tx.oncomplete()
                }),
            }),
          }
          return tx
        },
      }),
  })
  return {
    rows,
    close,
    fail: (value) => {
      abort = value
    },
  }
}

const id = crypto.randomUUID()
const draft = (querySource) => ({
  active: id,
  working: {
    [id]: { name: 'Draft', querySource, variablesSource: '{}', baseVersion: 2, updatedAt: 10 },
  },
})

test('a stale tab keeps unsaved work in memory without replacing another tab’s committed edit', async () => {
  storage()
  const a = createWorkspace('desk'),
    b = createWorkspace('desk')
  await a.save(draft('initial'))
  await b.load()
  expect(await a.save(draft('winner'))).toBe(true)
  expect(await b.save(draft('local'))).toBe(false)
  expect(b.available).toBe(false)
  expect(b.current().working[id].querySource).toBe('local')
  expect((await createWorkspace('desk').load()).working[id].querySource).toBe('winner')
  expect(await createWorkspace('other').load()).toEqual({})
})

test('an aborted write closes the database and retries against the last committed version', async () => {
  const db = storage()
  const workspace = createWorkspace('desk')
  await workspace.save(draft('saved'))
  db.fail(true)
  expect(await workspace.save(draft('pending'))).toBe(false)
  expect(db.close).toHaveBeenCalledTimes(2)
  expect(db.rows.get('desk').snapshot.working[id].querySource).toBe('saved')
  db.fail(false)
  expect(await workspace.save(workspace.current())).toBe(true)
  expect(workspace.available).toBe(true)
  expect((await createWorkspace('desk').load()).working[id].querySource).toBe('pending')
})

test('capacity pressure preserves recoverable tabs and reclaims only expired work', async () => {
  const { rows } = storage()
  for (let n = 0; n < 12; n++)
    expect(await createWorkspace(String(n)).save(draft('saved ' + n))).toBe(true)
  const next = createWorkspace('new')
  expect(await next.save(draft('new'))).toBe(false)
  expect(rows.size).toBe(12)
  rows.get('3').updatedAt = Date.now() - 15 * 86400000
  expect(await createWorkspace('3').load()).toEqual({})
  expect(await next.save(next.current())).toBe(true)
  expect(rows.has('3')).toBe(false)
  expect(rows.get('4').snapshot.working[id].querySource).toBe('saved 4')
})

test('an older client cannot overwrite an unreadable workspace from a newer schema', async () => {
  const { rows } = storage()
  const future = {
    id: 'desk',
    scope: 'desk',
    version: 2,
    updatedAt: Date.now(),
    snapshot: { futureDraft: 'keep' },
  }
  rows.set('desk', structuredClone(future))
  const older = createWorkspace('desk')
  expect(await older.load()).toEqual({})
  expect(older.available).toBe(false)
  expect(await older.save(draft('replacement'))).toBe(false)
  expect(rows.get('desk')).toEqual(future)
})

test('recovery normalizes draft identities and bounds cursor positions without carrying arbitrary saved data', async () => {
  storage()
  const snapshot = draft('saved')
  const unsaved = 'new:' + crypto.randomUUID()
  snapshot.working[unsaved] = {
    ...snapshot.working[id],
    queryId: id,
    baseVersion: -1,
    extra: 'discard',
  }
  snapshot.working.bad = snapshot.working[id]
  snapshot.positions = {
    [id + ':query']: { anchor: -2, head: 5.7, top: 60, left: 3 },
    [id + ':variables']: { anchor: NaN, head: 3, top: 0, left: 0 },
  }
  snapshot.layout = { sidebarWidth: 999, expandedGroups: ['articles', null], responseWrap: 'yes' }
  await createWorkspace('desk').save(snapshot)
  const loaded = await createWorkspace('desk').load()
  expect(Object.keys(loaded.working)).toEqual([id, unsaved])
  expect(loaded.working[id].queryId).toBe(id)
  expect(loaded.working[unsaved]).toMatchObject({ queryId: null, baseVersion: null })
  expect(loaded.working[unsaved]).not.toHaveProperty('extra')
  expect(loaded.positions).toEqual({ [id + ':query']: { anchor: 0, head: 5, top: 60, left: 3 } })
  expect(loaded.layout).toMatchObject({
    sidebarWidth: 384,
    expandedGroups: ['articles'],
    responseWrap: undefined,
  })
})

test('disposing during lock acquisition flushes only to a claimed replacement slot', async () => {
  const { rows } = storage()
  const inherited = crypto.randomUUID()
  const original = 'desk:' + inherited
  const owner = createWorkspace(original)
  expect(await owner.save(draft('owner'))).toBe(true)
  const pending = Promise.withResolvers()
  const released = Promise.withResolvers()
  const keys = new Map([['tbd-query-tab:desk', inherited]])
  vi.stubGlobal('sessionStorage', { getItem: key => keys.get(key), setItem: (key, id) => keys.set(key, id) })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('navigator', { locks: {
    async request(name, options, run) {
      await pending.promise
      if (name.endsWith(inherited)) return run(null)
      await run({ name })
      released.resolve(name)
    },
  } })
  const copy = createSession('desk')
  copy.update(draft('copy'), () => {})
  copy.dispose()
  pending.resolve()
  const lock = await released.promise
  const replacement = 'desk:' + keys.get('tbd-query-tab:desk')
  expect(lock).toBe('tbd-query-workspace:' + replacement)
  expect(rows.size).toBe(2)
  expect((await createWorkspace(original).load()).working[id].querySource).toBe('owner')
  expect((await createWorkspace(replacement).load()).working[id].querySource).toBe('copy')
})
