import { describe, expect, test } from 'bun:test'
import { changedWords, revisionChanges } from './revision-comparison.js'
import type { DashboardField, DashboardModel } from '@aonida/backend/dashboard-contract'

const field = (name: string, type = 'text', options: Partial<DashboardField> = {}): DashboardField => ({
  name, path: name, type, dataType: type, localized: false, required: false, ...options,
})

function model(fields: readonly DashboardField[], localization: DashboardModel['localization'] = 'none'): DashboardModel {
  return { id: 'article', label: 'Article', singleton: false, localization, publishing: true, fields }
}

describe('revision comparison projection', () => {
  test('omits identical revisions by default and includes populated unchanged fields on request', () => {
    const schema = model([field('title')])
    expect(revisionChanges(schema, { title: 'Same' }, { title: 'Same' }, [{ key: '' }])).toEqual([])
    expect(revisionChanges(schema, { title: 'Same' }, { title: 'Same' }, [{ key: '' }], false, true)).toHaveLength(1)
  })

  test('distinguishes added, removed, null, empty, false, zero, and exact numeric strings', () => {
    const schema = model([
      field('added'), field('removed'), field('nullable'), field('text'), field('enabled', 'checkbox'),
      field('count', 'number'), field('amount', 'decimal'),
    ])
    const changes = revisionChanges(schema,
      { removed: 'old', nullable: null, text: '', enabled: false, count: 0, amount: '9007199254740993.0001' },
      { added: 'new', nullable: '', text: null, enabled: true, count: 1, amount: '9007199254740993.0002' },
      [{ key: '' }])
    expect(changes.map(item => item.field.name)).toEqual(['added', 'removed', 'nullable', 'text', 'enabled', 'count', 'amount'])
    expect(changes[0]?.before).toBeUndefined()
    expect(changes[1]?.after).toBeUndefined()
    expect(changes[2]?.before).toBeNull()
    expect(changes[3]?.before).toBe('')
    expect(changes[4]?.before).toBe(false)
    expect(changes[5]?.before).toBe(0)
    expect(changes[6]?.before).toBe('9007199254740993.0001')
  })

  test('compares localized and shared fields in their own scopes', () => {
    const schema = model([field('heading', 'text', { localized: true }), field('slug')], 'document')
    const before = { shared: { slug: 'first' }, translations: { l0: { heading: 'Hello' } } }
    const after = { shared: { slug: 'first' }, translations: { l0: { heading: 'Hallo' } } }
    const changes = revisionChanges(schema, before, after, [{ key: 'shared', shared: true }, { key: 'translations.l0', locale: 'de' }])
    expect(changes).toHaveLength(1)
    expect(changes[0]?.scope.locale).toBe('de')
    expect(changes[0]?.field.name).toBe('heading')
  })

  test('keeps stable nested item identity and reports reordering separately', () => {
    const schema = model([field('items', 'array', { fields: [field('label')] })])
    const before = { items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] }
    const after = { items: [{ id: 'b', label: 'B' }, { id: 'a', label: 'A' }] }
    const changes = revisionChanges(schema, before, after, [{ key: '' }])
    expect(changes).toHaveLength(1)
    expect(changes[0]?.details.some(change => change.kind === 'moved')).toBe(true)
  })

  test('uses readable inline boundaries and falls back for exceptionally large text', () => {
    expect(changedWords('A quiet blue sky', 'A bright blue sky')).toEqual([
      { value: 'A ', kind: 'same' }, { value: 'quiet', kind: 'removed' }, { value: 'bright', kind: 'added' },
      { value: ' blue sky', kind: 'same' },
    ])
    const large = 'word '.repeat(501)
    expect(changedWords(large, `${large}tail`)).toBeUndefined()
  })

  test('does not crash when snapshots contain fields removed from the current schema', () => {
    const changes = revisionChanges(model([field('title')]), { title: 'Old', removedBySchema: { value: 1 } }, { title: 'New' }, [{ key: '' }])
    expect(changes.map(item => item.field.name)).toEqual(['title'])
  })
})
