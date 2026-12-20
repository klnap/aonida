import { expect, test } from 'vite-plus/test'
import { searchHighlights } from './search-highlights.js'

test('highlights preserve display text, bound fragments and skip absent or structured fields', () => {
  const title = 'Łódź  Café'.normalize('NFD')
  const visible = { title, body: { text: title }, other: title, a: title, b: title, c: title }
  const fields = ['missing', 'body', 'title', 'a', 'b', 'c'].map(path => ({ path }))
  const result = searchHighlights(visible, '"lodz cafe"', fields)
  expect(Object.keys(result)).toEqual(['title', 'a', 'b'])
  expect(result.title).toEqual([{ text: title, matched: true }])
  const long = '🎁'.repeat(100)
  expect(searchHighlights({ title: long + 'Gift' + long }, 'gift', fields).title).toEqual([
    { text: '🎁'.repeat(48), matched: false }, { text: 'Gift', matched: true }, { text: '🎁'.repeat(48), matched: false },
  ])
  expect(searchHighlights({ title: 'x'.repeat(4096) + 'Gift' }, 'gift', fields)).toEqual({})
})
