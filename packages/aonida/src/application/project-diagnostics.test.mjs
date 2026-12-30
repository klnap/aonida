import { expect, test, vi } from 'vite-plus/test'
import { mkdir, mkdtemp, readFile, writeFile, rm, chmod, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fieldCatalog, describeParser, installedVersion } from './cli-discovery.js'
import { updateAgentRules, InvalidAgentMarkers } from './agent-rules.js'

async function inProject(run) {
  const root = await mkdtemp(join(tmpdir(), 'project-diagnostics-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('discovery exposes nested public shapes without examples, defaults or private schema metadata', async () => {
  expect(await installedVersion()).toBe(
    JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version,
  )
  const author = {
    name: 'authors',
    type: 'relationship',
    relationTo: 'people',
    hasMany: true,
    required: true,
    localized: false,
  }
  const fields = fieldCatalog([
    {
      name: 'body',
      type: 'blocks',
      required: false,
      localized: true,
      blocks: [
        { id: 'byline', fields: [{ ...author, defaultValue: 'hidden' }], description: 'private' },
      ],
    },
  ])
  expect(fields).toEqual([
    {
      name: 'body',
      type: 'blocks',
      required: false,
      localized: true,
      blocks: [{ id: 'byline', fields: [author] }],
    },
  ])
  const parser = {
    toJSONSchema({ io }) {
      return {
        type: 'object',
        properties: {
          [io]: { type: 'array', items: { type: 'string', enum: ['hidden'], default: 'private' } },
          data: { $ref: '#/$defs/private' },
        },
        required: [io, 'unknown'],
        examples: ['secret'],
      }
    },
  }
  for (const io of ['input', 'output'])
    expect(describeParser(parser, io)).toEqual({
      type: 'object',
      properties: { [io]: { type: 'array', items: { type: 'string' } }, data: { type: 'opaque' } },
      required: [io],
    })
  expect(describeParser(undefined, 'input')).toBeNull()
  for (const toJSONSchema of [
    () => {
      throw new Error('private')
    },
    () => ({ type: 'object', properties: { 'invalid name': { type: 'string' } } }),
    () => ({
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 130 }, (_, i) => [i, { type: 'string' }]),
      ),
    }),
  ])
    expect(describeParser({ toJSONSchema }, 'output')).toEqual({ type: 'opaque' })
})

test('managed project instructions retain owner content and reject ambiguous replacement boundaries', () =>
  inProject(async (root) => {
    const path = join(root, 'AGENTS.md')
    const read = () => readFile(path, 'utf8')
    await updateAgentRules(root)
    const block = await read()
    const first = '<!-- BEGIN:aonida-agent-rules -->',
      last = '<!-- END:aonida-agent-rules -->'
    expect(block).toContain(first)
    await writeFile(path, 'Project notes')
    await updateAgentRules(root)
    expect(await read()).toBe('Project notes\n\n' + block)
    await writeFile(path, 'Before\n' + first + '\nOld\n' + last + '\nAfter')
    await updateAgentRules(root)
    await updateAgentRules(root)
    expect(await read()).toBe('Before\n' + block + 'After')
    await writeFile(path, first + '\nPrevious version\n' + last + '\n')
    await updateAgentRules(root)
    expect(await read()).toBe(block)
    for (const invalid of [
      first,
      last,
      last + first,
      block + block,
      [first, first, last],
      [first, last, last],
      [last, first],
      ['Example ' + first, last],
      [first, last + ' inline'],
    ].map((value) => (Array.isArray(value) ? value.join('\n') : value))) {
      await writeFile(path, invalid)
      await expect(updateAgentRules(root)).rejects.toThrow(/malformed or duplicate/)
      expect(await read()).toBe(invalid)
    }
  }))

