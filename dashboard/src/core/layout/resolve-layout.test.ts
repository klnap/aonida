import { describe, expect, test } from 'bun:test'
import { parseLayoutPreference, resolveLayout, toLayoutPreference, validateLayoutDefinition } from './resolve-layout.js'
import type { LayoutDefinition, LayoutPreference } from './types.js'

const definition: LayoutDefinition = {
  id: 'content.articles.document',
  zones: [{ id: 'main' }, { id: 'aside' }],
  entries: [
    { id: 'fields', zone: 'main', required: true },
    { id: 'seo', zone: 'main', allowedZones: ['main', 'aside'], hideable: true },
    { id: 'history', zone: 'aside', allowedZones: ['aside', 'main'], hideable: true },
    { id: 'status', zone: 'aside' },
  ],
}
const ids = (layout: ReturnType<typeof resolveLayout>, zone: string) => layout.zones[zone]!.map(entry => entry.id)
const preference = (zones: Record<string, string[]>, hidden: string[] = []): LayoutPreference => ({ version: 1, zones, hidden })

describe('validateLayoutDefinition', () => {
  test('accepts a valid definition', () => expect(() => validateLayoutDefinition(definition)).not.toThrow())
  test('rejects duplicate entries', () => expect(() => validateLayoutDefinition({ ...definition, entries: [...definition.entries, definition.entries[0]!] })).toThrow('duplicate entry'))
  test('rejects an unknown default zone', () => expect(() => validateLayoutDefinition({ ...definition, entries: [{ id: 'x', zone: 'nowhere' }] })).toThrow('unknown or disallowed zone'))
  test('rejects required hideable entries', () => expect(() => validateLayoutDefinition({ ...definition, entries: [{ id: 'x', zone: 'main', required: true, hideable: true }] })).toThrow('both required and hideable'))
  test('rejects names derived from labels or indexes', () => expect(() => validateLayoutDefinition({ ...definition, entries: [{ id: 'My Entry', zone: 'main' }] })).toThrow('Invalid or duplicate entry'))
})

describe('resolveLayout', () => {
  test('uses the developer order without preferences', () => {
    const layout = resolveLayout(definition)
    expect(layout.source).toBe('developer')
    expect([ids(layout, 'main'), ids(layout, 'aside')]).toEqual([['fields', 'seo'], ['history', 'status']])
  })
  test('personal beats project beats developer', () => {
    const project = preference({ main: ['seo', 'fields'] })
    const personal = preference({ main: ['fields'], aside: ['status', 'history', 'seo'] })
    expect(ids(resolveLayout(definition, { project }), 'main')).toEqual(['seo', 'fields'])
    expect(resolveLayout(definition, { project }).source).toBe('project')
    expect(ids(resolveLayout(definition, { project, personal }), 'aside')).toEqual(['status', 'history', 'seo'])
    expect(resolveLayout(definition, { project, personal }).source).toBe('personal')
  })
  test('resetting the personal layer reveals the project default', () => {
    const project = preference({ main: ['seo', 'fields'] })
    expect(resolveLayout(definition, { project, personal: undefined }).source).toBe('project')
  })
  test('hides only hideable entries and never required ones', () => {
    const layout = resolveLayout(definition, { personal: preference({}, ['fields', 'seo', 'status']) })
    expect(layout.hidden.map(entry => entry.id)).toEqual(['seo'])
    expect(ids(layout, 'main')).toEqual(['fields'])
  })
  test('ignores moves into disallowed zones', () => {
    const layout = resolveLayout(definition, { personal: preference({ aside: ['fields', 'status'] }) })
    expect(ids(layout, 'main')).toContain('fields')
    expect(ids(layout, 'aside')).not.toContain('fields')
  })
  test('drops removed entries and places new entries in their developer zone', () => {
    const layout = resolveLayout(definition, { personal: preference({ main: ['removed', 'seo'], aside: ['history'] }) })
    expect(ids(layout, 'main')).toEqual(['seo', 'fields'])
    expect(ids(layout, 'aside')).toEqual(['history', 'status'])
  })
  test('ignores duplicate placements and keeps the first', () => {
    const layout = resolveLayout(definition, { personal: preference({ main: ['seo', 'fields'], aside: ['seo'] }) })
    expect(ids(layout, 'main')).toEqual(['seo', 'fields'])
    expect(ids(layout, 'aside')).toEqual(['history', 'status'])
  })
  test('is deterministic and idempotent through saved preferences', () => {
    const personal = preference({ main: ['seo', 'fields'], aside: ['status', 'history'] })
    const first = resolveLayout(definition, { personal })
    expect(resolveLayout(definition, { personal })).toEqual(first)
    expect(resolveLayout(definition, { personal: toLayoutPreference(first) })).toEqual(first)
  })
})

describe('parseLayoutPreference', () => {
  test('accepts well-formed data', () => expect(parseLayoutPreference({ version: 1, zones: { main: ['fields'] }, hidden: [] })).toBeDefined())
  test.each([null, 'x', { version: 2, zones: {}, hidden: [] }, { version: 1, zones: [], hidden: [] }, { version: 1, zones: { main: [1] }, hidden: [] }, { version: 1, zones: { Main: [] }, hidden: [] }, { version: 1, zones: {}, hidden: ['A B'] }])(
    'rejects %j', raw => expect(parseLayoutPreference(raw)).toBeUndefined())
})
