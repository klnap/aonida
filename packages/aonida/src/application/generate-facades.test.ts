import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { Operation } from './instance.js'
import { z } from 'zod'
import { Module } from '../models/module-definition.js'
import { generateFacades, linkFacades, serverBindings } from './generate-facades.js'

test('uses active public methods without starting user services', () => {
  const inventory = Module({ name: 'inventory', api: { available: () => true } })
  const loans = Module({ name: 'loans', api: () => { throw new Error('not initialized') } })
  const { js, types, names } = serverBindings([
    loans(), inventory(), Module({ name: 'empty', api: {} })(),
    Module({ name: 'absent', api: { read: () => true } })({ enabled: false }),
  ])
  expect(names).toEqual(['inventory', 'loans'])
  expect(js).toContain('modules.get("inventory")["available"]')
  expect(js).toContain('modules.get("loans")[key]')
  expect(types).toContain('Readonly<API<"inventory">>')
  expect(types).not.toContain('absent')
  expect(js).not.toContain('not initialized')
})

test('links initial imports, updates changed files and protects unmanaged files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aonida-bindings-'))
  try {
    const file = join(directory, '.aonida', 'facades.js')
    await linkFacades(directory, ['auth', 'loans'])
    expect(await readFile(file, 'utf8')).toContain('export const loans')
    const registry = [Module({ name: 'loans', api: { approve: () => true } })()]
    await generateFacades(directory, registry, ['loans'])
    const before = await stat(file)
    await linkFacades(directory, ['loans'])
    expect(await generateFacades(directory, registry)).toBe(false)
    expect((await stat(file)).ino).toBe(before.ino)
    const extended = [Module({ name: 'loans', api: { approve: () => true, reject: () => false } })()]
    expect(await generateFacades(directory, extended)).toBe(true)
    expect(await generateFacades(directory, extended)).toBe(false)
    expect(await readFile(file, 'utf8')).toContain('["reject"]')
    await expect(generateFacades(directory, [], ['loans'])).rejects.toThrow(/No active module API/)
    await generateFacades(directory, [])
    expect(await readFile(file, 'utf8')).not.toContain('loans')
    for (const output of ['facades.d.ts', 'dashboard-facades.js', 'dashboard-facades.d.ts']) {
      expect(await readFile(join(directory, '.aonida', output), 'utf8')).not.toContain('loans')
    }
    expect(await generateFacades(directory, [])).toBe(false)
    await writeFile(file, 'custom')
    await expect(generateFacades(directory, registry)).rejects.toThrow(/unmanaged/)
    expect(await readFile(file, 'utf8')).toBe('custom')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('temporary links restore earlier bindings on failed or diagnostic loads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-cycle-'))
  try {
    const file = join(root, '.aonida', 'facades.js')
    const remove = await linkFacades(root, ['auth'])
    await remove?.()
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    await generateFacades(root, [])
    const baseline = await readFile(file, 'utf8')
    const restore = await linkFacades(root, ['inventory'])
    await generateFacades(root, [], [], false)
    expect(await readFile(file, 'utf8')).toContain('inventory')
    await restore?.()
    expect(await readFile(file, 'utf8')).toBe(baseline)
    const release = await linkFacades(root, ['inventory'])
    await writeFile(file, 'concurrent local edit')
    await release?.()
    expect(await readFile(file, 'utf8')).toBe('concurrent local edit')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Dashboard bindings expose only active Management methods and preserve wire types', async () => {
  const schema = {
    access: { permission: 'human' as const }, management: true as const,
    input: z.strictObject({ quantity: z.string().transform(Number) }),
    output: z.object({ units: z.number() }),
    run: () => { throw Error('private-implementation') },
  }
  const statistics = Operation.query(schema)
  const approve = Operation.mutation(schema)
  const loans = Module({ name: 'loans', api: { statistics, approve, hidden: Operation.query({ ...schema, management: false }) } })
  const directory = await mkdtemp(join(tmpdir(), 'aonida-dashboard-bindings-'))
  try {
    await generateFacades(directory, [loans(), Module({ name: 'absent', api: { statistics } })({ enabled: false })])
    const js = await readFile(join(directory, '.aonida/dashboard-facades.js'), 'utf8')
    const types = await readFile(join(directory, '.aonida/dashboard-facades.d.ts'), 'utf8')
    expect(js).toContain('useStatistics:')
    expect(js).toContain('useApprove:')
    expect(js).not.toMatch(/hidden|absent|private-implementation|permission|app.config/)
    expect(types).toContain('bindQuery<{ "quantity": string }, { "units": number }>')
    expect(types).toContain('bindMutation<')
    const conflict = Module({ name: 'loans', api: { approve, useApprove: statistics } })
    await expect(generateFacades(directory, [conflict()])).rejects.toThrow(/conflicting Dashboard/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('types only identical active named exports directly without changing runtime bindings', () => {
  const define = Module({ name: 'inventory', api: { available: () => true } })
  const inventory = define()
  const original = serverBindings([inventory])
  const direct = serverBindings([inventory], { inventory })
  expect(direct.js).toBe(original.js)
  expect(direct.types).toContain("typeof import('../app.config.js').inventory.api")
  expect(serverBindings([inventory], { inventory: define() })).toEqual(original)
  expect(serverBindings([inventory], { get inventory() { throw new Error('getter') } })).toEqual(original)
  const disabled = define({ enabled: false })
  expect(serverBindings([disabled], { inventory: disabled }).names).toEqual([])
})

test('a late unmanaged target leaves the entire previous generation and bootstrap intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-coherence-'))
  try {
    await generateFacades(root, [])
    const path = (file: string) => join(root, '.aonida', file)
    const snapshot = () => Promise.all(['facades.js', 'dashboard-facades.js', 'dashboard-facades.d.ts', 'facades.d.ts']
      .map(file => readFile(path(file), 'utf8')))
    await writeFile(path('facades.d.ts'), 'owned by the application')
    const before = await snapshot()
    const restore = await linkFacades(root, ['inventory'])
    const inventory = Module({ name: 'inventory', api: { available: () => true } })()
    try {
      await expect(generateFacades(root, [inventory])).rejects.toThrow(/unmanaged/)
    } finally { await restore?.() }
    expect(await snapshot()).toEqual(before)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('declaration-only changes invalidate consumers without rewriting server JavaScript', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-invalidate-'))
  try {
    const registry = [Module({ name: 'inventory', api: { available: () => true } })()]
    await generateFacades(root, registry)
    const file = join(root, '.aonida', 'facades.js')
    const before = await stat(file)
    const dashboard = join(root, '.aonida', 'dashboard-facades.d.ts')
    const expected = await readFile(dashboard, 'utf8')
    await writeFile(dashboard, expected + '// obsolete declaration\n')
    expect(await generateFacades(root, registry)).toBe(true)
    expect(await readFile(dashboard, 'utf8')).toBe(expected)
    expect((await stat(file)).ino).toBe(before.ino)
    expect(await generateFacades(root, registry)).toBe(false)
  } finally { await rm(root, { recursive: true, force: true }) }
})
