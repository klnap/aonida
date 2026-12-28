import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { catalogDiagnostic, mergeDashboardDefaults, writeTranslationCatalogs } from './translation-catalogs.js'

test('generates portable typed catalog maps with browser and server channels separated', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-i18n-'))
  try {
    const files = ['modules/orders/dashboard/i18n/en.ts', 'modules/orders/dashboard/i18n/pl.ts',
      'modules/orders/notifications/emails/i18n/en.ts']
    for (const file of files) {
      const path = join(root, file)
      await mkdir(join(path, '..'), { recursive: true })
      await writeFile(path, 'export default {} as const')
    }
    const resolved = files.map((file, index) => ({
      owner: 'module:orders', kind: 'translation' as const, name: index === 1 ? 'pl' : 'en',
      environment: index < 2 ? 'browser' as const : 'server' as const,
      channel: index < 2 ? 'dashboard' as const : 'email' as const, source: file, file: join(root, file),
    }))
    const defaults = await writeTranslationCatalogs(root, { manifest: { version: 1, entries: [] }, resolved })
    expect(defaults).toEqual({ orders: { en: {}, pl: {} } })
    const dashboard = await readFile(join(root, '.aonida/i18n-dashboard.ts'), 'utf8')
    const server = await readFile(join(root, '.aonida/i18n-server.ts'), 'utf8')
    expect(dashboard).toContain('dashboard/i18n/en.ts')
    expect(dashboard).toContain('dashboard/i18n/pl.ts')
    expect(dashboard).not.toContain('notifications/emails')
    expect(server).toContain('notifications/emails/i18n/en.ts')
    expect(server).not.toContain('dashboard/i18n')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('requires a default English catalog for each discovered channel', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-i18n-'))
  try {
    const file = join(root, 'orders/pl.ts')
    await mkdir(join(root, 'orders'), { recursive: true })
    await writeFile(file, 'export default {}')
    await expect(writeTranslationCatalogs(root, { manifest: { version: 1, entries: [] }, resolved: [
      { owner: 'module:orders', kind: 'translation', name: 'pl', environment: 'browser', channel: 'dashboard', source: 'orders/pl.ts', file },
    ] })).rejects.toThrow('Missing English')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('rejects invalid placeholders before replacing generated catalogs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-i18n-'))
  try {
    const resolved = ['en', 'pl'].map(name => ({
      owner: 'module:orders', kind: 'translation' as const, name,
      environment: 'browser' as const, channel: 'dashboard' as const,
      source: name + '.ts', file: join(root, name + '.ts'),
    }))
    await writeFile(join(root, 'en.ts'), "export default { subject: 'Order {{number}}' }")
    await writeFile(join(root, 'pl.ts'), "export default { subject: 'Order {{orderId}}' }")
    await mkdir(join(root, '.aonida'))
    const output = join(root, '.aonida/i18n-dashboard.ts')
    await writeFile(output, 'previous')
    const generate = () => writeTranslationCatalogs(root, { manifest: { version: 1, entries: [] }, resolved })
    expect(await generate().catch(catalogDiagnostic)).toMatch(/pl\.ts.*module:orders.dashboard.pl.subject.*interpolation/)
    await writeFile(join(root, 'pl.ts'), "export default { shipped: { subject: ' ' } }")
    expect(await generate().catch(catalogDiagnostic)).toMatch(/pl\.ts.*module:orders.dashboard.pl.shipped.subject.*non-empty/)
    await writeFile(join(root, 'pl.ts'), "export default { get subject() { throw Error('private value') } }")
    expect(await generate().catch(catalogDiagnostic)).toBe('pl.ts: invalid module:orders.dashboard.pl dictionary. Use a default export with nested plain text messages.')
    await writeFile(join(root, 'pl.ts'), "throw Error('private import failure')")
    expect(await generate().catch(catalogDiagnostic)).toBeUndefined()
    expect(await readFile(output, 'utf8')).toBe('previous')
    await writeFile(join(root, 'pl.ts'), "export default { subject: 'Zamówienie {{number}}' }")
    await writeTranslationCatalogs(root, { manifest: { version: 1, entries: [] }, resolved })
    const generated = await readFile(output, 'utf8')
    expect(generated).toContain('module:orders:dashboard')
    expect(generated).toContain('catalog0En as {"subject":"Order {{number}}"}')
    await writeFile(join(root, 'en.ts'), "export default { subject: 'Order {{id}}' }")
    await writeFile(join(root, 'pl.ts'), "export default { subject: 'Zamówienie {{id}}' }")
    await writeTranslationCatalogs(root, { manifest: { version: 1, entries: [] }, resolved })
    const refreshed = await readFile(output, 'utf8')
    expect(refreshed).toContain('catalog0En as {"subject":"Order {{id}}"}')
    expect(refreshed).not.toContain('{{number}}')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('explicit module messages override conventional defaults without losing sibling keys', () => {
  const defaults = { en: { shipped: { subject: 'Shipped', action: 'View' } } }
  expect(mergeDashboardDefaults(defaults, { en: { shipped: { action: 'Open' } } }))
    .toEqual({ en: { shipped: { subject: 'Shipped', action: 'Open' } } })
  expect(defaults.en.shipped.action).toBe('View')
  expect(() => mergeDashboardDefaults(defaults, { 'pt-BR': {}, 'pt-br': {} })).toThrow('more than once')
})

test('development validates fresh browser dictionaries outside the serving thread', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-dev-i18n-'))
  try {
    const file = join(root, 'en.ts')
    await writeFile(file, `import { isMainThread } from 'node:worker_threads'
      if (isMainThread) throw new Error('Imported by the watched host')
      export default { save: 'Save' }`)
    const program = `
      import { writeTranslationCatalogs, catalogDiagnostic } from './translation-catalogs.ts'
      import { writeFile } from 'node:fs/promises'
      const { root, file } = JSON.parse(process.env.CATALOG_INPUT)
      const generate = () => writeTranslationCatalogs(root, { resolved: [{
        kind: 'translation', owner: 'module:orders', channel: 'dashboard', source: 'en.ts', name: 'en', file,
      }] })
      const before = await generate()
      await writeFile(file, "throw new Error('private details')")
      const failure = await generate().then(() => null, catalogDiagnostic)
      await writeFile(file, "export default { save: 'Submit' }")
      console.log(JSON.stringify([before.orders.en.save, failure, (await generate()).orders.en.save]))
    `
    const output = execFileSync('bun', ['-e', program], {
      cwd: import.meta.dirname, encoding: 'utf8',
      env: { ...process.env, AONIDA_DEV_SUPERVISOR: String(process.pid), CATALOG_INPUT: JSON.stringify({ root, file }) },
    })
    expect(JSON.parse(output)).toEqual(['Save', 'Dashboard translations could not be loaded.', 'Submit'])
  } finally { await rm(root, { recursive: true, force: true }) }
})
