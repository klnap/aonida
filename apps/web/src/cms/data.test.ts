import { expect, test, vi } from 'vite-plus/test'
import { cacheTag } from 'next/cache'
import { cache } from './cache'
import { getArticleBySlug, getArticleSlug, listArticles } from './data'

const reads = vi.hoisted(() => ({
  find: vi.fn(async (_query: unknown) => []),
  findOne: vi.fn(async (_query: unknown) => null),
  findById: vi.fn(async (_query: unknown) => null),
}))

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidateTag: vi.fn() }))
vi.mock('./client', () => ({
  cms: () => reads,
  upstream: (read: () => Promise<unknown>) => read(),
}))

test('localized lists and missing translations depend on the current installation’s locale policy', async () => {
  const ns = 'first'
  for (const read of [
    () => listArticles(ns, 'pl', 1),
    () => getArticleBySlug(ns, 'pl', 'missing'),
    () => getArticleSlug(ns, 'pl', '42'),
  ]) {
    vi.mocked(cacheTag).mockClear()
    await read()
    const dependencies = vi.mocked(cacheTag).mock.calls.flat()
    expect(dependencies).toContain(cache.tags.localization({ ns }))
    expect(dependencies).not.toContain(cache.tags.localization({ ns: 'second' }))
  }
})

test('ordinary article reads explicitly exclude draft snapshots', async () => {
  reads.find.mockClear()
  reads.findOne.mockClear()
  reads.findById.mockClear()

  await listArticles('first', 'pl', 1)
  await getArticleBySlug('first', 'pl', 'post')
  await getArticleSlug('first', 'pl', '42')

  expect(reads.find.mock.calls[0]?.[0]).toMatchObject({ draft: false })
  expect(reads.findOne.mock.calls[0]?.[0]).toMatchObject({ draft: false })
  expect(reads.findById.mock.calls[0]?.[0]).toMatchObject({ draft: false })
})
