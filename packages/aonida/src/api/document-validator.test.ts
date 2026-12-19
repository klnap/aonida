import { expect, test } from 'vite-plus/test'
import { documentValidator, matchesRevision } from './document-validator.js'

test('conditional edits require a strong tag for the projected document and its revision', () => {
  const tag = documentValidator('posts', '1', 'pl', 7, { title: 'Title' })!
  expect(matchesRevision('"older", ' + tag, tag)).toBe(true)
  for (const value of ['*', 'W/' + tag, '', '"unrelated"']) expect(matchesRevision(value, tag)).toBe(false)
  for (const other of [
    documentValidator('posts', '1', 'pl', 8, { title: 'Title' }),
    documentValidator('posts', '1', 'en', 7, { title: 'Title' }),
    documentValidator('posts', '2', 'pl', 7, { title: 'Title' }),
    documentValidator('posts', '1', 'pl', 7, {}),
    documentValidator('posts', '1', 'pl', undefined, {}),
  ]) expect(matchesRevision(tag, other)).toBe(false)
})
