import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runManagementCLI } from './index.js'

let dir: string
const base = 'http://127.0.0.1:4173'
const invoke = (...args: string[]) => runManagementCLI([...args, '--json', '--url', base])
const download = (...args: string[]) =>
  invoke('media', 'download', 'photo', 'asset', '--out', join(dir, 'target'), ...args)
const binary = (size = '3') => new Response('abc', { headers: { 'content-length': size } })
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aonida-cli-'))
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.stubEnv('AONIDA_API_KEY', crypto.randomUUID())
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

test('temporary download cleanup preserves unrelated partial files', async () => {
  const existing = join(dir, 'target.part')
  await writeFile(existing, 'another transfer')
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(binary())
  const code = await download()
  expect(await readFile(existing, 'utf8')).toBe('another transfer')
  expect(code).toBe(0)
  expect(await readFile(join(dir, 'target'), 'utf8')).toBe('abc')
})

test('a concurrent destination wins unless the caller explicitly requests replacement', async () => {
  const out = join(dir, 'target')
  const send = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementationOnce(async () => {
      await writeFile(out, 'owner')
      return binary()
    })
    .mockResolvedValueOnce(binary())
  expect(await download()).toBe(2)
  expect(await readFile(out, 'utf8')).toBe('owner')
  expect(await download()).toBe(2)
  expect(send).toHaveBeenCalledTimes(1)
  expect(await download('--force')).toBe(0)
  expect(await readFile(out, 'utf8')).toBe('abc')
  expect(await readdir(dir)).toEqual(['target'])
})

test.each(['2', '4', '-1', '3e0', '1073741825'])(
  'unsafe or inconsistent size %s leaves no file',
  async (length) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(binary(length))
    expect(await download()).toBe(3)
    expect(await readdir(dir)).toEqual([])
  },
)

test('invalid file data and inconsistent locale options fail before dispatch', async () => {
  const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected dispatch'))
  const path = join(dir, 'data.json')
  for (const body of ['[1]', 'null', '{', ' '.repeat(1048577)]) {
    await writeFile(path, body)
    expect(await invoke('documents', 'create', 'post', '--file', path)).toBe(2)
  }
  for (const args of [
    ['documents', 'update', 'post', 'a', '--scope', 'shared', '--locale', 'pl'],
    ['documents', 'update', 'post', 'a', '--scope', 'localized'],
    ['documents', 'bulk', 'execute', 'post'],
    ['models', 'locales', 'set', 'post', '--all', '--locales', 'en'],
    ['models', 'locales', 'set', 'post', '--locales', 'en,'],
    ['locales', 'update', 'en'],
  ])
    expect(await invoke(...args)).toBe(2)
  expect(send).not.toHaveBeenCalled()
})

test('localized updates keep the submitted version and policy changes compare the current value', async () => {
  const send = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({ contractVersion: 1, policy: { mode: 'all' } }))
  const path = join(dir, 'patch.json')
  await writeFile(path, JSON.stringify({ title: 'Łódź' }))
  expect(
    await invoke(
      'documents',
      'update',
      'post',
      'a',
      '--file',
      path,
      '--version',
      '7',
      '--scope',
      'localized',
      '--locale',
      'pl',
    ),
  ).toBe(0)
  expect(await invoke('models', 'locales', 'set', 'post', '--locales', 'en, pl')).toBe(0)
  expect(
    send.mock.calls.map(([url, init]) => [
      init?.method,
      new URL(String(url)).pathname,
      init?.body && JSON.parse(String(init.body)),
    ]),
  ).toEqual([
    [
      'PATCH',
      '/api/admin/management/v1/models/post/documents/a',
      { locale: 'pl', scope: 'localized', data: { title: 'Łódź' }, expectedVersion: 7 },
    ],
    ['GET', '/api/admin/management/v1/models/post/locales', undefined],
    [
      'PUT',
      '/api/admin/management/v1/models/post/locales',
      { expectedPolicy: { mode: 'all' }, policy: { mode: 'selected', locales: ['en', 'pl'] } },
    ],
  ])
})

test('translation writes only an explicit suggestion file and never saves the document', async () => {
  const suggestion = {
    version: 9,
    targetExists: true,
    fields: [
      { field: 'title', status: 'proposed', value: 'Private draft' },
      { field: 'intro', status: 'skipped', reason: 'existing' },
    ],
  }
  const send = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({ contractVersion: 1, suggestion }))
  const file = join(dir, 'suggestion.json')
  const args = [
    'translation',
    'field',
    'post',
    'abc',
    '--from',
    'en',
    '--to',
    'pl',
    '--field',
    'title',
    '--output',
    file,
  ]
  expect(await invoke(...args)).toBe(0)
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(suggestion)
  const output = String(vi.mocked(process.stdout.write).mock.calls[0]?.[0])
  expect(output).not.toContain('Private draft')
  expect(JSON.parse(output)).toMatchObject({
    version: 9,
    proposed: ['title'],
    skipped: ['intro: existing'],
  })
  await writeFile(file, 'owner edits')
  expect(await invoke(...args)).toBe(2)
  expect(await readFile(file, 'utf8')).toBe('owner edits')
  expect(await invoke(...args, '--overwrite', '--replace-existing')).toBe(0)
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(suggestion)
  const body = { sourceLocale: 'en', targetLocale: 'pl', field: 'title' }
  expect(
    send.mock.calls.map(([url, init]) => [
      String(url),
      init?.method,
      JSON.parse(String(init?.body)),
    ]),
  ).toEqual(
    [body, body, { ...body, overwrite: true }].map((input) => [
      base + '/api/admin/management/v1/models/post/documents/abc/translation/field',
      'POST',
      input,
    ]),
  )
})

test('locale metadata patches distinguish omission and explicit clearing', async () => {
  const send = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({ contractVersion: 1 }))
  expect(await invoke('locales', 'update', 'ar', '--direction', 'vertical')).toBe(2)
  expect(await invoke('locales', 'update', 'ar', '--flag', 'EG', '--clear-flag')).toBe(2)
  expect(send).not.toHaveBeenCalled()
  expect(
    await invoke('locales', 'add', 'ar', '--direction', 'rtl', '--label', 'Arabic', '--flag', 'EG'),
  ).toBe(0)
  expect(await invoke('locales', 'update', 'ar', '--clear-flag')).toBe(0)
  expect(send.mock.calls.map(([, init]) => [init?.method, JSON.parse(String(init?.body))])).toEqual(
    [
      ['POST', { code: 'ar', direction: 'rtl', label: 'Arabic', flag: 'EG' }],
      ['PUT', { flag: null }],
    ],
  )
})
