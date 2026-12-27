import { readFileSync } from 'node:fs'
import { test, expect } from 'vite-plus/test'
import config from '../../.dependency-cruiser.cjs'
import runtime from '../../.dependency-cruiser-runtime.cjs'

test('production cannot import test code across source and type boundaries', () => {
  const { from, to } = config.forbidden.find((rule) => rule.name === 'production-not-test-support')
  const violates = (source, target, aliased = false) =>
    new RegExp(from.path).test(source) &&
    !new RegExp(from.pathNot).test(source) &&
    new RegExp(to.path).test(target)
  const app = 'packages/aonida/src/application/index.ts'
  for (const fixture of [
    'tooling/testing/postgres/support.ts',
    'packages/modules/auth/login.test.ts',
    'packages/sdk/test/helpers.ts',
  ]) {
    expect(violates(app, fixture)).toBe(true)
    expect(violates('packages/modules/auth/login.test.ts', fixture)).toBe(false)
  }
  expect(violates(app, 'packages/aonida/src/application/test-environment.ts')).toBe(false)
})

test('generic registration and browser code cannot acquire private native implementations', () => {
  const allows = (rule, path) => new RegExp(rule.path).test(path) &&
    (!rule.pathNot || !new RegExp(rule.pathNot).test(path))
  const violates = (source, target, aliased = false) => runtime.forbidden.some(({ from, to }) =>
    from.path && to.path && !to.reachable &&
    !(aliased && to.dependencyTypesNot?.includes('aliased')) &&
    allows(from, 'packages/' + source) && allows(to, 'packages/modules/' + target))
  for (const file of ['application/module-lifecycle.ts', 'models/registry.ts', 'models/schema.ts',
    'dashboard/extensions/registry.ts', 'dashboard/navigation/dashboard-routes.ts']) {
    expect(violates('aonida/src/' + file, 'auth/index.ts')).toBe(true)
  }
  expect(violates('aonida/src/application/security.ts', 'auth/index.ts')).toBe(true)
  expect(violates('aonida/src/application/security.ts', 'auth/index.ts', true)).toBe(false)
  expect(violates('aonida/src/application/security.ts', 'auth/authentication.ts', true)).toBe(true)
  expect(violates('aonida/src/models/registry.ts', 'auth/index.ts', true)).toBe(true)
  expect(violates('aonida/src/dashboard/api/facades.ts', 'auth/index.ts', true)).toBe(true)
  expect(violates('aonida/src/models/registry.ts', 'content/pagination.ts')).toBe(false)
  expect(violates('aonida/src/models/schema.ts', 'content/pagination.ts')).toBe(true)
  expect(violates('modules/content/dashboard/view.tsx', 'auth/authentication.ts')).toBe(true)
  expect(violates('modules/content/dashboard/view.tsx', 'content/local-api.ts')).toBe(true)
  expect(violates('modules/media/dashboard/index.tsx', 'media/ui/index.ts')).toBe(false)
  expect(violates('modules/content/dashboard/view.tsx', 'media/ui/index.ts')).toBe(true)
  expect(violates('modules/content/local-api.ts', 'auth/access-management.ts')).toBe(true)
  expect(violates('modules/auth/new.ts', 'content/validation.ts')).toBe(true)
  expect(violates('modules/auth/new.ts', 'auth/validation.ts')).toBe(false)
  expect(violates('modules/content/dashboard/view.tsx', 'browser.ts')).toBe(false)
  expect(violates('modules/content/dashboard/view.tsx', 'content/dashboard/title.tsx')).toBe(false)
})

test('new Dashboard modules must enter through extension registration', () => {
  const build = readFileSync('packages/aonida/src/application/dashboard-build.ts', 'utf8')
  const list = build.match(/const nativeModules = (\[[^\]]*\])/)
  expect(list).toBeTruthy()
  const legacy = new Set([
    'content', 'taxonomy', 'media', 'localization', 'jobs', 'notifications',
    'comments', 'content-transfer',
  ])
  for (const id of JSON.parse(list[1].replaceAll("'", '"'))) expect(legacy.has(id)).toBe(true)
})
