import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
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
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
