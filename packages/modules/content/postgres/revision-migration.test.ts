import { expect, test } from 'vite-plus/test'
import type { CompiledField } from 'aonida/models/schema'
import { convertRevisionBatch, convertInitialTranslations } from './revision-migration.js'

const fields = [
  { name: 'authors', type: 'relationship', localized: false },
  { name: 'meta', type: 'group', fields: [
    { name: 'cover', type: 'relationship', localized: false },
    { name: 'title', type: 'text', localized: true },
  ] },
] as unknown as CompiledField[]
const shared = { id: 's', document_id: 'doc', version: 1, operation: 'create', operation_id: null,
  scope: 'shared', locale: null, snapshot: { authors: ['second', 'first'], meta: { cover: null } } }
const local = { ...shared, id: 'l', scope: 'locale', locale: 'pl', snapshot: { meta: { title: 'Sztuka' } } }

test('converts an exact version pair without consulting current content or mutating the source', () => {
  const result = convertRevisionBatch(fields, [shared, local])
  expect(result).toEqual({ id: 'l', locale: 'pl', sourceIds: ['l', 's'],
    snapshot: { authors: ['second', 'first'], meta: { cover: null, title: 'Sztuka' } } })
  expect(convertRevisionBatch(fields, [local, shared])).toEqual(result)
  expect(result.snapshot.authors).not.toBe(shared.snapshot.authors)
  expect(shared.snapshot.meta).toEqual({ cover: null })
  expect(convertRevisionBatch(fields, [{ ...shared, scope: 'document' }]).snapshot).toEqual(shared.snapshot)
})

test('never fills historical gaps from unrelated versions, documents, operations or fields', () => {
  for (const batch of [[], [shared], [local], [shared, local, local],
    [{ ...shared, scope: 'document', operation: 'unpublish', snapshot: {} }],
    ...[{ version: 2 }, { document_id: 'other' }, { operation_id: 'other' }, { operation: 'save' },
      { id: 's' }, { locale: null }, { snapshot: { unknown: null } },
      { snapshot: { meta: null } }, { snapshot: { authors: [] } },
      { snapshot: { meta: { cover: 'unexpected' } } }].map(patch => [shared, { ...local, ...patch }]),
  ]) expect(() => convertRevisionBatch(fields, batch)).toThrow()
})

test('only carries shared values through consecutive locale creation operations', () => {
  const en = { ...local, id: 'en', version: 2, operation: 'createLocale', locale: 'en', snapshot: { meta: { title: 'Art' } } }
  const de = { ...en, id: 'de', version: 3, locale: 'de', snapshot: { meta: { title: 'Kunst' } } }
  const history = convertInitialTranslations(fields, [[shared, local], [en], [de]])
  expect(history[2]).toEqual({ id: 'de', locale: 'de', sourceIds: ['de'],
    snapshot: { authors: ['second', 'first'], meta: { title: 'Kunst', cover: null } } })
  expect(history[2]!.snapshot.authors).not.toBe(history[1]!.snapshot.authors)
  for (const patch of [{ id: 's' }, { locale: 'pl' }, { document_id: 'other' }, { version: 3 },
    { operation: 'publish' }, { scope: 'shared' }, { locale: null }]) {
    expect(() => convertInitialTranslations(fields, [[shared, local], [{ ...en, ...patch }]])).toThrow()
  }
  expect(() => convertInitialTranslations(fields, [[shared, local], [en, de]])).toThrow()
  expect(() => convertInitialTranslations(fields, [[{ ...shared, scope: 'document' }]])).toThrow()
})
