import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../application/app-services.js'

const text = (name) => ({ name, type: 'text' })
const fields = [
  text('title'),
  text('summary'),
  { name: 'meta', type: 'group', fields: [text('caption')] },
]
const compile = (admin, options = {}) =>
  compileAppSchema({ models: [{ id: 'records', localization: 'none', fields, admin, ...options }] })
    .models[0]
const invalid = expect.objectContaining({ code: 'INVALID_MODEL' })
const row = (...fields) => ({ type: 'row', fields })
const extension = (props) => ({
  type: 'extension',
  id: 'review',
  extension: 'editor.review',
  props,
})
const tabs = [
  { id: 'copy', label: 'Copy', fields: ['title', 'summary'] },
  { id: 'details', label: 'Details', fields: ['meta'] },
]

test('editor extension settings must survive JSON transport without dropping or rewriting values', () => {
  const policy = { limit: 2, enabled: true }
  const props = { rules: [policy, null, policy] }
  const config = compile({ layout: [row('title'), extension(props)] })
  policy.limit = 0
  const expected = { limit: 2, enabled: true }
  expect(JSON.parse(JSON.stringify(config.admin)).layout[1].props).toEqual({
    rules: [expected, null, expected],
  })
  const cyclic = {}
  cyclic.self = cyclic
  for (const bad of [
    { a: undefined },
    { x: 1n },
    { a: NaN },
    [Infinity],
    new Date(0),
    cyclic,
    { handler: () => true },
  ]) {
    expect.soft(() => compile({ layout: [extension(bad)] })).toThrow(invalid)
  }
})

test('layout compilation prevents ambiguous storage paths, duplicate assignments and structural columns', () => {
  const bad = [
    { tabs, layout: [row('title')] },
    { tabs: [tabs[0]] },
    { tabs: [tabs[0], { ...tabs[1], fields: ['title'] }] },
    { tabs: [tabs[0], { ...tabs[1], id: 'copy' }] },
    { tabs: [tabs[0], { ...tabs[1], fields: ['meta.caption'] }] },
    { layout: [row('meta', 'title')] },
    { layout: [row('title'), row('title')] },
    { layout: [{ ...row('title'), columns: 2 }] },
    { layout: [row('missing')] },
    { layout: [extension(null), { id: 'review', type: 'divider' }] },
    { columns: [{ field: 'meta' }] },
    { columns: [{ field: 'title', thumbnail: 'summary' }] },
    { columns: [{ field: 'title' }, { field: 'title' }] },
    { columns: [{ field: 'title', width: 'unknown' }] },
  ]
  for (const admin of bad) expect(() => compile(admin), JSON.stringify(admin)).toThrow(invalid)
  expect(() => compile({ columns: [{ field: 'title' }] }, { singleton: true })).toThrow(invalid)
  const columns = [
    { field: 'summary', width: 'compact', visible: false },
    { field: 'title', width: 'wide' },
  ]
  const compiled = compile({ tabs, columns })
  expect(compiled.admin).toMatchObject({ tabs, columns })
  expect(compiled.fields.map((field) => field.path)).toEqual(['title', 'summary', 'meta'])
})

test('fieldset and live output layouts never add stored fields or expose protected values', () => {
  const values = [...fields, { name: 'completion', type: 'percentage' }, { ...text('internal'), sensitive: true }]
  const preview = { type: 'preview', id: 'preview', label: 'Preview', field: 'title' }
  const layout = [
    { ...row('title', 'summary'), legend: 'Copy', collapsible: true },
    preview,
    { type: 'progress', id: 'progress', label: 'Complete', field: 'completion' },
    { type: 'statistic', id: 'score', label: 'Score', field: 'completion' },
    { type: 'badge', id: 'badge', label: 'Label', field: 'title' },
  ]
  const result = compile({ layout }, { fields: values })
  expect(result.fields.map(field => field.name)).toEqual(values.map(field => field.name))
  expect(result.admin.layout).toHaveLength(5)
  for (const bad of [{ ...preview, field: 'internal' }, { ...preview, field: 'meta' }, { ...preview, type: 'progress' },
    { ...preview, type: 'statistic' }, { ...preview, field: 'unknown' }, { ...row('title'), collapsible: true }]) {
    expect(() => compile({ layout: [bad] }, { fields: values })).toThrow(invalid)
  }
})

test('tabs accept independent aside rows and reject fields shared with a tab', () => {
  const layout = [{ ...row('summary'), aside: true }]
  const main = [{ ...tabs[0], fields: ['title'] }, tabs[1]]
  expect(compile({ tabs: main, layout }).admin).toMatchObject({ tabs: main, layout })
  expect(() => compile({ tabs, layout })).toThrow(invalid)
})
