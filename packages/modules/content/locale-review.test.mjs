import { expect, test, vi } from 'vite-plus/test'
import { createContentSearch } from './search.js'
import {
  hasLocalizedContent,
  localizedFields,
  localizationReadiness,
  overlayFields,
  sourceBaseline,
  translationCoverage,
  stableFieldPath,
} from './localization.js'

const field = (name, options = {}) => ({
  name,
  path: name,
  type: 'text',
  dataType: 'string',
  trackChanges: true,
  localized: true,
  ...options,
})
const title = field('title', { path: 'meta.title', required: true })
const code = field('code', { path: 'meta.code', localized: false, required: true })
const meta = field('meta', { type: 'group', fields: [title, code] })
const rows = field('rows', {
  type: 'array',
  fields: [field('caption'), field('enabled', { type: 'checkbox', dataType: 'boolean' })],
})
const blocks = field('sections', {
  type: 'blocks',
  blocks: [
    { id: 'quote', fields: [field('body')] },
    { id: 'private', fields: [field('internal', { trackChanges: false })] },
  ],
})

test('localized overlays cannot replace shared fields and readiness identifies the missing scope', () => {
  const shared = { meta: { code: 'A', title: 'Wrong locale' }, ignored: 'value' }
  const localized = { meta: { title: 'Title', code: 'Untrusted' } }
  const data = overlayFields(shared, localized, [meta])
  expect(data).toEqual({ meta: { code: 'A', title: 'Title' } })
  expect(shared.meta.title).toBe('Wrong locale')
  const options = { documentId: 'first', locale: 'en', scope: 'localized' }
  expect(localizationReadiness([meta], data, options)).toEqual({
    required: 1,
    complete: 1,
    issues: [],
  })
  const missing = overlayFields(shared, {}, [meta])
  expect(hasLocalizedContent([meta], missing)).toBe(false)
  expect(localizationReadiness([meta], missing, options)).toMatchObject({
    required: 1,
    complete: 0,
    issues: [{ code: 'REQUIRED_FIELD', locale: 'en', field: 'meta.title', scope: 'localized' }],
  })
  expect(localizationReadiness([meta], missing, { scope: 'shared', documentId: 'first' })).toEqual({
    required: 1,
    complete: 1,
    issues: [],
  })
  expect(localizationReadiness([meta], { meta: { title: 123 } }, options).issues).toMatchObject([
    { field: 'meta.title', code: 'INVALID_FIELD' },
  ])
})

test('row identity survives reorder while empty structure and hidden nested values cannot enter review', () => {
  expect(
    localizedFields([meta, rows, blocks, field('auto', { type: 'generated' })], true).map(
      (item) => item.path,
    ),
  ).toEqual(['meta.title', 'rows'])
  const empty = {
    rows: [{ id: 'first', caption: ' ' }],
    sections: [{ id: 'quote-row', type: 'quote', body: '' }],
  }
  expect(hasLocalizedContent([rows, blocks], empty)).toBe(false)
  expect(hasLocalizedContent([rows], { rows: [{ id: 'r', enabled: false }] })).toBe(true)
  const nested = { sections: [{ id: 'a' }, { id: 'b', rows: [{ id: 'r' }] }] }
  expect(stableFieldPath(nested, 'sections[1].rows[0].caption')).toBe('sections[b].rows[r].caption')
  nested.sections.reverse()
  expect(stableFieldPath(nested, 'sections[b].rows[r].caption')).toBe('sections[b].rows[r].caption')
  expect(stableFieldPath(nested, 'sections[b].rows[9].caption')).toBe('sections[b].rows')
})

test('translation baselines ignore regenerated editor identities but preserve ordering, formatting and content', () => {
  const list = [
    { id: 'a', caption: 'A' },
    { id: 'b', caption: 'B' },
  ]
  const hash = sourceBaseline(rows, list)
  expect(hash).toMatch(/^[a-f0-9]{64}$/)
  expect(
    sourceBaseline(
      rows,
      list.map(({ caption }) => ({ caption, id: crypto.randomUUID() })),
    ),
  ).toBe(hash)
  expect(sourceBaseline(rows, list.toReversed())).not.toBe(hash)
  const rich = field('body', { type: 'richText' })
  const document = (id, level) => ({
    type: 'doc',
    content: [
      { type: 'heading', attrs: { id, level }, content: [{ type: 'text', text: 'Headline' }] },
    ],
  })
  const baseline = sourceBaseline(rich, document('a', 1))
  expect(baseline).toBeTruthy()
  expect(sourceBaseline(rich, document('b', 1))).toBe(baseline)
  expect(sourceBaseline(rich, document('a', 2))).not.toBe(baseline)
  expect(sourceBaseline(title, '   ')).toBeUndefined()
})

