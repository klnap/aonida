import { expect, test } from 'vite-plus/test'
import { compileLifecycle, type Lifecycle } from './lifecycle.js'

test('drafts, autosave and history normalize independently', () => {
  expect(compileLifecycle()).toEqual({ drafts: false, revisions: false })
  expect(compileLifecycle({ drafts: true })).toEqual({ drafts: { autosave: { interval: 1200 } }, revisions: false })
  expect(compileLifecycle({ revisions: true })).toEqual({ drafts: false, revisions: { max: 0 } })
  expect(compileLifecycle({ drafts: { autosave: false }, revisions: { max: 50 } }))
    .toEqual({ drafts: { autosave: false }, revisions: { max: 50 } })
  expect(compileLifecycle({ drafts: { autosave: { interval: 1500 } } }).drafts).toEqual({ autosave: { interval: 1500 } })
})
test('invalid lifecycle settings fail closed', () => {
  for (const value of [null, [], 0, 'yes', { autosave: true }, { drafts: null }, { drafts: { autosave: null } },
    { revisions: {} }, { drafts: { interval: 2000 } }, ...[-1, 0.1, Infinity, '0', null].map(max => ({ revisions: { max } })),
    ...[249, 60001, 500.5, NaN, true].map(interval => ({ drafts: { autosave: { interval } } }))])
    expect(() => compileLifecycle(value as Lifecycle)).toThrow(/Invalid lifecycle/)
})
