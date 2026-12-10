import { describe, expect, test } from 'bun:test'
import { groupCalendarProjectionRequests } from './editorial-calendar-projection.js'

describe('editorial calendar document projection batches', () => {
  test('deduplicates within model and locale and bounds document query batches', () => {
    const requests = Array.from({ length: 205 }, (_, index) => ({ model: 'article', id: `doc-${index}`, locale: 'en' }))
    requests.push({ model: 'article', id: 'doc-0', locale: 'en' })
    requests.push({ model: 'article', id: 'doc-0', locale: 'pl' })
    const groups = groupCalendarProjectionRequests(requests)
    expect(groups).toHaveLength(2)
    expect(groups[0]?.model).toBe('article')
    expect(groups[0]?.locale).toBe('en')
    expect(groups[0]!.batches.map(batch => batch.length)).toEqual([100, 100, 5])
    expect(groups[1]).toMatchObject({ model: 'article', locale: 'pl' })
    expect(groups[1]?.batches[0]).toEqual(['doc-0'])
  })

  test('rejects invalid batch sizes', () => {
    expect(() => groupCalendarProjectionRequests([], 0)).toThrow(RangeError)
    expect(() => groupCalendarProjectionRequests([], 101)).toThrow(RangeError)
  })
})