const article = {
  id: 'article',
  publishing: true,
  localization: 'field',
  adminSearch: { fields: [{ path: 'title' }, { path: 'author' }] },
}
const assets = {
  id: 'assets',
  publishing: false,
  upload: true,
  localization: 'none',
  adminSearch: { fields: [], filename: true },
}
const registry = {
  read: async () => ({
    initialized: true,
    defaultLocale: 'en',
    locales: [{ code: 'pl' }, { code: 'en' }],
    modelLocaleSelections: [{ model: 'article', locales: ['pl'] }],
  }),
}
const schema = { models: [article, assets] }
const visibility = {
  grants: [
    { model: 'article', ids: ['one'], fields: ['title', 'private'] },
    { model: 'assets', ids: 'all', fields: ['@filename'] },
  ],
}
const input = { query: '  Żółć  ', stage: 'draft', visibility }

test('search intersects registered locales, model policies, field grants and publication scope before executing', async () => {
  const execute = vi.fn(async () => ({ results: [], pagination: { mode: 'page', nav: { has: { prev: false, next: false } } } }))
  const search = createContentSearch(schema, execute, registry)
  await search(input)
  expect(execute).toHaveBeenLastCalledWith(
    expect.objectContaining({
      query: 'Żółć',
      locales: [],
      grants: [{ model: 'assets', ids: 'all', matchIdentity: false, fields: ['@filename'] }],
    }),
  )
  await search({ ...input, allLocales: true, stage: 'published' })
  expect(execute).toHaveBeenLastCalledWith(
    expect.objectContaining({
      modelLocales: { article: ['pl'] },
      locales: ['pl'],
      grants: [{ model: 'article', ids: ['one'], matchIdentity: false, fields: ['title'] }],
    }),
  )
  const scoped = { ...input, scope: { model: 'article' } }
  await expect(search(scoped)).rejects.toMatchObject({ code: 'INVALID_LOCALIZATION' })
  await expect(search({ ...scoped, locale: 'en' })).rejects.toMatchObject({
    code: 'INVALID_LOCALIZATION',
  })
  await expect(search({ ...scoped, locale: 'fr' })).rejects.toMatchObject({
    code: 'INVALID_LOCALIZATION',
  })
  await expect(search({ ...scoped, visibility: { grants: [] } })).rejects.toMatchObject({
    code: 'QUERY_VALIDATION_ERROR',
  })
  expect(execute).toHaveBeenCalledTimes(2)
})

test('search rejects excessive scopes and invalid queries without running a partial query', async () => {
  const execute = vi.fn()
  const search = createContentSearch(schema, execute, registry)
  for (const change of [
    { query: 'x '.repeat(17) },
    { query: 'a\0b' },
    { stage: 'all' },
    { limit: 51 },
    { scope: {} },
  ])
    await expect(search({ ...input, ...change })).rejects.toMatchObject({
      code: 'QUERY_VALIDATION_ERROR',
    })
  for (const change of [
    { query: '---' },
    { visibility: { grants: [] } },
    { visibility: { grants: [{ model: 'assets', ids: [], fields: ['@filename'] }] } },
  ])
    expect(await search({ ...input, ...change })).toMatchObject({ results: [], pagination: { mode: 'page', nav: { has: { prev: false, next: false } } } })
  const ids = Array.from({ length: 2049 }, (_, i) => 'item-' + i)
  await expect(
    search({ ...input, visibility: { grants: [{ model: 'assets', ids, fields: ['@filename'] }] } }),
  ).rejects.toMatchObject({ code: 'SEARCH_INCOMPLETE' })
  expect(execute).not.toHaveBeenCalled()
  await expect(createContentSearch(schema, undefined, registry)(input)).rejects.toMatchObject({
    code: 'SEARCH_UNAVAILABLE',
  })
})

test('coverage counts exact, active units and separates review freshness from completeness', () => {
  const hidden = field('hidden', { required: true, admin: { condition: { field: 'enabled', equals: true } } })
  const fields = [meta, rows, blocks, hidden, field('empty'), field('optional'), field('private', { encrypted: true })]
  const data = { meta: { code: 'shared', title: '' }, rows: [{ caption: 'Item' }], private: 'secret', optional: null }
  const sources = new Map([['optional', 'source']])
  expect(translationCoverage(fields, data, sources, { rows: { status: 'review-needed' } })).toEqual({
    applicable: 3, translated: 1, outdated: 1, reviewed: 0, unreviewed: 0,
  })
  expect(translationCoverage(fields, { ...data, enabled: true, rows: [] }, sources, {}).applicable).toBe(3)
})
