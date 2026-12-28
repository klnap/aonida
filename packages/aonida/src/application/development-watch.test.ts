import { expect, test } from 'vite-plus/test'
import { developmentChangeRequiresWorkerRestart } from './development-watch.js'

test('browser translations use HMR while server configuration and catalogs restart the worker', () => {
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/dashboard/i18n/en.ts')).toBe(false)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/app.config.ts')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/dashboard/index.tsx')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/notifications/emails/i18n/en.ts')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/notifications/sms/i18n/pl.ts')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('.env.local')).toBe(true)
  expect(developmentChangeRequiresWorkerRestart('modules/editorial/models/article.ts')).toBe(false)
})
