import { expect, test } from 'vite-plus/test'
import { discover, parseArguments, resolveChangedPaths, targetsFor } from './affected.mjs'

test('mixed fallback keeps uncovered lint and checks tooling formatting once', () => {
  const paths = ['packages/sdk/src/index.ts', 'vite.config.ts', 'tooling/maintainers/affected.mjs']
  const plan = discover({ paths })
  expect(plan.tasks.map((task) => task.id)).toContain('@aonida/sdk:lint')
  expect(plan.checks.filter(({ args }) => args[2] === 'check:tooling')).toHaveLength(1)
  expect(plan.checks.some(({ args }) => args[1] === 'fmt')).toBe(false)
  expect(plan.checks.find(({ args }) => args[1] === 'lint')?.args.slice(2)).toEqual([
    'tooling/maintainers/affected.mjs',
    'vite.config.ts',
  ])
}, 30000)

test('explicit ranges reject ambiguous arguments and an empty diff has no tasks', () => {
  for (const args of [
    ['--head', 'HEAD'],
    ['--base', 'A', '--base=B'],
    ['--base='],
    ['--unknown'],
    ['--full', '--base', 'HEAD'],
  ])
    expect(() => parseArguments(args)).toThrow()
  expect(discover({ paths: [] })).toMatchObject({ status: 'no-changes', tasks: [], checks: [] })
  expect(() => discover({ paths: ['new\nfile'] })).toThrow()
})

test('an Auth unit edit schedules its source suite without provider builds', () => {
  const plan = discover({ paths: ['packages/modules/auth/access-management.test.ts'] })
  expect(plan.tasks.map((task) => task.id)).toEqual(['@aonida/modules:test:auth'])
  expect(plan.services).toEqual([])
  expect(plan.checks.map((check) => check.args[1])).toContain('lint')
  expect(plan.checks.map((check) => check.args[1])).not.toContain('test')
  expect(targetsFor(['packages/modules/auth/authentication-email.integration.test.ts'])).toContain(
    'test',
  )
}, 30000)

test('missing history widens to the full task graph with a visible service requirement', () => {
  const plan = discover(resolveChangedPaths({ base: 'not-a-valid-revision-for-this-fixture' }))
  expect(plan.fallback.reason).toMatch(/unavailable|Shallow/)
  expect(plan.services).toContain('disposable PostgreSQL')
  for (const id of ['aonida:typecheck', '@aonida/storage-sanity:test']) {
    expect(plan.tasks.find((task) => task.id === id)?.prerequisites).toContain('aonida:build')
  }
  expect(plan.tasks.map((task) => task.id)).toEqual(
    expect.arrayContaining(['@aonida/sdk:build', 'aonida:build', '@aonida/playground:typecheck']),
  )
}, 30000)

test('SDK changes reach transitive consumers through the native task graph', () => {
  const plan = discover({ paths: ['packages/sdk/src/contracts.ts'] })
  expect(plan.tasks.map((task) => task.id)).toContain('@aonida/sdk:lint')
  expect(plan.checks.some(({ args }) => args[1] === 'lint')).toBe(false)
  expect(plan.fallback).toBeUndefined()
  expect(plan.tasks.find((task) => task.id === 'aonida:build:contracts').prerequisites).toContain(
    '@aonida/sdk:build',
  )
  expect(plan.tasks.map((task) => task.id)).toContain('@aonida/playground:typecheck')
}, 30000)
