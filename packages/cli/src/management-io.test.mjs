import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import { mkdtemp, readFile, writeFile, rm, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runManagementCLI } from './index.js'

let root, send, write
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'management-io-'))
  write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.stubEnv('AONIDA_API_KEY', crypto.randomUUID())
  send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
async function run(...args) {
  write.mockClear()
  const status = await runManagementCLI([...args, '--json', '--url', 'http://127.0.0.1:4173'])
  return { status, data: JSON.parse(write.mock.calls.at(-1)[0]) }
}

test('configuration artifacts round-trip separately from the review summary and never overwrite implicitly', async () => {
  const configuration = { project: { name: 'Wiadomości' } }
  const plan = {
    eligible: true,
    changesRequired: true,
    changes: [{ description: 'Rename project' }],
    blockers: [],
    token: 'review-marker',
  }
  const settings = join(root, 'config.json'),
    review = join(root, 'plan.json')
  send
    .mockResolvedValueOnce(Response.json({ configuration }))
    .mockResolvedValueOnce(Response.json({ plan }))
    .mockResolvedValueOnce(Response.json({ result: { applied: true } }))
  expect((await run('config', 'export', '--output', settings)).status).toBe(0)
  expect(JSON.parse(await readFile(settings, 'utf8'))).toEqual(configuration)
  const summary = await run('config', 'plan', '--file', settings, '--output', review)
  expect(summary).toMatchObject({
    status: 0,
    data: { eligible: true, changes: ['Rename project'], blockers: [], output: review },
  })
  expect(summary.data).not.toHaveProperty('token')
  expect(JSON.parse(send.mock.calls[1][1].body)).toEqual({ configuration })
  expect(JSON.parse(await readFile(review, 'utf8'))).toEqual(plan)
  expect(await run('config', 'apply', '--file', review)).toEqual({
    status: 0,
    data: { applied: true },
  })
  expect(JSON.parse(send.mock.calls[2][1].body)).toEqual({ plan })
  send.mockResolvedValueOnce(Response.json({ configuration: {} }))
  expect((await run('config', 'export', '--output', settings)).status).toBe(2)
  expect(JSON.parse(await readFile(settings, 'utf8'))).toEqual(configuration)
})

test('missing files and failed output writes distinguish unstarted input from local output errors', async () => {
  const path = join(root, 'absent', 'plan.json')
  expect(await run('config', 'apply', '--file', path)).toMatchObject({
    status: 2,
    data: { error: { code: 'INPUT_READ_FAILED', outcome: 'not_started' } },
  })
  expect(send).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(Response.json({ configuration: {} }))
  expect(await run('config', 'export', '--output', path)).toMatchObject({
    status: 2,
    data: { error: { code: 'OUTPUT_WRITE_FAILED', outcome: 'not_applicable' } },
  })
})

test('upload validates file boundaries before transport and sends exact bytes with escaped metadata', async () => {
  const file = join(root, 'input')
  const upload = (path) => run('media', 'upload', 'assets', path)
  expect((await upload(file)).data.error.code).toBe('INPUT_READ_FAILED')
  await writeFile(file, '')
  for (const path of [file, root]) expect((await upload(path)).status).toBe(2)
  await truncate(file, 100 * 1024 * 1024 + 1)
  expect((await upload(file)).status).toBe(2)
  expect(send).not.toHaveBeenCalled()
  const bytes = Buffer.from([0, 255, 1, 128])
  await writeFile(file, bytes)
  send.mockResolvedValueOnce(Response.json({ id: 'asset' }))
  const filename = 'A & B #2.png'
  expect(
    (
      await run(
        'media',
        'upload',
        'assets',
        file,
        '--filename',
        filename,
        '--content-type',
        'image/png',
        '--kind',
        'image',
      )
    ).status,
  ).toBe(0)
  const [url, init] = send.mock.calls[0]
  expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ filename, kind: 'image' })
  expect(new Headers(init.headers).get('content-type')).toBe('image/png')
  expect(Buffer.from(await init.body.arrayBuffer())).toEqual(bytes)
})

test('reviewed mutations retain version and scope and reject missing impact confirmation locally', async () => {
  const token = 'a'.repeat(64)
  const time = '2026-03-04T01:02:03.456Z'
  const restore = ['trash', 'restore', 'news', 'article', '--trashed-at', time, '--version', '3']
  expect((await run(...restore)).status).toBe(2)
  expect(send).not.toHaveBeenCalled()
  for (const [args, body] of [
    [
      [...restore, '--impact-token', token],
      { expectedVersion: 3, trashedAt: time, impactToken: token },
    ],
    [
      [
        'documents',
        'publish-all',
        'news',
        'article',
        '--version',
        '7',
        '--confirm-shared',
        '--impact-token',
        token,
      ],
      { expectedVersion: 7, confirmShared: true, impactToken: token },
    ],
    [
      [
        'revisions',
        'restore',
        'news',
        'article',
        'rev',
        '--version',
        '8',
        '--locale',
        'pl',
        '--include-shared',
      ],
      { expectedVersion: 8, locale: 'pl', includeShared: true },
    ],
  ]) {
    send.mockResolvedValueOnce(Response.json({ ok: true }))
    expect((await run(...args)).status).toBe(0)
    expect(JSON.parse(send.mock.calls.at(-1)[1].body)).toEqual(body)
  }
})
