import { expect, test } from 'vite-plus/test'
import { Model, text, reference } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const model = 'topics'
const topics = Model({
  name: model,
  hierarchy: true,
  localization: 'document',
  lifecycle: { drafts: true, revisions: true },
  schema: { title: text({ required: false }) },
})
const articles = Model({
  name: 'stories',
  localization: 'document',
  lifecycle: { drafts: true, revisions: true },
  schema: {
    title: text({ required: false }),
    primary: reference(model, { required: false, inverse: 'featured' }),
    topics: reference(model, { required: false, many: true, inverse: 'tagged' }),
  },
})
function tree(name, exercise) {
  test(
    name,
    () =>
      customScenario([topics, articles], async ({ services: { api, hierarchy }, dashboard }) => {
        const client = await dashboard()
        async function topic(title, parentId = null) {
          const item = await hierarchy.createChild({
            model,
            parentId,
            locale: 'en',
            data: { title },
          })
          const translated = await api.createLocale({
            model,
            id: item.id,
            locale: 'pl',
            expectedVersion: item.version,
            data: { title: 'PL ' + title },
          })
          await api.publish({
            model,
            id: item.id,
            locale: 'en',
            expectedVersion: translated.version,
            includeShared: true,
          })
          return item.id
        }
        const root = await topic('Root')
        const branch = await topic('Branch', root)
        const leaf = await topic('Leaf', branch)
        const other = await topic('Other')
        await exercise({ api, hierarchy, client, root, branch, leaf, other })
      }),
    60000,
  )
}

tree(
  'inverse relationships deduplicate owners, respect source locales and separate published membership from draft changes',
  async ({ api, client, root, branch, leaf, other }) => {
    const story = await api.create({
      model: 'stories',
      locale: 'en',
      data: { title: 'Draft', primary: leaf, topics: [branch, leaf] },
    })
    const key = { model: 'stories', id: story.id }
    const pl = await api.createLocale({
      ...key,
      locale: 'pl',
      expectedVersion: story.version,
      data: { title: 'PL Draft', primary: other, topics: [root] },
    })
    const published = await api.publish({
      ...key,
      locale: 'en',
      expectedVersion: pl.version,
      includeShared: true,
    })
    const related = async (relation, id, scope = 'direct', locale = 'en', stage = 'draft') => {
      const result = await client.relatedHierarchyDocuments(model, id, {
        locale,
        stage,
        scope,
        relation,
        pagination: { page: 1, total: true },
      })
      expect(result.pagination.total.items).toBe(result.results.length)
      return result.results.map((d) => d.id)
    }
    expect(await related('tagged', root)).toEqual([])
    expect(await related('tagged', root, 'subtree')).toEqual([story.id])
    expect(await related('tagged', root, 'direct', 'pl')).toEqual([story.id])
    expect(await related('featured', leaf)).toEqual([story.id])
    expect(await related('featured', root, 'subtree', 'pl')).toEqual([])
    expect(await related('featured', other, 'direct', 'pl')).toEqual([story.id])
    await api.update({
      ...key,
      locale: 'en',
      expectedVersion: published.version,
      data: { primary: other, topics: [other] },
    })
    for (const relation of ['featured', 'tagged']) {
      expect(await related(relation, root, 'subtree')).toEqual([])
      expect(await related(relation, other)).toEqual([story.id])
      expect(await related(relation, root, 'subtree', 'en', 'published')).toEqual([story.id])
      expect(await related(relation, other, 'direct', 'en', 'published')).toEqual([])
    }
    await expect(related('missing', root)).rejects.toMatchObject({ status: 404 })
  },
)

