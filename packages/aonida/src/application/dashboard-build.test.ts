import { expect, test, vi } from 'vite-plus/test'
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { featureDiagnostic, forbiddenDashboardImport } from './feature-discovery.js'
import { dashboardImportIsServerOnly, dashboardTranslationHmr } from './dashboard-build.js'

test('browser boundary rejects notification templates and sensitive files', () => {
  expect(dashboardImportIsServerOnly('/project/modules/editorial/notifications/emails/i18n/en.ts')).toBe(true)
  expect(dashboardImportIsServerOnly('/project/.aonida/i18n-server.ts')).toBe(true)
  expect(dashboardImportIsServerOnly('C:\\project\\modules\\editorial\\notifications\\sms\\welcome.tsx')).toBe(true)
  expect(dashboardImportIsServerOnly('/project/app.config.ts')).toBe(true)
  expect(dashboardImportIsServerOnly('/project/modules/editorial/services/inventory.ts')).toBe(true)
  expect(dashboardImportIsServerOnly('@aonida/modules/notifications')).toBe(true)
  expect(dashboardImportIsServerOnly('@aonida/modules/notifications/dashboard/notifications/notifications.js')).toBe(false)
  expect(dashboardImportIsServerOnly('@aonida/modules/browser')).toBe(false)
  expect(dashboardImportIsServerOnly('@aonida/modules/private-runtime')).toBe(true)
  expect(dashboardImportIsServerOnly('/project/.env.production')).toBe(true)
  expect(dashboardImportIsServerOnly('/project/modules/editorial/dashboard/index.tsx')).toBe(false)
})

test('reports the forbidden import and its source without exposing arbitrary errors or URL queries', () => {
  const error = forbiddenDashboardImport('@aonida/modules/notifications?token=private', 'modules/editorial/dashboard/index.tsx')
  expect(featureDiagnostic(error)).toBe('Server import @aonida/modules/notifications is unavailable in the Dashboard (imported from modules/editorial/dashboard/index.tsx).')
  expect(featureDiagnostic(new Error('private'))).toBeUndefined()
})

test('Dashboard catalog edits refresh browser resources through HMR', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-dashboard-catalog-'))
  const file = join(root, 'modules/orders/dashboard/i18n/en.ts')
  try {
    await mkdir(join(root, 'modules/orders/dashboard/i18n'), { recursive: true })
    await writeFile(join(root, 'app.config.ts'),
      "import { Config } from 'aonida'\nimport Orders from './modules/orders/index.ts'\nexport default Config({ modules: [Orders] })")
    await writeFile(join(root, 'modules/orders/index.ts'),
      "import { Module } from 'aonida'\nexport default Module({ name: 'orders' })")
    await writeFile(file, "export default { save: 'Save', cancel: 'Cancel' }\n")
    const features = {
      manifest: { version: 1, entries: [] },
      resolved: [{ owner: 'module:orders', kind: 'translation', name: 'en', environment: 'browser', source: 'modules/orders/dashboard/i18n/en.ts', file, channel: 'dashboard' }],
    } as never
    const plugin = dashboardTranslationHmr({ modules: [{ name: 'orders', dashboardTranslations: { en: { save: 'Custom' } } }] } as never, root, features)
    const send = vi.fn()
    const emit = vi.fn()
    let raw: ((event: string, file: string | undefined, details: { watchedPath: string }) => Promise<void>) | undefined
    const update = (eventFile = file, type = 'update') => {
      const hook = plugin.hotUpdate
      if (!hook) throw new Error('Dashboard translation HMR hook is missing.')
      const handler = typeof hook === 'function' ? hook : hook.handler
      return handler.call({ environment: { name: 'client' } } as never, {
        type,
        file: eventFile,
        modules: [],
        timestamp: Date.now(),
        read: () => readFile(file, 'utf8'),
        server: { watcher: { add: vi.fn(), emit }, ws: { send } },
      } as never)
    }
    await update()
    expect(send.mock.calls[0]![0]).toMatchObject({
      data: { moduleTranslations: { en: { modules: { orders: { save: 'Custom', cancel: 'Cancel' } } } } },
    })
    send.mockClear()
    await writeFile(file, "export default { save: 'Store', cancel: 'Close' }\n")
    const result = await update()
    expect(result).toEqual([])
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: 'custom', event: 'aonida:dashboard-translations',
      data: expect.objectContaining({
        moduleTranslations: { en: { modules: { orders: { save: 'Custom', cancel: 'Close' } } } },
      }),
    }))
    send.mockClear()
    const temporary = file + '.tmp'
    const backup = file + '.bak'
    await writeFile(temporary, "export default { save: 'Renamed', cancel: 'Done' }\n")
    await rename(file, backup)
    await update(backup, 'create')
    await rename(temporary, file)
    await rm(backup)
    await update(temporary, 'create')
    expect(await readFile(join(root, '.aonida/i18n-dashboard.ts'), 'utf8')).toContain('Renamed')
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: 'custom', event: 'aonida:dashboard-translations',
      data: expect.objectContaining({
        moduleTranslations: { en: { modules: { orders: { save: 'Custom', cancel: 'Done' } } } },
      }),
    }))

    // No Vite event for this replacement. The registered file still needs a refresh.
    const configure = plugin.configureServer!
    const close = plugin.closeBundle!
    try {
      await (typeof configure === 'function' ? configure : configure.handler).call(
        {} as never, { watcher: {
          add: vi.fn(), emit,
          on: (event: string, listener: unknown) => {
            if (event === 'raw') raw = listener as typeof raw
          },
          off: vi.fn(),
        } } as never)
      await writeFile(temporary, "export default { save: 'Replaced' }")
      await rename(temporary, file)
      await raw?.('rename', 'en.ts', { watchedPath: join(root, 'modules/orders/dashboard/i18n') })
      expect(emit.mock.calls).toEqual([['change', file]])
      await raw?.('rename', undefined, { watchedPath: join(root, 'modules/orders/dashboard/i18n') })
      expect(emit).toHaveBeenCalledTimes(1)
    } finally {
      await (typeof close === 'function' ? close : close.handler).call({} as never)
    }
  } finally { await rm(root, { force: true, recursive: true }) }
})

