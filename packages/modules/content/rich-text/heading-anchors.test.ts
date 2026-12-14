import { expect, test } from 'vite-plus/test'
import { extractTableOfContents, normalizeHeadingAnchors } from './heading-anchors.js'

test('reserves persisted heading anchors before allocating new ones and normalizes idempotently', () => {
  const content = [{ type: 'text', text: 'Résumé' }]
  const doc = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 2 }, content },
    { type: 'heading', attrs: { level: 3, anchor: 'resume' }, content },
    { type: 'heading', attrs: { level: 3, anchor: 'resume' }, content },
    { type: 'paragraph', content },
  ] }
  expect(extractTableOfContents(doc)).toEqual([
    { id: 'resume', level: 3, text: 'Résumé' }, { id: 'resume', level: 3, text: 'Résumé' },
  ])
  const normalized = normalizeHeadingAnchors(doc)
  expect(extractTableOfContents(normalized)).toEqual([
    { id: 'resume-2', level: 2, text: 'Résumé' },
    { id: 'resume', level: 3, text: 'Résumé' },
    { id: 'resume-3', level: 3, text: 'Résumé' },
  ])
  expect(normalizeHeadingAnchors(normalized)).toBe(normalized)
  expect(doc.content[0]?.attrs).toEqual({ level: 2 })
  expect(normalized.content[3]).toBe(doc.content[3])
})
