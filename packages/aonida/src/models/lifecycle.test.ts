import { expect, test } from 'vite-plus/test'
import { compileLifecycle, type Lifecycle } from './lifecycle.js'

test('drafts, autosave and history normalize independently', () => {
  expect(compileLifecycle()).toMatchObject({ drafts: false, revisions: false })
  expect(compileLifecycle({ drafts: true })).toMatchObject({ drafts: { autosave: { interval: 1200 } }, revisions: false })
  expect(compileLifecycle({ revisions: true })).toMatchObject({ drafts: false, revisions: { max: 0 } })
  expect(compileLifecycle({ drafts: { autosave: false }, revisions: { max: 50 } }))
    .toMatchObject({ drafts: { autosave: false }, revisions: { max: 50 } })
  expect(compileLifecycle({ drafts: { autosave: { interval: 1500 } } }).drafts).toEqual({ autosave: { interval: 1500 } })
})
test('invalid lifecycle settings fail closed', () => {
  for (const value of [null, [], 0, 'yes', { autosave: true }, { actions: null }, { actions: { read: true } },
    ...[undefined, null, 'false', 0, () => true, async () => true].map(value => ({ actions: { delete: value } })), { drafts: null }, { drafts: { autosave: null } },
    { revisions: {} }, { drafts: { interval: 2000 } }, ...[-1, 0.1, Infinity, '0', null].map(max => ({ revisions: { max } })),
    ...[249, 60001, 500.5, NaN, true].map(interval => ({ drafts: { autosave: { interval } } }))])
    expect(() => compileLifecycle(value as Lifecycle)).toThrow(/Invalid lifecycle/)
})

test('actions default to enabled only for supported operations and compile per model', () => {
  expect(compileLifecycle().actions).toEqual({ create: true, update: true, delete: true, restore: true })
  expect(compileLifecycle({ actions: { publish: true, delete: false } }, { singleton: true, localization: 'none' }).actions)
    .toEqual({ create: true, update: true })
  const actions = { update: true, delete: false }
  const first = compileLifecycle({ drafts: true, actions })
  actions.delete = true
  expect(first.actions).toMatchObject({ update: true, delete: false, duplicate: true, publish: true, unpublish: true, discardDraft: true })
  expect(compileLifecycle({ actions }).actions?.delete).toBe(true)
})
