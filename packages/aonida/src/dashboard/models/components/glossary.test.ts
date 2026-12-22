import { expect, test } from 'vite-plus/test'
import { editorialText, glossaryAdvice } from './glossary.js'

const input = { model: 'product', field: 'title', sourceLocale: 'en', locale: 'pl', source: 'New Collection', target: 'Nowa kolekcja' }
const entry = { id: 'one', title: 'Collection', sourceLocale: 'en', preferred: 'Kolekcja', alternatives: 'Zbiór\nSeria', discouraged: 'Grupa' }

test('locale, scope, literals, whole words and explicit alternatives', () => {
  for (const target of ['Nowa kolekcja', 'ZBIÓR', 'Seria']) {
    expect(glossaryAdvice([entry], { ...input, target })[0]?.warning).toBeUndefined()
  }
  expect(glossaryAdvice([entry], { ...input, target: 'Grupa' })[0]?.warning).toBe('discouraged')
  expect(glossaryAdvice([entry], { ...input, target: 'Kolekcjami' })[0]?.warning).toBe('missing')
  for (const change of [{ modelScope: 'other' }, { fieldScope: 'other' }, { sourceLocale: 'de' }, { title: '.*' }, { title: 'collect' }]) {
    expect(glossaryAdvice([{ ...entry, ...change }], input)).toEqual([])
  }
})

test('literal punctuation, normalized Unicode and case-sensitive protection', () => {
  const name = { ...entry, title: 'Café++', caseSensitive: true, doNotTranslate: true }
  expect(glossaryAdvice([name], { ...input, source: '(Cafe\u0301++).' })[0]?.warning).toBe('protected')
  expect(glossaryAdvice([name], { ...input, source: 'CAFE\u0301++' })).toEqual([])
  expect(glossaryAdvice([{ ...entry, title: 'İzmir', sourceLocale: 'tr' }], { ...input, sourceLocale: 'tr', source: 'izmir' })).toHaveLength(1)
})

test('longest phrase wins, distinct meanings suppress ambiguous advice and input stays bounded', () => {
  const phrase = { ...entry, id: 'two', title: 'New Collection', preferred: 'Oferta' }
  const duplicate = { ...phrase, id: 'three', context: 'Museum' }
  const result = glossaryAdvice([entry, phrase, duplicate], input)
  expect(result.map(item => item.id)).toEqual(['three', 'two'])
  expect(result.every(item => !item.warning)).toBe(true)
  expect(glossaryAdvice(Array(2000).fill(entry), input)).toHaveLength(100)
  expect(editorialText('a'.repeat(50000))).toHaveLength(12000)
  const rich = { type: 'doc', content: [{ type: 'paragraph', content: [{ text: 'New ' }, { text: 'Collection' }] }] }
  expect(glossaryAdvice([phrase], { ...input, source: rich })[0]?.warning).toBe('missing')
})

test('legacy content locale codes do not crash the editor', () => {
  expect(glossaryAdvice([entry], { ...input, locale: 'pl_PL' })[0]?.preferred).toBe('Kolekcja')
})

test('field scope wins over a general concept for the same span', () => {
  const scoped = { ...entry, id: 'two', fieldScope: 'title', preferred: 'Zestaw' }
  const matches = glossaryAdvice([entry, scoped], input)
  expect(matches.map(item => item.id)).toEqual(['two'])
})
