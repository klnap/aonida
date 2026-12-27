import { expect, test } from 'vite-plus/test'
import { featureDiagnostic, forbiddenDashboardImport } from './feature-discovery.js'
import { dashboardImportIsServerOnly } from './dashboard-build.js'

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
