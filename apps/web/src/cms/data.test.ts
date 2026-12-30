import { expect, test, vi } from 'vite-plus/test'
import { cacheTag } from 'next/cache'
import { cache } from './cache'
import { getArticleBySlug, getArticleSlug, listArticles } from './data'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidateTag: vi.fn() }))
vi.mock('./client', () => ({
  cms: () => ({ find: async () => [], findOne: async () => null, findById: async () => null }),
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
