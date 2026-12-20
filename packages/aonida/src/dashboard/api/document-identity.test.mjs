import { expect, test } from 'vite-plus/test'
import { DashboardClient } from './client.js'
const client = (body) => new DashboardClient('/api/admin', async () => Response.json(body))
const model = 'articles',
  id = 'first',
  locale = 'pl'
const document = { id, locale, createdAt: '2026-01-01', updatedAt: '2026-01-02' }
const reply = { document, translations: [] }
const workspace = { id, shared: {}, hasSharedChanges: false, locales: [] }
const invalid = { code: 'INVALID_RESPONSE' }
const unknown = { ...invalid, outcome: 'unknown' }
test('reads cannot attach another document, language, workspace or publication state to the requested document', async () => {
  const get = (value) => client(value).getDocument(model, id, locale)
  expect(await get(reply)).toEqual(reply)
  expect(await get({ ...reply, document: null, workspace })).toMatchObject({
    document: null,
    workspace,
  })
  for (const response of [
    { document: { ...document, id: 'second' } },
    { document: { ...document, locale: 'en' } },
    { workspace: { ...workspace, id: 'second' } },
    { lifecycle: { id: 'second' } },
  ])
    await expect.soft(get({ ...reply, ...response })).rejects.toMatchObject(invalid)
  await expect(
    client({ id: 'second', translations: [] }).getTranslations(model, id),
  ).rejects.toMatchObject(invalid)
})
test.each([
  [
    'autosave',
    (c) => c.updateDocument(model, id, { locale, data: { title: 'New' }, mode: 'autosave' }),
  ],
  ['add locale', (c) => c.createLocale(model, id, { locale, data: {} })],
  ['publish', (c) => c.lifecycleAction(model, id, 'publish', { locale, expectedVersion: 2 })],
  ['restore', (c) => c.restoreRevision(model, id, 'revision', { locale, expectedVersion: 2 })],
])('%s cannot confirm a write using a receipt for another record or language', async (_, send) => {
  expect(await send(client(reply))).toEqual(reply)
  for (const change of [{ id: 'other' }, { locale: 'en' }])
    await expect(
      send(client({ ...reply, document: { ...document, ...change } })),
    ).rejects.toMatchObject(unknown)
})
test('translation suggestions must belong to both requested languages and the intended document', async () => {
  const input = { sourceLocale: 'pl', targetLocale: 'en', mode: 'document' }
  const suggestion = {
    ...input,
    model,
    id,
    targetExists: true,
    fields: [],
    values: { title: 'Translated' },
  }
  const translate = (change) => client({ ...suggestion, ...change }).translate(model, id, input)
  expect(await translate({})).toEqual(suggestion)
  for (const change of [
    { id: 'other' },
    { model: 'profiles' },
    { sourceLocale: 'fr' },
    { targetLocale: 'de' },
  ])
    await expect(translate(change)).rejects.toMatchObject(invalid)
})
test('revision pages and details reject unrelated document histories', async () => {
  const revision = {
    id: 'rev',
    model,
    documentId: id,
    locale,
    operation: 'create',
    version: 1,
    createdAt: '2026-01-01',
  }
  const get = (change) => client({ ...revision, ...change }).getRevision(model, id, 'rev')
  expect(await get({})).toEqual(revision)
  for (const change of [{ id: 'unrelated' }, { model: 'other' }, { documentId: 'other' }])
    await expect.soft(get(change)).rejects.toMatchObject(invalid)
  const page = (docs) =>
    client({ results: docs, pagination: { mode: 'page', page: 1, limit: 20, total: { items: docs.length, pages: 1 },
      range: { from: 1, to: docs.length }, nav: { has: { prev: false, next: false }, pages: { prev: null, next: null } } } }).getRevisions(
      model,
      id,
      locale,
    )
  expect((await page([revision])).results).toEqual([revision])
  await expect(page([{ ...revision, locale: undefined }])).rejects.toMatchObject(invalid)
  for (const change of [{ model: 'other' }, { documentId: 'other' }, { locale: 'en' }])
    await expect
      .soft(page([revision, { ...revision, id: 'second', ...change }]))
      .rejects.toMatchObject(invalid)
})

test('singleton and create responses allow canonical locale tags but never combine unrelated workspace and content identities', async () => {
  const localized = { ...reply, document: { ...document, locale: 'pt-BR' }, workspace }
  const read = (body) => client(body).getSingleton(model, 'pt-br')
  expect(await read(localized)).toEqual(localized)
  const empty = { document: null, translations: [] }
  expect(await read(empty)).toEqual(empty)
  for (const change of [{ locale: 'invalid_tag' }, { id: 'other' }]) {
    const body = { ...localized, document: { ...localized.document, ...change } }
    await expect(read(body)).rejects.toMatchObject(invalid)
    for (const method of ['createSingleton', 'createDocument']) {
      await expect(
        client(body)[method](model, { locale: 'pt-BR', data: {} }),
      ).rejects.toMatchObject(unknown)
    }
  }
})
