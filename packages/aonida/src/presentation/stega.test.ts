import { expect, test } from 'vite-plus/test'
import { decodeSource, encodeSource } from './stega.js'

test('identical text preserves distinct field sources across Unicode and concatenation', () => {
  const source = { model: 'articles', documentId: '42', field: 'title' }
  const title = encodeSource('Zażółć', source)
  const subtitle = encodeSource('Zażółć', { ...source, field: 'seo.title' })
  expect(decodeSource('Hello ' + title + '!')).toEqual(source)
  expect(decodeSource(subtitle)?.field).toBe('seo.title')
  expect(decodeSource(title.slice(0, -1))).toBeUndefined()
  expect(decodeSource('plain text')).toBeUndefined()
})
