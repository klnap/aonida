import { expect, test } from 'vite-plus/test'
import { contentInvalidation } from './content-invalidation'

const policy = new Set(['routing'])
const article = {
  change: 'updated', model: 'articles', locale: 'pl',
  before: { slug: 'old' }, after: { slug: 'new' },
} as const

test('renames evict both lookups even for repeated and out-of-order delivery', () => {
  const expected = { immediate: true, locale: 'pl', slugs: ['old', 'new'] }
  expect(contentInvalidation(article, policy)).toEqual(expected)
  expect(contentInvalidation(article, policy)).toEqual(expected)
  const reversed = { ...article, before: article.after, after: article.before }
  expect(contentInvalidation(reversed, policy)).toEqual({ ...expected, slugs: ['new', 'old'] })
})

test('creation and withdrawal expire cached misses and old routes immediately', () => {
  expect(contentInvalidation({ ...article, change: 'created', before: null }, policy))
    .toEqual({ immediate: true, locale: 'pl', slugs: ['new'] })
  expect(contentInvalidation({ ...article, change: 'removed', after: null }, policy))
    .toEqual({ immediate: true, locale: 'pl', slugs: ['old'] })
})

test('ordinary edits allow stale reads unless the host requires immediate expiry', () => {
  const same = { ...article, locale: null, after: article.before }
  expect(contentInvalidation(same, policy)).toEqual({ immediate: false, locale: 'shared', slugs: [] })
  expect(contentInvalidation(same, new Set(['articles'])))
    .toEqual({ immediate: true, locale: 'shared', slugs: ['old'] })
})
