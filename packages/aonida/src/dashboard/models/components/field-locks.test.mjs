import { expect, test } from 'vite-plus/test'
import { fieldLockKey, leasesForIdentity } from './field-locks.js'

test('locale and grouped field paths use the server coordination key', () => {
  expect(fieldLockKey('pl', ['seo', 'title'])).toBe(JSON.stringify(['pl', 'seo.title']))
  expect(fieldLockKey(undefined, 'title')).toBe(JSON.stringify([null, 'title']))
})

test('lease labels are hidden immediately when the editing identity changes', () => {
  const previousIdentity = {}
  const nextIdentity = {}
  const previousLeases = new Map([['title', { mine: false, owner: 'Previous editor' }]])
  const snapshot = { identity: previousIdentity, leases: previousLeases }

  expect(leasesForIdentity(snapshot, previousIdentity)).toBe(previousLeases)
  expect(leasesForIdentity(snapshot, nextIdentity).size).toBe(0)
})
