import { expect, test, vi } from 'vite-plus/test'
import { readSnapshot } from './snapshot.js'

const ref = { model: 'writers', id: 'one' }

test('a snapshot joins pending reads, isolates returned objects and closes on failure', async () => {
  const gate = Promise.withResolvers()
  const getDocument = vi.fn(() => gate.promise)
  let escaped
  await expect(
    readSnapshot({ getDocument }, async (db) => {
      escaped = db
      const a = db.getDocument(ref)
      const b = db.getDocument({ ...ref })
      expect(getDocument).toHaveBeenCalledTimes(1)
      gate.resolve({ data: { name: 'before' } })
      const first = await a
      first.data.name = 'changed'
      expect((await b).data.name).toBe('before')
      expect((await db.getDocument(ref)).data.name).toBe('before')
      expect(getDocument).toHaveBeenCalledTimes(1)
      throw Error('abort')
    }),
  ).rejects.toThrow('abort')
  await expect(escaped.getDocument(ref)).rejects.toThrow('ended')
  await readSnapshot({ getDocument }, (db) => db.getDocument(ref))
  expect(getDocument).toHaveBeenCalledTimes(2)
})

test('identity, missing records and retry after rejection belong to one scope', async () => {
  const getDocument = vi.fn(async () => null).mockRejectedValueOnce(Error('read failed'))
  const getDocumentWithLocale = vi.fn(async (input) => input.locale)
  await readSnapshot({ getDocument, getDocumentWithLocale }, async (db) => {
    await expect(db.getDocument(ref)).rejects.toThrow('read failed')
    expect(await db.getDocument(ref)).toBeNull()
    expect(await db.getDocument(ref)).toBeNull()
    await db.getDocument({ ...ref, model: 'editors' })
    await db.getDocument({ ...ref, id: 'two' })
    await db.getDocument({ ...ref, stage: 'published' })
    await db.getDocument({ ...ref, stage: 'draft' })
    expect(getDocument).toHaveBeenCalledTimes(6)
    for (const locale of ['en', 'pl', 'en']) {
      expect(await db.getDocumentWithLocale({ ...ref, locale })).toBe(locale)
    }
    expect(getDocumentWithLocale).toHaveBeenCalledTimes(2)
  })
})

test('excess payload and distinct records bypass retention', async () => {
  const getDocument = vi.fn(async (input) =>
    input.id === 'big' ? 'x'.repeat(2 * 1024 * 1024) : null,
  )
  await readSnapshot({ getDocument }, async (db) => {
    for (let n = 0; n < 2; n++) await db.getDocument({ ...ref, id: 'big' })
    expect(getDocument).toHaveBeenCalledTimes(2)
    for (let n = 0; n < 101; n++) await db.getDocument({ ...ref, id: String(n) })
    await db.getDocument({ ...ref, id: '0' })
    await db.getDocument({ ...ref, id: '100' })
    expect(getDocument).toHaveBeenCalledTimes(104)
  })
})
