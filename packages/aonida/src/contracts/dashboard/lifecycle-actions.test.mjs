import { expect, test } from 'vite-plus/test'
import { compileLifecycle } from '../../models/lifecycle.js'
import { dashboardActions } from './collection.js'

test('Dashboard combines static actions with actor restrictions without hiding independent transitions', () => {
  const model = { publishing: true, lifecycle: compileLifecycle({ drafts: true, actions: {
    update: false, create: false, duplicate: true, delete: false, discardDraft: false,
  } }) }
  expect(dashboardActions(model)).toEqual({ update: false, create: false, duplicate: false, delete: false,
    publish: true, unpublish: true, restore: false, discardDraft: false })
  expect(dashboardActions({ ...model, access: { publication: false } }).publish).toBe(false)
  expect(dashboardActions({ publishing: false, lifecycle: compileLifecycle({ actions: { publish: true } }) }).publish).toBe(false)
  expect(dashboardActions({ ...model, singleton: true, lifecycle: compileLifecycle({ drafts: true }) }).duplicate).toBe(false)
})