tree(
  'divergent locale placements require an explicit merge basis and retain published ancestry',
  async ({ hierarchy, client, root, branch, leaf, other }) => {
    const read = (locale, stage = 'draft') => client.hierarchy(model, { locale, stage })
    const parent = async (locale, stage) =>
      (await read(locale, stage)).nodes.find((n) => n.id === branch).parentId
    const initial = await read('en')
    const split = await client.setHierarchyMode(model, {
      mode: 'per-locale',
      locale: 'pl',
      expectedVersion: initial.version,
    })
    expect(split.mode).toBe('per-locale')
    const moved = await client.saveHierarchy(model, {
      locale: 'pl',
      expectedVersion: split.version,
      placements: split.nodes.map(({ id, parentId, rank }) => ({
        id,
        parentId: id === branch ? other : parentId,
        rank,
      })),
    })
    expect(await parent('pl')).toBe(other)
    expect(await parent('en')).toBe(root)
    expect(await parent('en', 'published')).toBe(root)
    const persisted = await read('pl')
    const merge = { mode: 'global', locale: 'pl', expectedVersion: moved.version }
    await expect(client.setHierarchyMode(model, merge)).rejects.toMatchObject({
      code: 'CONCURRENCY_CONFLICT',
    })
    await expect(
      client.setHierarchyMode(model, { ...merge, referenceLocale: 'it' }),
    ).rejects.toMatchObject({ code: 'INVALID_LOCALIZATION' })
    expect(await read('pl')).toEqual(persisted)
    const merged = await client.setHierarchyMode(model, { ...merge, referenceLocale: 'pl' })
    expect(merged.mode).toBe('global')
    expect(await parent('en')).toBe(other)
    expect(
      (await hierarchy.snapshot({ model, locale: 'en' })).nodes.find((n) => n.id === leaf).mpath,
    ).toBe([other, branch, leaf].join('.'))
    expect(await parent('en', 'published')).toBe(root)
  },
)

tree(
  'a hidden trashed sibling survives a full placement save and can be restored without rank collisions',
  async ({ api, client, root, branch, other }) => {
    const extra = await api.create({
      model,
      locale: 'en',
      parentId: root,
      data: { title: 'Temporary' },
    })
    const key = { model, id: extra.id }
    await api.delete({ ...key, expectedVersion: extra.version })
    const read = () => client.hierarchy(model, { locale: 'en' })
    const current = await read()
    expect(current.nodes.map((n) => n.id)).not.toContain(extra.id)
    const placements = current.nodes.map(({ id, parentId, rank }) => ({
      id,
      parentId: id === other ? root : parentId,
      rank: id === other ? 1 : rank,
    }))
    const saved = await client.saveHierarchy(model, {
      locale: 'en',
      expectedVersion: current.version,
      placements,
    })
    expect(saved.nodes.map((n) => n.id)).not.toContain(extra.id)
    const {
      results: [receipt],
    } = await api.listTrash({ model, query: extra.id })
    const impact = await api.previewImpact({ ...key, operation: 'restore' })
    await api.restoreTrash({
      ...key,
      expectedVersion: receipt.version,
      trashedAt: receipt.trashedAt,
      impactToken: impact.token,
    })
    const siblings = (await read()).nodes.filter((n) => n.parentId === root)
    expect(siblings.map((n) => n.id)).toEqual([branch, other, extra.id])
    expect(new Set(siblings.map((n) => n.rank)).size).toBe(3)
  },
)

