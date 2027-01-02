import { expect, test, vi } from 'vite-plus/test'
import { presentationQuery } from './presentation-query.js'

test('resolves automatic context, release parameters and explicit locale at the document boundary', async () => {
  vi.stubGlobal('__aonidaResolvePresentation', async () => ({ perspective: 'draft', locale: 'pl' }))
  try {
    expect(await presentationQuery({ model: 'article' })).toEqual({ model: 'article', stage: 'draft', locale: 'pl' })
    expect(await presentationQuery({ model: 'article', locale: 'en', presentation: { perspective: { release: 'r' }, locale: 'pl' } }))
      .toEqual({ model: 'article', locale: 'en', perspective: { release: 'r' } })
    expect(await presentationQuery({ model: 'layout', presentation: 'published' })).toEqual({ model: 'layout', stage: 'published' })
  } finally { vi.unstubAllGlobals() }
})

test('share remains bound to the document and does not expose drafts of other models', async () => {
  const presentation = { model: 'article', documentId: '42', mode: 'share', perspective: 'draft' } as const
  expect(await presentationQuery({ model: 'article', presentation })).toMatchObject({ where: { id: { eq: '42' } } })
  expect(await presentationQuery({ model: 'layout', presentation })).toEqual({ model: 'layout', stage: 'published' })
})

test('scheduled releases are applied with inclusive start and newest priority', async () => {
  const at = '2027-01-02T00:00:00.000Z'
  const listScheduledRange = vi.fn(async () => ['first', 'second'].map(id => ({
    id, name: id, createdBy: 'editor', version: 1, entries: [], status: 'scheduled' as const, createdAt: at, updatedAt: at,
  })))
  expect(await presentationQuery({ model: 'article', presentation: { at } }, { listScheduledRange }))
    .toMatchObject({ perspective: { layers: [{ release: 'second' }, { release: 'first' }] } })
  expect(listScheduledRange).toHaveBeenCalledWith(expect.objectContaining({ to: '2027-01-02T00:00:00.001Z' }))
})

test('a live slug lookup stays on the authorized document after a draft slug edit', async () => {
  const presentation = { model: 'article', documentId: '42', mode: 'live', perspective: 'draft' } as const
  const where = { slug: { eq: 'old-slug' } }
  expect(await presentationQuery({ model: 'article', presentation, where }))
    .toEqual({ model: 'article', stage: 'draft', where: { id: { eq: '42' } } })
  expect(await presentationQuery({ model: 'other', presentation, where })).toMatchObject({ where })
  expect(await presentationQuery({ model: 'article', presentation: 'published', where })).toMatchObject({ where })
})

test('pins the selected campaign version before entering the release engine', async () => {
  const at = '2027-01-02T00:00:00.000Z'
  const get = vi.fn(async (id: string) => ({
    id, name: id, createdBy: 'editor', version: 7, entries: [], status: 'draft' as const, createdAt: at, updatedAt: at,
  }))
  const releases = { get, listScheduledRange: async () => [] }
  expect(await presentationQuery({ model: 'article', presentation: { release: 'r' } }, releases))
    .toMatchObject({ perspective: { release: 'r', version: 7 } })
  expect(await presentationQuery({ model: 'article', presentation: { release: 'r', version: 3 } }, releases))
    .toMatchObject({ perspective: { release: 'r', version: 3 } })
  expect(get).toHaveBeenCalledTimes(1)
})
