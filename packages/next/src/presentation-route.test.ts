import { expect, test } from 'vite-plus/test'
import { presentation } from './index.js'

const secret = 'x'.repeat(32)

test('route declaration accepts translated pathnames and unique routes', () => {
  expect(presentation({ secret, models: { article: { en: '/articles/[slug]', pl: '/artykuly/[slug]' }, layout: '/' } }).models.article).toEqual({ en: '/articles/[slug]', pl: '/artykuly/[slug]' })
})
