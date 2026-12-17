import { afterEach, expect, test, vi } from 'vite-plus/test'
import {
  storeRecovery,
  listRecovery,
  activeRecoveryScopes,
  discardRecovery,
} from './draft-recovery.js'
afterEach(() => vi.unstubAllGlobals())

// Drive the IndexedDB event boundary deterministically, including aborts after a put.
function storage() {
  const rows = new Map()
  const indexes = new Set()
  const close = vi.fn()
  let quota = false,
    initialized = false
  const db = {
    close,
    createObjectStore(name, { keyPath }) {
      expect([name, keyPath]).toEqual(['drafts', 'id'])
      return {
        createIndex: (name, path) => {
          expect(name).toBe(path)
          indexes.add(name)
        },
      }
    },
    transaction(name, mode) {
      const snapshot = new Map(rows)
      let scanning = false
      function cursor(index) {
        scanning = true
        const request = {}
        const entries = [...snapshot.values()].sort((a, b) =>
          a[index] < b[index] ? -1 : a[index] > b[index] ? 1 : 0,
        )
        function advance() {
          const row = entries.shift()
          request.result = row
            ? { key: row[index], primaryKey: row.id, continue: () => queueMicrotask(advance) }
            : null
          request.onsuccess()
          if (!row && !tx.aborted) tx.oncomplete()
        }
        queueMicrotask(advance)
        return request
      }
      const tx = {
        abort() {
          tx.aborted = true
          tx.onabort()
        },
        objectStore() {
          return {
            index(key) {
              expect(indexes.has(key)).toBe(true)
              return {
                openKeyCursor: () => cursor(key),
                getAllKeys: (lower, count) => ({
                  result: [...rows.values()]
                    .filter((row) => row[key] >= lower)
                    .slice(0, count)
                    .map((row) => row.id),
                }),
                getAll: (value) => {
                  queueMicrotask(() => tx.oncomplete())
                  return { result: [...rows.values()].filter((row) => row[key] === value) }
                },
              }
            },
            put(record) {
              expect(mode).toBe('readwrite')
              if (quota) {
                tx.error = new DOMException('Full', 'QuotaExceededError')
                tx.abort()
                return
              }
              rows.set(record.id, record)
            },
            delete(id) {
              rows.delete(id)
              if (!scanning) queueMicrotask(() => tx.oncomplete())
              return {}
            },
          }
        },
      }
      return tx
    },
  }
  vi.stubGlobal('IDBKeyRange', { lowerBound: (value) => value })
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request = { result: db }
      queueMicrotask(() => {
        if (!initialized) request.onupgradeneeded()
        initialized = true
        request.onsuccess()
      })
      return request
    },
  })
  return {
    rows,
    close,
    quota: (value) => {
      quota = value
    },
  }
}
const change = { key: '[null,"title"]', field: { type: 'text' }, before: 'initial', after: 'draft' }
test('quota errors preserve prior edits, release the connection and allow retry without sensitive changes', async () => {
  const db = storage()
  await storeRecovery('one', 'editor', 1, [change])
  db.quota(true)
  await expect(
    storeRecovery('one', 'editor', 2, [{ ...change, after: 'next' }]),
  ).rejects.toMatchObject({ name: 'QuotaExceededError' })
  expect(db.close).toHaveBeenCalledTimes(2)
  expect(await listRecovery('editor')).toMatchObject([
    { version: 1, entries: [{ after: 'draft' }] },
  ])
  db.quota(false)
  expect(
    await storeRecovery('one', 'editor', 2, [
      { ...change, after: 'next' },
      { ...change, redacted: true, after: 'private' },
    ]),
  ).toBe(false)
  expect(await listRecovery('editor')).toMatchObject([{ version: 2, entries: [{ after: 'next' }] }])
  expect(await storeRecovery('one', 'editor', 2, [])).toBe(true)
  expect(await listRecovery('editor')).toEqual([])
})

test('scope scans omit expired and foreign drafts, and storage saturation allows replacing an existing entry', async () => {
  const { rows } = storage()
  const now = Date.now()
  for (let n = 0; n < 50; n++)
    rows.set(String(n), {
      id: String(n),
      scope: n === 0 ? 'expired' : n === 1 ? 'mine' : 'other',
      updated: n === 0 ? 0 : now - n,
    })
  expect(await activeRecoveryScopes(new Set(['expired', 'mine', 'unknown']))).toEqual(
    new Set(['mine']),
  )
  expect(await storeRecovery('new', 'mine', 1, [change])).toBe(true)
  expect(rows.has('0')).toBe(false)
  expect((await listRecovery('mine')).map((record) => record.id)).toEqual(['new', '1'])
  await expect(storeRecovery('overflow', 'mine', 1, [change])).rejects.toThrow(/full/)
  expect(rows.has('overflow')).toBe(false)
  await storeRecovery('new', 'mine', 2, [change])
  expect(rows.get('new').version).toBe(2)
  await discardRecovery('1')
  expect(await storeRecovery('overflow', 'mine', 1, [change])).toBe(true)
})

test('unavailable browser storage surfaces a failure instead of reporting a saved draft', async () => {
  vi.stubGlobal('indexedDB', {
    open() {
      const request = { error: new DOMException('Blocked', 'SecurityError') }
      queueMicrotask(() => request.onerror())
      return request
    },
  })
  await expect(storeRecovery('key', 'editor', 1, [change])).rejects.toMatchObject({
    name: 'SecurityError',
  })
})
