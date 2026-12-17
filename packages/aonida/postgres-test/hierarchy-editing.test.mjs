import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

test(
  'localized category edits survive rejected merges and require a reference tree when drafts diverge',
  () =>
    scenario(async ({ dashboard }) => {
      const client = await dashboard()
      const model = 'categories'
      const create = async (slug) =>
        (
          await client.createDocument(model, {
            locale: 'en',
            data: { name: slug, identifier: slug, slug },
          })
        ).document.id
      const parent = await create('tools'),
        child = await create('saws')
      const read = (locale, stage = 'draft') => client.hierarchy(model, { locale, stage })
      const initial = await read('en')
      expect(initial.mode).toBe('global')
      const split = await client.setHierarchyMode(model, {
        mode: 'per-locale',
        expectedVersion: initial.version,
        locale: 'en',
      })
      const move = {
        locale: 'pl',
        expectedVersion: split.version,
        placements: [
          { id: parent, parentId: null, rank: 0 },
          { id: child, parentId: parent, rank: 0 },
        ],
      }
      const moved = await client.saveHierarchy(model, move)
      const parentOf = (tree) => tree.nodes.find((node) => node.id === child).parentId
      expect(parentOf(moved)).toBe(parent)
      expect(parentOf(await read('en'))).toBeNull()
      expect((await read('pl', 'published')).nodes).toEqual([])
      await expect(client.saveHierarchy(model, move)).rejects.toMatchObject({ status: 409 })
      const merge = (referenceLocale) =>
        client.setHierarchyMode(model, {
          expectedVersion: moved.version,
          mode: 'global',
          locale: 'en',
          referenceLocale,
        })
      await expect(merge()).rejects.toMatchObject({ status: 409 })
      await expect(merge('xx')).rejects.toMatchObject({ status: 400 })
      expect(await read('pl')).toEqual(moved)
      const global = await merge('pl')
      expect(global.mode).toBe('global')
      expect(parentOf(await read('en'))).toBe(parent)
      expect(parentOf(await read('pl'))).toBe(parent)
      expect(
        (
          await client.setHierarchyMode(model, {
            expectedVersion: global.version,
            mode: 'global',
            locale: 'en',
          })
        ).version,
      ).toBe(global.version)
    }),
  30000,
)
