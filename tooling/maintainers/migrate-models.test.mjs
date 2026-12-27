import { test, expect } from 'vite-plus/test'
import ts from 'typescript'
import { migrate } from './migrate-models.mjs'

test('a static migration preserves names, comments, association metadata and aliases on a second pass', () => {
  const { source, review } = migrate(`
import { Model as M } from 'aonida'
import { text, reference as ref, group } from 'aonida/fields'
// Existing database mapping
export default M.singleton({ name: 'home', tableName: 'legacy_home',
  fields: {
    title: text({ required: false, defaultValue: 'Home' }),
    by: ref('author', { many: true, fields: { role: text() } }),
    seo: group({ fields: { label: text({ validate: z => z.min(3) }) } }),
  },
  indexes: [{ fields: ['title'] }],
})
`)
  expect(review).toHaveLength(1)
  for (const token of ['// Existing database mapping', "tableName: 'legacy_home'", 'M({ singleton: true,',
    'relationship as ref', "ref({ model: 'author',", 'multiple: true, schema:', 'group({ schema:',
    ".min(3)", "on: ['title']", ".optional()", "default: 'Home'"]) expect(source).toContain(token)
  expect(ts.createSourceFile('model.ts', source, ts.ScriptTarget.Latest).parseDiagnostics).toEqual([])
  expect(migrate(source)).toEqual({ source, review: [] })
})

test('dynamic options and timing changes require manual review', () => {
  const { review } = migrate(`
import { Model } from 'aonida'
import { slug, reference } from 'aonida/fields'
Model({ name: 'x', fields: { a: reference('x', options), slug: slug({ source: 'title' }) },
  lifecycle: { drafts: { autosave: { interval: 800 } } } })
`)
  expect(review).toHaveLength(3)
})
