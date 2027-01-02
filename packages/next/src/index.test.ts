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