test('development status filters source positions on write and read', () =>
  inProject(async root => {
    const { developmentStatus, recordDevelopment } = await import('./development-status.js')
    const path = join(root, '.aonida', 'development.json')
    const location = { file: 'src/app.config.ts', line: 12, column: 3 }
    const attempt = { phase: 'configuration', code: 'SOURCE_SYNTAX_ERROR' }
    await recordDevelopment({ ...attempt, diagnostic: { location: { ...location, text: 'secret-sentinel' } } }, root)
    expect((await developmentStatus(root)).diagnostic.location).toEqual(location)
    const saved = await readFile(path, 'utf8')
    expect(saved).not.toContain('secret-sentinel')
    for (const invalid of [
      ...['/home/private.ts', 'C:\\private.ts', '../private.ts', 'src/../private.ts', '.aonida/private.ts',
        'src/node_modules/private.ts', 'config.ts?token=private', 'private.env', 'x'.repeat(241) + '.ts', 42]
        .map(file => ({ ...location, file })),
      { ...location, line: 0 }, { ...location, column: 1.5 }, null,
    ]) {
      await recordDevelopment({ ...attempt, diagnostic: { location: invalid } }, root)
      expect(JSON.parse(await readFile(path, 'utf8'))).not.toHaveProperty('location')
      await writeFile(path, JSON.stringify({ ...JSON.parse(saved), location: invalid }))
      expect((await developmentStatus(root)).diagnostic).not.toHaveProperty('location')
    }
  }))

test('development recovery distinguishes a resolved restart from stale or untrusted status files', () =>
  inProject(async (root) => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
    vi.stubEnv('AONIDA_DEV_SUPERVISOR', String(process.pid))
    try {
      const { developmentStatus, recordDevelopment } = await import('./development-status.js')
      const path = join(root, '.aonida', 'development.json')
      const otherRoot = join(root, 'other-app')
      expect((await developmentStatus()).status).toBe('unavailable')
      expect((await developmentStatus(otherRoot)).status).toBe('unavailable')
      await recordDevelopment({ phase: 'configuration', code: 'MISSING_DEPENDENCY', diagnostic: {
        code: 'MISSING_DEPENDENCY', severity: 'error', capability: 'application', status: 'misconfigured',
        phase: 'configuration', owner: 'orders', declarationPath: 'modules.required',
        dependencyChain: ['orders', 'inventory'], message: 'secret-sentinel',
        remediation: 'secret-sentinel',
      } })
      expect(await readFile(path, 'utf8')).not.toContain('secret-sentinel')
      expect(await developmentStatus()).toMatchObject({
        status: 'failed', diagnostic: { owner: 'orders', dependencyChain: ['orders', 'inventory'] },
      })
      expect((await developmentStatus(otherRoot)).status).toBe('unavailable')
      for (const [phase, code, status] of [
        ['configuration', 'INVALID_CONFIG', 'failed'],
        ['startup', undefined, 'starting'],
        ['ready', undefined, 'resolved'],
        ['ready', undefined, 'current'],
      ]) {
        await recordDevelopment({ phase, code })
        expect(await developmentStatus()).toMatchObject({ phase, status })
      }
      await recordDevelopment({ phase: 'configuration', code: 'INVALID_CONFIG', revision: 3, activeRevision: 1, workerPid: process.pid })
      expect(await developmentStatus()).toMatchObject({
        status: 'failed', revision: 3, activeRevision: 1, workerPid: process.pid, runtime: 'last_started',
      })
      await recordDevelopment({ phase: 'configuration', revision: 4 })
      await recordDevelopment({ phase: 'ready', revision: 3, activeRevision: 3, workerPid: process.pid })
      expect(await developmentStatus()).toMatchObject({ status: 'starting', phase: 'configuration', revision: 4 })
      expect(await developmentStatus()).not.toHaveProperty('activeRevision')
      await recordDevelopment({ phase: 'ready', revision: 5, activeRevision: 5, workerPid: 2147483647 })
      expect(await developmentStatus()).toMatchObject({ status: 'stale', runtime: 'unknown', revision: 5 })
      await recordDevelopment({ phase: 'ready', revision: 4, activeRevision: 4, workerPid: process.pid })
      expect(await developmentStatus()).not.toHaveProperty('activeRevision')
      await recordDevelopment({ phase: 'ready', revision: 6, activeRevision: 6, workerPid: process.pid })
      expect(await developmentStatus()).toMatchObject({ status: 'current', activeRevision: 6 })
      await mkdir(path + '.lock')
      await writeFile(join(path + '.lock', '2147483647-' + crypto.randomUUID()), '')
      await Promise.all(Array.from({ length: 64 }, (_, index) =>
        recordDevelopment({ phase: 'ready', revision: 7 + index, activeRevision: 7 + index, workerPid: process.pid })))
      expect(await developmentStatus()).toMatchObject({ status: 'current', revision: 70, activeRevision: 70 })
      expect(await readdir(join(root, '.aonida'))).toEqual(['development.json'])
      await chmod(path, 0o644)
      expect((await developmentStatus()).status).toBe('unavailable')
      await chmod(path, 0o600)
      const attempt = { phase: 'ready', pid: process.pid, time: Date.now() }
      for (const change of [
        { code: 'private message' },
        { phase: 'unknown' },
        { pid: -1 },
        { time: Date.now() + 86400000 },
      ]) {
        await writeFile(path, JSON.stringify({ ...attempt, ...change }))
        expect((await developmentStatus()).status).toBe('unavailable')
      }
      await writeFile(path, JSON.stringify({ ...attempt, time: Date.now() - 86401000 }))
      expect(await developmentStatus()).toMatchObject({ status: 'stale', runtime: 'unknown' })
    } finally {
      cwd.mockRestore()
      vi.unstubAllEnvs()
    }
  }))