tree(
  'invalid tree changes and stale saves cannot partially update persisted placements',
  async ({ client, root }) => {
    const read = () => client.hierarchy(model, { locale: 'en' })
    const before = await read()
    const placements = before.nodes.map(({ id, parentId, rank }) => ({ id, parentId, rank }))
    const save = (changes) =>
      client.saveHierarchy(model, { locale: 'en', expectedVersion: before.version, ...changes })
    for (const patch of [
      { placements: [{ ...placements[0], rank: -1 }] },
      { placements: [{ ...placements[0], parentId: 'invalid' }] },
      { placements: [{ ...placements[0], unexpected: true }] },
      { placements, icon: { id: root, value: 'invalid' } },
    ])
      await expect(save(patch)).rejects.toMatchObject({ status: 400 })
    expect(await read()).toEqual(before)
    const next = await save({ icon: { id: root, value: 'IconFolder' } })
    expect(next.version).toBe(before.version + 1)
    await expect(save({ placements })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    expect(await read()).toEqual(next)
  },
)

tree(
  'moving a branch in the draft does not unlock its live parent until the placement is published',
  async ({ client, api, hierarchy, branch, root, other, leaf }) => {
    const locale = 'en'
    const current = await client.hierarchy(model, { locale })
    const version = async (id) => (await api.findById({ model, id, locale })).version
    const before = await version(root)
    const withdraw = () => api.unpublish({ model, id: root, locale, expectedVersion: before })
    const published = () => hierarchy.snapshot({ model, locale, stage: 'published' })
    const path = async () => (await published()).nodes.find((n) => n.id === leaf).mpath
    await client.saveHierarchy(model, {
      locale,
      expectedVersion: current.version,
      placements: current.nodes.map(({ id, parentId, rank }) => ({
        id,
        parentId: id === branch ? other : parentId,
        rank,
      })),
    })
    await expect(withdraw()).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
    expect(await path()).toBe([root, branch, leaf].join('.'))
    expect(await version(root)).toBe(before)
    expect(await api.findById({ model, id: root, locale, stage: 'published' })).toMatchObject({
      title: 'Root',
    })
    await api.publish({ model, locale, id: branch, expectedVersion: await version(branch) })
    expect(await path()).toBe([other, branch, leaf].join('.'))
    await withdraw()
    expect((await published()).nodes.map((n) => n.id)).not.toContain(root)
    expect(await api.findById({ model, id: root, locale, stage: 'published' })).toBeNull()
    expect(await api.findById({ model, id: root, locale })).toMatchObject({ title: 'Root' })
  },
)

tree(
  'discarding a structural edit restores the published parent and clears pending publication state',
  async ({ api, client, branch, root, other }) => {
    const locale = 'en'
    const metadata = async () =>
      (await api.getLifecycleMetadata({ model, ids: [branch], locale }))[0]
    const read = () => client.hierarchy(model, { locale })
    const before = await read()
    expect((await metadata()).status).toBe('published')
    await client.saveHierarchy(model, {
      locale,
      expectedVersion: before.version,
      icon: { id: branch, value: 'IconFolder' },
      placements: before.nodes.map(({ id, parentId, rank }) => ({
        id,
        parentId: id === branch ? other : parentId,
        rank,
      })),
    })
    const edited = await metadata()
    expect(edited.status).toBe('modified')
    await api.discardDraft({ model, id: branch, locale, expectedVersion: edited.version })
    expect((await read()).nodes.find((node) => node.id === branch).parentId).toBe(root)
    expect((await metadata()).status).toBe('published')
    expect((await read()).nodes).toEqual(before.nodes)
  },
)

for (const mode of ['global', 'per-locale']) {
  tree(
    `switching to ${mode} returns the same active nodes as a fresh read and retains trashed placements`,
    async ({ api, client, root }) => {
      const locale = 'en'
      const hidden = await api.create({ model, locale, parentId: root, data: { title: 'Removed' } })
      const key = { model, id: hidden.id }
      await api.delete({ ...key, expectedVersion: hidden.version })
      const read = () => client.hierarchy(model, { locale })
      const initial = await read()
      const change = async (mode, expectedVersion) =>
        client.setHierarchyMode(model, { mode, locale, expectedVersion })
      const result = await change(mode, initial.version)
      expect(result.nodes.map((n) => n.id)).not.toContain(hidden.id)
      expect(result).toEqual(await read())
      expect(result.version).toBe(initial.version + Number(mode !== initial.mode))
      const {
        results: [receipt],
      } = await api.listTrash({ model, query: hidden.id })
      const impact = await api.previewImpact({ ...key, operation: 'restore' })
      await api.restoreTrash({
        ...key,
        expectedVersion: receipt.version,
        trashedAt: receipt.trashedAt,
        impactToken: impact.token,
      })
      expect((await read()).nodes.find((n) => n.id === hidden.id)).toMatchObject({ parentId: root })
    },
  )
}

tree(
  'a concurrent locale split and placement change commit exactly one version',
  async ({ client, root, other }) => {
    const locale = 'en'
    const read = () => client.hierarchy(model, { locale })
    const initial = await read()
    const expectedVersion = initial.version
    const placements = initial.nodes.map(({ id, parentId, rank }) => ({
      id,
      parentId: id === other ? root : parentId,
      rank: id === other ? 10 : rank,
    }))
    const results = await Promise.allSettled([
      client.setHierarchyMode(model, { mode: 'per-locale', locale, expectedVersion }),
      client.saveHierarchy(model, { locale, expectedVersion, placements }),
    ])
    expect(results.filter((r) => r.status === 'rejected')).toMatchObject([
      { reason: { status: 409 } },
    ])
    const current = await read()
    expect(current.version).toBe(expectedVersion + 1)
    const split = results[0].status === 'fulfilled'
    expect(current.mode).toBe(split ? 'per-locale' : 'global')
    for (const language of ['en', 'pl']) {
      const snapshot = await client.hierarchy(model, { locale: language })
      expect(snapshot.nodes.find((n) => n.id === other).parentId).toBe(split ? null : root)
    }
  },
)
