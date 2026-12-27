import { expect, test } from 'vite-plus/test'
import { customScenario } from './testing/management.mjs'
import { Model, text, reference } from '../src/models/declarations.js'

const content = { public: true }
const readable = { ...content, sort: true, filter: ['equals', 'startsWith'] }
const model = 'sections'
const sections = Model({
  name: model,
  localization: 'document',
  lifecycle: { drafts: true, revisions: true },
  hierarchy: true,
  path: { mode: 'path' },
  content,
  schema: { title: text({ required: false, content: readable }), slug: text({ required: false, content: readable }) },
})
const stories = Model({
  name: 'stories',
  localization: 'document',
  lifecycle: { drafts: true, revisions: true },
  content,
  schema: {
    title: text({ required: false, content: readable }),
    section: reference(model, { required: false, inverse: 'features',
      content: { ...content, filter: ['equals', 'exists', 'in'] },
    }),
  },
})
test(
  'public traversal uses published paths, ordered descendants and only live owners in inverse subtrees',
  () =>
    customScenario([sections, stories], async ({ services: { hierarchy, api, content } }) => {
      const locale = 'en'
      async function node(slug, parentId = null, publish = true) {
        const item = await hierarchy.createChild({
          model,
          parentId,
          locale,
          data: { title: slug.toUpperCase(), slug },
        })
        if (publish)
          await api.publish({
            model,
            id: item.id,
            locale,
            expectedVersion: item.version,
            includeShared: true,
          })
        return item.id
      }
      const root = await node('guide')
      const first = await node('books', root)
      const leaf = await node('paper', first)
      const second = await node('music', root)
      await node('draft', root, false)
      const outside = await node('outside')
      const story = async (title, section, publish = true) => {
        const item = await api.create({ model: 'stories', locale, data: { title, section } })
        if (publish)
          await api.publish({
            model: 'stories',
            locale,
            id: item.id,
            expectedVersion: item.version,
            includeShared: true,
          })
        return item.id
      }
      const direct = await story('Root feature', root)
      const nested = await story('Books feature', leaf)
      await story('External', outside)
      await story('Draft', first, false)
      const byId = (id, select) =>
        content.query({ model, locale, id, select, operation: 'findById' })
      const path = await content.query({
        model,
        locale,
        operation: 'findOne',
        where: { path: { equals: '/guide/books/paper' } },
        select: {
          id: true,
          path: true,
          parent: { title: true, path: true },
          ancestors: { id: true },
          children: true,
        },
      })
      expect(path).toEqual({
        id: leaf,
        path: '/guide/books/paper',
        parent: { title: 'BOOKS', path: '/guide/books' },
        ancestors: [{ id: root }, { id: first }],
        children: [],
      })
      expect(
        await byId(root, {
          path: true,
          parent: true,
          children: true,
          descendants: true,
          features: { id: true },
        }),
      ).toEqual({
        path: '/guide',
        parent: null,
        children: [{ id: first }, { id: second }],
        descendants: [{ id: first }, { id: leaf }, { id: second }],
        features: [{ id: direct }],
      })
      expect(
        await byId(root, {
          descendants: { id: true, $where: { title: { startsWith: 'P' } }, $limit: 1 },
          features: { scope: 'subtree', id: true, $sort: 'title', $limit: 1 },
        }),
      ).toEqual({ descendants: [{ id: leaf }], features: [{ id: nested }] })
      for (const [section, ids] of [
        [{ equals: root }, [direct]],
        [{ in: [leaf, root] }, [direct, nested]],
        [{ subtree: { id: { equals: root } } }, [direct, nested]],
        [{ subtree: { id: { equals: first } } }, [nested]],
      ]) {
        const result = await content.query({
          model: 'stories',
          locale,
          operation: 'find',
          where: { section },
          select: { id: true },
        })
        expect(result.results.map((item) => item.id).sort()).toEqual(ids.sort())
      }
      expect(await content.query({ model, operation: 'count', locale: 'pl' })).toBe(0)
      const current = await api.findById({ model, locale, id: first })
      await api.update({
        model,
        id: first,
        locale,
        expectedVersion: current.version,
        data: { slug: 'revised' },
      })
      expect(await byId(leaf, { path: true })).toEqual({ path: '/guide/books/paper' })
    }),
  60000,
)