test('upgrading a CRLF project preserves Unicode, mode and the original inode on a second pass', () =>
  inProject(async (root) => {
    const { stat } = await import('node:fs/promises')
    const file = join(root, 'AGENTS.md')
    await updateAgentRules(root)
    const expected =
      'Zażółć\r\n' + (await readFile(file, 'utf8')).replaceAll('\n', '\r\n') + '尾\r\n'
    await writeFile(file, expected.replace('Version-matched', 'Old'))
    await chmod(file, 0o640)
    await updateAgentRules(root)
    expect(await readFile(file, 'utf8')).toBe(expected)
    const before = await stat(file)
    expect(before.mode & 0o777).toBe(0o640)
    await updateAgentRules(root)
    expect((await stat(file)).ino).toBe(before.ino)
  }))

test.each(['symbolic', 'hard', 'readonly', 'binary'])(
  'refuses %s instruction targets without changing owner bytes',
  (kind) =>
    inProject(async (root) => {
      const { link, symlink } = await import('node:fs/promises')
      const file = join(root, 'AGENTS.md')
      const owner = join(root, 'owner')
      const bytes = kind === 'binary' ? Buffer.from([255, 254, 1]) : Buffer.from('Keep')
      await writeFile(owner, bytes)
      if (kind === 'symbolic') await symlink(owner, file)
      else if (kind === 'hard') await link(owner, file)
      else await writeFile(file, bytes)
      if (kind === 'readonly') await chmod(file, 0o444)
      await expect(updateAgentRules(root)).rejects.toThrow()
      expect(await readFile(owner)).toEqual(bytes)
      expect(await readFile(file)).toEqual(bytes)
    }),
)

test('inline marker examples cannot claim intervening owner notes', () =>
  inProject(async (root) => {
    const file = join(root, 'AGENTS.md')
    const text =
      'Use `<!-- BEGIN:aonida-agent-rules -->`\nOwner data\nand `<!-- END:aonida-agent-rules -->`'
    await writeFile(file, text)
    await expect(updateAgentRules(root)).rejects.toBeInstanceOf(InvalidAgentMarkers)
    expect(await readFile(file, 'utf8')).toBe(text)
  }))
