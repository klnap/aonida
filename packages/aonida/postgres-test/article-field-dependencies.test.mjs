import { expect, test } from 'vite-plus/test'
import { Model, array, generated, select, slug, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const model = 'article'
const scheduled = { field: 'editorialStatus', equals: 'scheduled' }
const article = Model({
  name: model,
  localization: 'none',
  lifecycle: { drafts: true, revisions: true },
  schema: {
    title: text(),
    permalink: slug({ source: 'title', required: false }),
    editorialStatus: select({ options: ['draft', 'scheduled'] }),
    publicationDate: text({ required: scheduled, dashboard: { condition: scheduled } }),
    category: select({ options: ['A', 'B'] }),
    topic: select({ dependsOn: ['category'], options: async ({ document }) =>
      document.category === 'A' ? ['arts'] : ['books'] }),
    contributors: array({ fields: { name: text() } }),
    heading: generated({ resultType: 'string', expression: { op: 'concat', values: [
      { op: 'field', path: 'title' }, { op: 'literal', value: ' / ', valueType: 'string' },
      { op: 'field', path: 'topic' },
    ] } }),
  },
})

test('Article saves recompute the heading and keep manual slugs, hidden dates and contributor identity', () =>
  customScenario([article], async ({ dashboard, services: { api } }) => {
    const first = await api.create({ model, data: {
      title: 'First', permalink: 'manual', editorialStatus: 'scheduled', publicationDate: '2027-01-02',
      category: 'A', topic: 'arts', contributors: [{ name: 'Ada' }, { name: 'Grace' }],
    } })
    expect(first.heading).toBe('First / arts')
    const key = { model, id: first.id }
    const update = data => api.update({ ...key, expectedVersion: first.version, data })
    await expect(update({ category: 'B' })).rejects.toMatchObject({ validation: { path: 'document.topic' } })
    const client = await dashboard()
    await expect(client.updateDocument(model, first.id, { expectedVersion: first.version,
      data: { category: 'B' } })).rejects.toMatchObject({ validation: { path: 'document.topic' } })
    const contributors = [...first.contributors].reverse()
    const saved = await update({ title: 'Second', editorialStatus: 'draft', category: 'B', topic: 'books', contributors })
    expect(await api.findById({ ...key, stage: 'draft' })).toMatchObject({
      version: saved.version, editorialStatus: 'draft', title: 'Second', heading: 'Second / books', permalink: 'manual',
      publicationDate: '2027-01-02', contributors,
    })
    const published = await api.publish({ ...key, expectedVersion: saved.version })
    expect(published).toMatchObject({ heading: 'Second / books', permalink: 'manual' })
    const edited = await client.updateDocument(model, first.id, {
      expectedVersion: published.version, data: { title: 'Third' },
    })
    expect(edited.document).toMatchObject({ heading: 'Third / books', permalink: 'manual' })
    expect(await api.findById({ ...key, stage: 'published' })).toMatchObject({ heading: 'Second / books' })
  }), 60000)
