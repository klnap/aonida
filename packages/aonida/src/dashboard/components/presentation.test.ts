import { expect, test } from 'vite-plus/test'
import { isPresentationMessage } from './presentation.js'

test('accepts known presentation messages with required fields', () => {
  expect(isPresentationMessage({ type: 'ready' })).toBe(true)
  expect(isPresentationMessage({ type: 'navigate', url: 'https://site.test/a', model: 'article', params: { slug: 'a' } })).toBe(true)
  expect(isPresentationMessage({ type: 'document-changed', model: 'article', documentId: '1' })).toBe(true)
  expect(isPresentationMessage({ type: 'perspective-changed', perspective: 'draft' })).toBe(true)
  expect(isPresentationMessage({ type: 'focus-field', model: 'article', documentId: '1', field: 'title' })).toBe(true)
  expect(isPresentationMessage({ type: 'viewport', width: 390 })).toBe(true)
})

test('rejects unknown and malformed presentation messages', () => {
  for (const value of [null, {}, { type: 'admin' }, { type: 'navigate', url: 3 },
    { type: 'document-changed', model: 'article' }, { type: 'focus-field', field: 'title' },
    { type: 'viewport', width: Number.NaN }]) expect(isPresentationMessage(value)).toBe(false)
})

test('accepts postMessage only from the frontend origin and iframe window', async () => {
  const { verifiedPresentationMessage } = await import('./presentation.js')
  const frame = {} as Window
  const message = { type: 'ready' } as const
  expect(verifiedPresentationMessage({ origin: 'https://frontend.test', source: frame, data: message }, frame, 'https://frontend.test')).toEqual(message)
  expect(verifiedPresentationMessage({ origin: 'https://attacker.test', source: frame, data: message }, frame, 'https://frontend.test')).toBeNull()
  expect(verifiedPresentationMessage({ origin: 'https://frontend.test', source: {} as Window, data: message }, frame, 'https://frontend.test')).toBeNull()
})

test('validates frontend route diagnostics and navigation parameters', () => {
  expect(isPresentationMessage({ type: 'ready', models: ['article'], locales: ['pl', 'en'] })).toBe(true)
  expect(isPresentationMessage({ type: 'ready', locales: [{}] })).toBe(false)
  expect(isPresentationMessage({ type: 'navigate', url: '/', params: { slug: ['untrusted'] } })).toBe(false)
})

test('validates the page URL and every document in a Presentation report', () => {
  const report = { type: 'documents', url: 'https://site.test/a', documents: [{ model: 'article', documentId: '1' }] }
  expect(isPresentationMessage(report)).toBe(true)
  expect(isPresentationMessage({ ...report, documents: [] })).toBe(true)
  expect(isPresentationMessage({ ...report, url: undefined })).toBe(false)
  expect(isPresentationMessage({ ...report, documents: [...report.documents, null] })).toBe(false)
  expect(isPresentationMessage({ ...report, documents: [{ model: 'article', documentId: '' }] })).toBe(false)
})
