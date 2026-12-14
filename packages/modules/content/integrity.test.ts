import { describe, expect, test } from 'vite-plus/test'
import { indexedReferences, inspectIncoming, referenceIssues } from './integrity.js'
import { inspectReferences } from './references.js'
import type { CompiledModel, CompiledSchema } from 'aonida/models/schema'
import type { ContentReference } from './references.js'
import type { DatabaseOperations } from 'aonida/database'

const source = { id: 'articles', fields: [] } as unknown as CompiledModel
const target = { id: 'authors', upload: false, localization: 'none', publishing: false, fields: [] } as unknown as CompiledModel
const schema = { models: [source, target] } as unknown as CompiledSchema

function database(snapshots: readonly unknown[] = []): DatabaseOperations {
  return {
    getLifecycleSnapshots: async () => snapshots,
  } as unknown as DatabaseOperations
}

const reference = (weak?: boolean): ContentReference => ({ model: 'authors', id: 'retired-author', path: 'author', kind: 'relationship', ...(weak ? { weak: true } : {}) })

describe('reference integrity', () => {
  test('indexes shared and localized references separately for draft and published projections', () => {
    const localizedModel = {
      id: 'localized_articles', localization: 'field', publishing: true,
      fields: [
        { name: 'author', path: 'author', type: 'relationship', relationTo: 'authors', localized: false },
        { name: 'related', path: 'related', type: 'relationship', relationTo: 'authors', localized: true, weak: true },
      ],
    } as unknown as CompiledModel
    const document = { data: { author: 'shared-author' } }
    const localized = (locale: string) => ({ locale, working: { data: { related: `${locale}-draft` } }, published: { data: { related: `${locale}-published` } } })
    const result = indexedReferences(localizedModel, {
      id: 'article-1', working: document, published: document, locales: [localized('en'), localized('pl')],
    } as never, (model, data) => inspectReferences(model, data, new Set(), new Set()))
    expect(result.unsupported).toEqual([])
    expect(result.records).toHaveLength(6)
    expect(result.records.filter(row => row.path === 'author').map(row => [row.stage, row.scope, row.locale, row.weak])).toEqual([
      ['draft', 'shared', '', false], ['published', 'shared', '', false],
    ])
    expect(result.records.filter(row => row.path === 'related').map(row => [row.stage, row.scope, row.locale, row.targetId, row.weak])).toEqual([
      ['draft', 'localized', 'en', 'en-draft', true], ['draft', 'localized', 'pl', 'pl-draft', true],
      ['published', 'localized', 'en', 'en-published', true], ['published', 'localized', 'pl', 'pl-published', true],
    ])
  })

  test('indexed dependency lookup combines shared and selected-locale references without cross-locale leakage', async () => {
    const localizedModel = {
      id: 'localized_articles', localization: 'field', publishing: true,
      fields: [
        { name: 'author', path: 'author', type: 'relationship', relationTo: 'authors', localized: false },
        { name: 'related', path: 'related', type: 'relationship', relationTo: 'authors', localized: true },
      ],
    } as unknown as CompiledModel
    const snapshot = {
      id: 'article-1', working: { data: { author: 'shared-author' } }, published: { data: { author: 'shared-author' } },
      locales: ['en', 'pl'].map(locale => ({ locale, working: { data: { related: `${locale}-author` } }, published: { data: { related: `${locale}-author` } } })),
    }
    const allRows = indexedReferences(localizedModel, snapshot as never, (model, data) => inspectReferences(model, data, new Set(), new Set())).records
    const indexedDatabase = {
      localization: { read: async () => ({ locales: [{ code: 'en' }, { code: 'pl' }] }) },
      getLifecycleSnapshots: async () => [snapshot],
      integrity: {
        lock: async () => undefined, pageIds: async () => [], listTrash: async () => ({ entries: [], total: 0 }),
        markTrash: async () => undefined, clearTrash: async () => undefined, readTrashed: async () => null,
        permanentDeletion: undefined,
        referenceIndexReady: async () => true,
        incomingReferences: async (input: { stage?: string; locale?: string }) => allRows.filter(row => row.stage === input.stage &&
          (input.locale ? row.locale === '' || row.locale === input.locale : true)),
      },
    } as unknown as DatabaseOperations
    const incoming = await inspectIncoming(indexedDatabase, { models: [localizedModel] } as unknown as CompiledSchema,
      { model: 'authors', id: 'shared-author' }, new Set(), new Set(), { stage: 'published', locale: 'pl', limit: 10 })
    expect(incoming.entries.map(entry => [entry.scope, entry.locale, entry.sourceId])).toEqual([
      ['shared', undefined, 'article-1'],
    ])
    const localized = await inspectIncoming(indexedDatabase, { models: [localizedModel] } as unknown as CompiledSchema,
      { model: 'authors', id: 'pl-author' }, new Set(), new Set(), { stage: 'published', locale: 'pl', limit: 10 })
    expect(localized.entries.map(entry => [entry.scope, entry.locale, entry.sourceId])).toEqual([
      ['localized', 'pl', 'article-1'],
    ])
  })

  test('reports missing legacy weak references for explicit remediation', async () => {
    await expect(referenceIssues(database(), schema, source, 'article-1', {
      references: [reference(true)], unsupported: [],
    }, { stage: 'draft' })).resolves.toMatchObject([{ field: 'author', code: 'REFERENCE_UNAVAILABLE' }])
  })

  test('rejects strong references when the target document is missing', async () => {
    await expect(referenceIssues(database(), schema, source, 'article-1', {
      references: [reference()], unsupported: [],
    }, { stage: 'draft' })).resolves.toMatchObject([
      { field: 'author', code: 'REFERENCE_UNAVAILABLE' },
    ])
  })

  test('reports missing strong references to unavailable models without querying their storage', async () => {
    const unavailableSchema = { models: [source] } as unknown as CompiledSchema
    await expect(referenceIssues(database(), unavailableSchema, source, 'article-1', {
      references: [reference()], unsupported: [],
    }, { stage: 'draft' })).resolves.toMatchObject([
      { field: 'author', code: 'REFERENCE_UNAVAILABLE' },
    ])
    await expect(referenceIssues(database(), unavailableSchema, source, 'article-1', {
      references: [reference(true)], unsupported: [],
    }, { stage: 'draft' })).resolves.toMatchObject([{ field: 'author', code: 'REFERENCE_UNAVAILABLE' }])
  })
})
