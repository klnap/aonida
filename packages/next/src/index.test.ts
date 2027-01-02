import { expect, test } from 'vite-plus/test'
import { presentation, recognizePresentationUrl } from './index.js'

const secret = 'presentation-secret-0123456789'

test('validates frontend secret and route maps at declaration time', () => {
  expect(() => presentation({ secret, models: { article: { en: '/articles/[slug]', pl: '/artykuly/[slug]' } } })).not.toThrow()
  expect(() => presentation({ secret: 'short', models: {} })).toThrow(/24 characters/)
  expect(() => presentation({ secret, models: { article: {} } })).toThrow(/cannot be empty/)
  expect(() => presentation({ secret, models: { article: '/[slug]', page: '/[id]' } })).toThrow(/Ambiguous/)
  expect(() => presentation({ secret, models: { article: '/articles/[slug]', fixed: '/articles/about' } })).toThrow(/Ambiguous/)
  expect(() => presentation({ secret, models: { article: '/[]' } })).toThrow(/invalid parameter/)
  expect(() => presentation({ secret, models: { article: '//attacker.invalid/path' } })).toThrow(/safe absolute paths/)
})

test('reverse recognition matches localized frontend routes and decodes parameters', () => {
  const models = presentation({ secret, models: { article: { en: '/articles/[slug]', pl: '/artykuly/[slug]' }, product: '/shop/[category]/[slug]' } }).models
  expect(recognizePresentationUrl(models, 'https://web.example/artykuly/moj-artykul', 'pl')).toEqual({ model: 'article', params: { slug: 'moj-artykul' } })
  expect(recognizePresentationUrl(models, 'https://web.example/shop/food/ice%20cream', 'en')).toEqual({ model: 'product', params: { category: 'food', slug: 'ice cream' } })
  expect(recognizePresentationUrl(models, 'https://web.example/missing', 'en')).toBeUndefined()
})

test('rejects malformed or ambiguous path segments before startup', () => {
  for (const route of ['/bad/[', '/bad/slug]', '/[slug]/[slug]', '/foo/../path', '/a?query=[id]', '/[id]#fragment'])
    expect(() => presentation({ secret, models: { article: route } })).toThrow()
})

test('recognizes navigation to a translated route while the session retains its locale', () => {
  const routes = { article: { en: '/articles/[slug]', pl: '/artykuly/[slug]' } }
  expect(recognizePresentationUrl(routes, '/artykuly/test', 'en')).toEqual({ model: 'article', params: { slug: 'test' } })
  expect(recognizePresentationUrl(routes, '/articles/%ZZ')).toBeUndefined()
})
