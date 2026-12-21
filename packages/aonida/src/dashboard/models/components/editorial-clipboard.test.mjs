import { afterEach, expect, test, vi } from 'vite-plus/test'
import {
  copyEditorialValue,
  duplicateDocumentValues,
  duplicateEditorialItems,
  pasteEditorialValue,
  prepareEditorialValue,
} from './editorial-clipboard.js'

const options = { features: [] }
const title = { name: 'title', path: 'title', type: 'text', dataType: 'string', localized: true }
const slug = { ...title, name: 'slug', path: 'slug', unique: true }
const rows = {
  name: 'rows',
  path: 'rows',
  type: 'array',
  dataType: 'json',
  localized: true,
  fields: [title, slug],
}
function clipboard(initial = '') {
  let text = initial
  const writeText = vi.fn(async (value) => {
    text = value
  })
  vi.stubGlobal('navigator', { clipboard: { writeText, readText: async () => text } })
  return writeText
}
afterEach(() => vi.unstubAllGlobals())

test('copy and paste bind structured content to the field contract and editing locale', async () => {
  const write = clipboard()
  await copyEditorialValue(title, 'Wiadomości', 'pl')
  expect(await pasteEditorialValue(title, 'pl', options)).toBe('Wiadomości')
  await expect(pasteEditorialValue(title, 'en', options)).rejects.toMatchObject({
    reason: 'scopeMismatch',
  })
  for (const change of [
    { localized: false },
    { type: 'identifier' },
    { dataType: 'number' },
    { relationTo: 'post' },
  ])
    await expect(pasteEditorialValue({ ...title, ...change }, 'pl', options)).rejects.toMatchObject(
      { reason: 'scopeMismatch' },
    )
  await expect(copyEditorialValue(title, 'x'.repeat(512001), 'pl')).rejects.toMatchObject({
    reason: 'copyTooLarge',
  })
  expect(write).toHaveBeenCalledOnce()
  expect(await pasteEditorialValue(title, 'pl', options)).toBe('Wiadomości')
})

test('plain text stays literal and malformed or unsafe structured clipboard values fail closed', async () => {
  const json = { ...title, type: 'json', dataType: 'json' }
  clipboard('{"ok":1}')
  expect(await pasteEditorialValue(title, 'en', options)).toBe('{"ok":1}')
  expect(await pasteEditorialValue(json, 'en', options)).toEqual({ ok: 1 })
  await expect(pasteEditorialValue(rows, 'en', options)).rejects.toMatchObject({
    reason: 'incompatibleContent',
  })
  for (const [input, reason] of [
    ['{', 'invalidJson'],
    ['[{"__proto__":{}}]', 'unsupportedKey'],
    ['{"nested":{"constructor":1}}', 'unsupportedKey'],
    ['{"prototype":0}', 'unsupportedKey'],
    ['['.repeat(65) + '0' + ']'.repeat(65), 'tooDeep'],
    ['x'.repeat(512001), 'pasteTooLarge'],
  ]) {
    clipboard(input)
    await expect(pasteEditorialValue(json, 'en', options)).rejects.toMatchObject({ reason })
  }
})

test('duplication removes unique values and persisted row identities without changing the source', async () => {
  const source = {
    title: 'Story',
    slug: 'story',
    rows: [{ id: 'original', title: 'Row', slug: 'row' }],
    version: 7,
  }
  const loadFeatures = vi.fn()
  const copy = await duplicateDocumentValues([title, slug, rows], source, {
    ...options,
    loadFeatures,
  })
  expect(copy.title).toBe('Story')
  expect(copy).not.toHaveProperty('slug')
  expect(copy).not.toHaveProperty('version')
  const appended = await duplicateEditorialItems({ ...rows, minRows: 2 }, source.rows, options)
  for (const list of [copy.rows, appended]) {
    expect(list).toHaveLength(1)
    expect(list[0].title).toBe('Row')
    expect(list[0]).not.toHaveProperty('slug')
    expect(list[0].id).not.toBe('original')
  }
  expect(source.rows[0]).toEqual({ id: 'original', title: 'Row', slug: 'row' })
  expect(loadFeatures).not.toHaveBeenCalled()
})

test('an editor cannot paste removed fields or unknown block definitions', async () => {
  await expect(
    prepareEditorialValue(rows, [{ title: 'News', removed: true }], options),
  ).rejects.toMatchObject({ reason: 'unsupportedStructure' })
  await expect(prepareEditorialValue(rows, [null], options)).rejects.toMatchObject({
    reason: 'invalidItem',
  })
  await expect(
    prepareEditorialValue({ ...rows, type: 'blocks', blocks: [] }, [{ type: 'legacy' }], options),
  ).rejects.toMatchObject({ reason: 'missingBlock' })
})

test('sensitive values never enter the clipboard or a duplicated document', async () => {
  const write = clipboard()
  const field = { ...title, sensitive: true }
  await expect(copyEditorialValue(field, 'private')).rejects.toThrow('incompatibleContent')
  expect(write).not.toHaveBeenCalled()
  expect(await duplicateDocumentValues([field], { title: 'private' }, options)).toEqual({})
})