test('Dashboard locale membership follows registered owners and recovers after invalid additions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-dashboard-membership-'))
  const directory = join(root, 'modules/orders/dashboard/i18n')
  const file = join(directory, 'pl.ts')
  try {
    await mkdir(directory, { recursive: true })
    await writeFile(join(root, 'app.config.ts'), "import { Config } from 'aonida'\nimport Orders from './modules/orders/index.js'\nexport default Config({ modules: [Orders] })")
    await writeFile(join(root, 'modules/orders/index.ts'), "export default Module({ name: 'orders' })")
    await writeFile(join(directory, 'en.ts'), "export default { save: 'Save' }")
    const plugin = dashboardTranslationHmr({ modules: [{ name: 'orders' }] } as never, root,
      { manifest: { version: 1, entries: [] }, resolved: [] })
    const send = vi.fn()
    const emit = vi.fn()
    let raw: ((event: string, file: string | undefined, details: { watchedPath: string }) => Promise<void>) | undefined
    const configure = plugin.configureServer!
    const close = plugin.closeBundle!
    const hook = plugin.hotUpdate!
    const handler = typeof hook === 'function' ? hook : hook.handler
    const update = (type: string) => handler.call({ environment: { name: 'client' } } as never,
      { type, file, server: { watcher: { add: vi.fn(), emit }, ws: { send } } } as never)
    const manifest = () => readFile(join(root, '.aonida/features.json'), 'utf8')
    try {
      await (typeof configure === 'function' ? configure : configure.handler).call(
        {} as never, { watcher: {
          add: vi.fn(), emit,
          on: (event: string, listener: unknown) => {
            if (event === 'raw') raw = listener as typeof raw
          },
          off: vi.fn(),
        } } as never)
      await writeFile(file, "export default { save: 123 }")
      await expect(update('create')).rejects.toThrow()
      expect(send).not.toHaveBeenCalled()
      await writeFile(file, "export default { save: 'Zapisz' }")
      await update('update')
      expect(await manifest()).toContain('dashboard/i18n/pl.ts')
      expect(send.mock.calls[0]![0].data.moduleTranslations.pl.modules.orders.save).toBe('Zapisz')

      // The new manifest entry must be watched even if its next edit is only an atomic rename.
      const temporary = file + '.tmp'
      await writeFile(temporary, "export default { save: 'Nowe' }")
      await rename(temporary, file)
      await raw?.('rename', 'pl.ts', { watchedPath: directory })
      expect(emit.mock.calls).toEqual([['change', file]])

      await rm(file)
      await update('delete')
      expect(await manifest()).not.toContain('dashboard/i18n/pl.ts')
      expect(send.mock.calls[1]![0].data.moduleTranslations.pl).toBeUndefined()

      // Removing a locale also removes its file watcher.
      await writeFile(temporary, "export default { save: 'Wznowione' }")
      await rename(temporary, file)
      await raw?.('rename', 'pl.ts', { watchedPath: directory })
      expect(emit).toHaveBeenCalledTimes(1)
    } finally {
      await (typeof close === 'function' ? close : close.handler).call({} as never)
    }
  } finally { await rm(root, { force: true, recursive: true }) }
})
