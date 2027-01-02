import { expect, test } from 'vite-plus/test'
import { integrityScanLimit } from '../integrity.js'
import { releaseGraphAllows, releaseReferenceBlocker, withValidatedReleaseGraph } from './release-graph.js'

const scope = (id: string, locale = 'pl') => ({ model: 'pages', id, locale })
const link = (id: string, locale = 'pl') => ({ ...scope(id, locale), path: 'body.link', kind: 'relationship' as const })
const page = (id: string, ...references: ReturnType<typeof link>[]) => ({ ...scope(id), references })
const publish = (source: ReturnType<typeof page>) => ({ action: 'publish' as const, source })
const withdraw = (id: string) => ({ action: 'withdraw' as const, source: scope(id) })
const empty = { complete: true, sources: [] }

test('a release can introduce mutually dependent pages in either order, but cannot borrow another locale', () => {
  const a = publish(page('a', link('b')))
  const b = publish(page('b', link('a')))
  expect(releaseReferenceBlocker(empty, [a, b])).toBeUndefined()
  expect(releaseReferenceBlocker(empty, [b, a])).toBeUndefined()
  expect(releaseReferenceBlocker(empty, [a])).toBe('missing-target')
  const legacy = { ...link('missing'), weak: true }
  expect(releaseReferenceBlocker(empty, [publish(page('a', legacy))])).toBe('missing-target')
  expect(releaseReferenceBlocker(empty, [a, publish(page('b', link('a', 'en')))])).toBe('missing-target')
})

test('an unchanged external source blocks withdrawal until its final reference is removed', () => {
  const current = { complete: true, sources: [page('a', link('b')), page('b')] }
  const removal = publish(page('a'))
  expect(releaseReferenceBlocker(current, [withdraw('b')])).toBe('missing-target')
  expect(releaseReferenceBlocker(current, [removal, withdraw('b')])).toBeUndefined()
  expect(releaseReferenceBlocker(current, [withdraw('b'), removal])).toBeUndefined()
  expect(releaseReferenceBlocker(current, [withdraw('a'), withdraw('b')])).toBeUndefined()
  expect(current.sources[0]?.references).toEqual([link('b')])
})

test('ambiguous, incomplete and oversized graphs cannot pass', () => {
  expect(releaseReferenceBlocker(empty, [withdraw('a'), publish(page('a'))])).toBe('duplicate')
  expect(releaseReferenceBlocker({ ...empty, complete: false }, [])).toBe('incomplete')
  const oversized = page('a', ...Array.from({ length: integrityScanLimit + 1 }, () => link('a')))
  expect(releaseReferenceBlocker(empty, [publish(oversized)])).toBe('incomplete')
})

test('validated lifecycle bypass is limited to the exact transaction and reviewed operation scope', () => {
  const transaction = {}
  const context = withValidatedReleaseGraph({}, transaction, [{ model: 'pages', id: 'a', locale: 'pl', operation: 'publish' }])
  expect(releaseGraphAllows(context, transaction, { model: 'pages', id: 'a', locale: 'pl', operation: 'publish' })).toBe(true)
  expect(releaseGraphAllows(context, {}, { model: 'pages', id: 'a', locale: 'pl', operation: 'publish' })).toBe(false)
  expect(releaseGraphAllows(context, transaction, { model: 'pages', id: 'b', locale: 'pl', operation: 'publish' })).toBe(false)
  expect(releaseGraphAllows(context, transaction, { model: 'pages', id: 'a', locale: 'en', operation: 'publish' })).toBe(false)
  expect(releaseGraphAllows(context, transaction, { model: 'pages', id: 'a', locale: 'pl', operation: 'unpublish' })).toBe(false)
})
