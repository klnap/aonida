import { expect, test, vi } from 'vite-plus/test'
import { DevelopmentHost } from './development-host.js'
import { developmentChangeRequiresWorkerRestart } from './development-watch.js'

test('browser translation edits preserve the active worker and its pool', async () => {
  const pool = { close: vi.fn(async () => {}) }
  const start = vi.fn(async () => pool)
  const host = new DevelopmentHost(start)
  const active = await host.acquire()

  if (developmentChangeRequiresWorkerRestart('modules/editorial/dashboard/i18n/en.ts')) host.invalidate()

  expect(await host.acquire()).toBe(active)
  expect(active?.resource).toBe(pool)
  expect(start).toHaveBeenCalledTimes(1)
  expect(pool.close).not.toHaveBeenCalled()
  await host.close()
  expect(pool.close).toHaveBeenCalledTimes(1)
})

test('browser translations use HMR while server configuration and catalogs restart the worker', () => {
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/dashboard/i18n/en.ts')).toBe(false)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/app.config.ts')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/dashboard/index.tsx')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/notifications/emails/i18n/en.ts')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/notifications/sms/i18n/pl.ts')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('.env.local')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/models/article.ts')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/dashboard/components/editor.tsx')).toBe(false)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/dashboard/components/editor.test.tsx')).toBe(false)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/modules/services/search.ts')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/package.json')).toBe(false)
})
