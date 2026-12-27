import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { Module } from '../models/module-definition.js'
import { generateFacades, linkFacades, serverBindings } from './generate-facades.js'

test('uses active public methods without starting user services', () => {
  const inventory = Module({ name: 'inventory', services: { available: () => true } })
  const loans = Module({ name: 'loans', services: { test() { throw new Error('not initialized') } } })
  const { js, types, names } = serverBindings([
    loans(), inventory(), Module({ name: 'empty', services: {} })(),
    Module({ name: 'absent', services: { read: () => true } })({ enabled: false }),
  ])
  expect(names).toEqual(['inventory', 'loans'])
  expect(js).toContain('module.get("inventory")["available"]')
  expect(js).toContain('module.get("loans")["test"]')
  expect(types).toContain('Readonly<API<"inventory">>')
  expect(types).not.toContain('absent')
  expect(js).not.toContain('not initialized')
})

test('links initial imports, updates changed files and protects unmanaged files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aonida-bindings-'))
  try {
    const file = join(directory, '.aonida', 'facades.js')
    await linkFacades(directory, ['module', 'loans'])
    expect(await readFile(file, 'utf8')).toContain('export const loans')
    const registry = [Module({ name: 'loans', services: { approve: () => true } })()]
    await generateFacades(directory, registry, ['loans'])
    const before = await stat(file)
    await linkFacades(directory, ['loans'])
    expect(await generateFacades(directory, registry)).toBe(false)
    expect((await stat(file)).ino).toBe(before.ino)
    const extended = [Module({ name: 'loans', services: { approve: () => true, reject: () => false } })()]
    expect(await generateFacades(directory, extended)).toBe(true)
    expect(await generateFacades(directory, extended)).toBe(false)
    expect(await readFile(file, 'utf8')).toContain('["reject"]')
    await expect(generateFacades(directory, [], ['loans'])).rejects.toThrow(/No active module API/)
    await generateFacades(directory, [])
    expect(await readFile(file, 'utf8')).not.toContain('loans')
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
    const remove = await linkFacades(root, ['module'])
    await remove?.()
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    await generateFacades(root, [])
    const baseline = await readFile(file, 'utf8')
    const restore = await linkFacades(root, ['inventory'])
    await generateFacades(root, [], [], false)
    expect(await readFile(file, 'utf8')).toContain('inventory')
    await restore?.()
    expect(await readFile(file, 'utf8')).toBe(baseline)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Dashboard bindings expose only active Management methods and preserve wire types', async () => {
  const { Operation } = await import('./instance.js')
  const { z } = await import('zod')
  const schema = {
    access: { permission: 'human' }, management: true,
    input: z.strictObject({ quantity: z.string().transform(Number) }),
    output: z.object({ units: z.number() }),
    run: () => { throw Error('private-implementation') },
  }
  const statistics = Operation.query(schema)
  const approve = Operation.mutation(schema)
  const loans = Module({ name: 'loans', services: { statistics, approve, hidden: Operation.query({ ...schema, management: false }) } })
  const directory = await mkdtemp(join(tmpdir(), 'aonida-dashboard-bindings-'))
  try {
    await generateFacades(directory, [loans(), Module({ name: 'absent', services: { statistics } })({ enabled: false })])
    const js = await readFile(join(directory, '.aonida/dashboard-facades.js'), 'utf8')
    const types = await readFile(join(directory, '.aonida/dashboard-facades.d.ts'), 'utf8')
    expect(js).toContain('useStatistics:')
    expect(js).toContain('useApprove:')
    expect(js).not.toMatch(/hidden|absent|private-implementation|permission|app.config/)
    expect(types).toContain('bindQuery<{ "quantity": string }, { "units": number }>')
    expect(types).toContain('bindMutation<')
    const conflict = Module({ name: 'loans', services: { approve, useApprove: statistics } })
    await expect(generateFacades(directory, [conflict()])).rejects.toThrow(/conflicting Dashboard/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('types only identical active named exports directly without changing runtime bindings', () => {
  const define = Module({ name: 'inventory', services: { available: () => true } })
  const inventory = define()
  const original = serverBindings([inventory])
  const direct = serverBindings([inventory], { inventory })
  expect(direct.js).toBe(original.js)
  expect(direct.types).toContain("typeof import('../app.config.js').inventory.services")
  expect(serverBindings([inventory], { inventory: define() })).toEqual(original)
  expect(serverBindings([inventory], { get inventory() { throw new Error('getter') } })).toEqual(original)
  const disabled = define({ enabled: false })
  expect(serverBindings([disabled], { inventory: disabled }).names).toEqual([])
})
