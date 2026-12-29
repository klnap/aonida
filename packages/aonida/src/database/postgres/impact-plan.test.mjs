import { requiredFieldGuards } from './impact-guards.js'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../../application/app-services.js'
import { Model, text } from '../../models/declarations.js'
import { impactReport, migrationBaseline, migrationChanges, readBaseline } from './impact-plan.js'

function snapshot(required, owner) {
  const schema = compileAppSchema({ models: [Model({ name: 'story', schema: { headline: text({ required }) } })] })
  return migrationBaseline({ ...schema, ...(owner ? { owners: [{ owner, directory: 'changes', models: ['story'] }] } : {}) })
}

test('migration review separates ownership from published blockers and never counts missing evidence as zero', () => {
  const baseline = snapshot(false)
  expect(readBaseline(JSON.parse(JSON.stringify(baseline)))).toEqual(baseline)
  expect(readBaseline({ ...baseline, models: [] })).toBeUndefined()
  const next = snapshot(true, 'module:stories')
  const plan = migrationChanges(baseline, next)
  expect(plan.changes.map(change => change.risk)).toEqual(['owner', 'required'])
  expect(impactReport(plan)).toMatchObject({ status: 'unresolved', changes: [
    { status: 'safe' }, { status: 'unresolved', measurement: { reason: 'offline' } },
  ] })
  expect(impactReport(plan, new Map()).status).toBe('unresolved')
  const measured = records => impactReport(plan, new Map([['story.headline', { records, variants: records, drafts: 1 }]]))
  expect(measured(3)).toMatchObject({ status: 'blocked', changes: [
    { status: 'safe' }, { status: 'blocked', measurement: { evidence: 'exact', missingRecords: 3, drafts: 1 } },
  ] })
  expect(measured(0).status).toBe('safe')
  expect(measured(1).status).toBe('blocked')
  expect(migrationChanges(next, baseline).revision).not.toBe(plan.revision)
})

test('drops and structural rewrites stay unresolved with no matching measurement', () => {
  const previous = snapshot(false)
  const removed = migrationChanges(previous, { ...previous, models: [] })
  expect(impactReport(removed)).toMatchObject({ status: 'unresolved', changes: [{ risk: 'loss' }] })
  const changed = structuredClone(previous)
  changed.models[0].fields[0].unique = true
  expect(impactReport(migrationChanges(previous, changed))).toMatchObject({ status: 'unresolved', changes: [{ risk: 'rewrite' }] })
})

test('nullable and default changes are structural and reports omit default values', () => {
  const prior = snapshot(false)
  const schema = compileAppSchema({ models: [Model({ name: 'story', schema: {
    headline: text({ required: false, defaultValue: 'secret-sentinel' }),
  } })] })
  const next = migrationBaseline(schema)
  expect(JSON.stringify(next)).not.toContain('secret-sentinel')
  expect(impactReport(migrationChanges(prior, next)).status).toBe('unresolved')
  const altered = structuredClone(prior)
  altered.models[0].fields[0].nullable = true
  expect(impactReport(migrationChanges(prior, altered)).status).toBe('unresolved')
})

test('merging translations cannot select a winning locale or assume zero on a failed probe', () => {
  const prior = snapshot(false)
  const next = snapshot(false)
  prior.models[0].fields[0].localized = true
  next.models[0].fields[0].localized = false
  const plan = migrationChanges(prior, next)
  expect(impactReport(plan, undefined, new Map()).status).toBe('unresolved')
  expect(impactReport(plan, undefined, new Map([['story.headline', 0]])).status).toBe('unresolved')
  expect(impactReport(plan, undefined, new Map([['story.headline', 2]]))).toMatchObject({
    status: 'blocked', changes: [{ risk: 'loss', measurement: { evidence: 'exact', conflictingRecords: 2 } }],
  })
})

test('new required fields on existing models need a staged backfill before generation', () => {
  const prior = snapshot(false)
  const next = compileAppSchema({ models: [Model({ name: 'story', schema: {
    headline: text({ required: false }), summary: text({ required: true }),
  } })] })
  expect(() => requiredFieldGuards(next, prior)).toThrow('backfill')
  const empty = migrationBaseline(compileAppSchema({ models: [] }))
  expect(requiredFieldGuards(next, empty).size).toBe(0)
})
