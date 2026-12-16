import { expect, test } from 'vite-plus/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { classify, perspectives } from '../testing/behavior.mjs'

test('only unchanged reviewed presentation can leave the behavioral denominator', () => {
  const path = 'packages/aonida/src/dashboard/components/ui/skeleton.tsx'
  const source = readFileSync(path, 'utf8')
  expect(classify(path, source).included).toBe(false)
  expect(classify(path, source + '\nexport const mayPublish = user => user.admin').included).toBe(
    true,
  )
  expect(
    classify(
      'packages/modules/auth/dashboard/check.tsx',
      'export const view = auth => auth ? <Panel/> : null',
    ).included,
  ).toBe(true)
  expect(classify('other.tsx', source).included).toBe(true)
})

test('global accounting retains untouched wrappers and every mixed statement', () => {
  const a = resolve('packages/aonida/src/dashboard/components/ui/skeleton.tsx')
  const b = resolve('packages/aonida/src/dashboard/app/dashboard.tsx')
  const sample = (path, count) => ({
    path,
    s: { 0: count },
    statementMap: { 0: { start: { line: 1 } } },
    f: {},
    fnMap: {},
    b: {},
    branchMap: {},
  })
  const { inventory, metrics } = perspectives(
    { [a]: sample(a, 0), [b]: sample(b, 1) },
    process.cwd(),
  )
  expect(inventory).toHaveLength(2)
  expect(metrics.global.lines).toEqual({ covered: 1, total: 2, missed: 1, percent: 50 })
  expect(metrics.behavior.lines.total).toBe(1)
  expect(metrics['interactive-or-mixed'].statements.total).toBe(1)
})
