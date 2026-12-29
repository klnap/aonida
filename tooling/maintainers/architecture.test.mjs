import { readFileSync } from 'node:fs'
import { test, expect } from 'vite-plus/test'
import config from '../../.dependency-cruiser.cjs'
import runtime from '../../.dependency-cruiser-runtime.cjs'

test('production cannot import test code across source and type boundaries', () => {
  const { from, to } = config.forbidden.find((rule) => rule.name === 'production-not-test-support')
  const violates = (source, target) =>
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

test('the PostgreSQL management fixture has only its explicit application and harness imports', () => {
  const fixture = 'packages/aonida/postgres-test/testing/management.mjs'
  const applies = (rule, source, target) =>
    new RegExp(rule.from.path).test(source) &&
    (!rule.from.pathNot || !new RegExp(rule.from.pathNot).test(source)) &&
    (!rule.to.path || new RegExp(rule.to.path).test(target)) &&
    (!rule.to.pathNot || !new RegExp(rule.to.pathNot).test(target))

  const product = config.forbidden.find((rule) => rule.name === 'product-not-apps')
  const appException = config.forbidden.find(
    (rule) => rule.name === 'test-fixtures-do-not-import-applications',
  )
  const packageBoundary = config.forbidden.find(
    (rule) => rule.name === 'no-private-imports-from-packages-aonida',
  )
  const fixtureBoundary = config.forbidden.find(
    (rule) => rule.name === 'postgres-test-private-imports',
  )

  const testFile = 'packages/aonida/postgres-test/app-documents.test.ts'
  const support = 'tooling/testing/postgres/support.ts'
  expect(applies(packageBoundary, 'packages/aonida/src/application/index.ts', support)).toBe(true)
  expect(applies(product, testFile, 'apps/playground/models/categories.ts')).toBe(true)
  expect(applies(fixtureBoundary, testFile, support)).toBe(false)
  expect(applies(fixtureBoundary, testFile, 'tooling/testing/postgres/other.ts')).toBe(true)
  expect(applies(product, fixture, 'apps/playground/models/categories.ts')).toBe(false)
  expect(applies(appException, fixture, 'apps/playground/models/categories.ts')).toBe(false)
  expect(applies(appException, fixture, 'apps/playground/other-model.ts')).toBe(true)
  expect(
    applies(
      product,
      'packages/aonida/src/application/index.ts',
      'apps/playground/models/categories.ts',
    ),
  ).toBe(true)
  expect(applies(packageBoundary, fixture, 'tooling/testing/postgres/support.ts')).toBe(false)
  expect(applies(fixtureBoundary, fixture, 'tooling/testing/postgres/support.ts')).toBe(false)
  expect(applies(fixtureBoundary, fixture, 'apps/playground/models/categories.ts')).toBe(false)
  expect(applies(fixtureBoundary, fixture, 'tooling/testing/postgres/support.ts.bak')).toBe(true)
  expect(applies(fixtureBoundary, fixture, 'packages/private/internal.ts')).toBe(true)
})

test('generic registration and browser code cannot acquire private native implementations', () => {
  const allows = (rule, path) => new RegExp(rule.path).test(path) &&
    (!rule.pathNot || !new RegExp(rule.pathNot).test(path))
  const violates = (source, target) => runtime.forbidden.some(({ from, to }) =>
    from.path && to.path && !to.reachable &&
    allows(from, 'packages/' + source) && allows(to, 'packages/modules/' + target))
  for (const file of ['application/module-lifecycle.ts', 'models/registry.ts', 'models/schema.ts',
    'dashboard/extensions/registry.ts', 'dashboard/navigation/dashboard-routes.ts']) {
    expect(violates('aonida/src/' + file, 'auth/index.ts')).toBe(true)
  }
  expect(violates('aonida/src/models/registry.ts', 'content/rich-text/url.ts')).toBe(false)
  expect(violates('aonida/src/models/schema.ts', 'content/rich-text/url.ts')).toBe(true)
  expect(violates('modules/content/dashboard/view.tsx', 'auth/authentication.ts')).toBe(true)
  expect(violates('modules/content/dashboard/view.tsx', 'content/local-api.ts')).toBe(true)
  expect(violates('modules/media/dashboard/index.tsx', 'media/ui/index.ts')).toBe(false)
  expect(violates('modules/content/dashboard/view.tsx', 'media/ui/index.ts')).toBe(true)
  expect(violates('aonida/src/execution/model-operations.ts', 'auth/access-management.ts')).toBe(true)
  expect(violates('aonida/src/application/app-services.ts', 'content/local-api.ts')).toBe(true)
  expect(violates('modules/auth/new.ts', 'content/validation.ts')).toBe(true)
  expect(violates('modules/auth/new.ts', 'auth/validation.ts')).toBe(false)
  expect(violates('modules/content/dashboard/view.tsx', 'browser.ts')).toBe(false)
  expect(violates('modules/content/dashboard/view.tsx', 'content/dashboard/title.tsx')).toBe(false)
})

test('new Dashboard modules must enter through extension registration', () => {
  const build = readFileSync('packages/aonida/src/application/dashboard-build.ts', 'utf8')
  expect(build).not.toMatch(/import native|const nativeModules|aonida\/dashboard\/modules\/|moduleDashboardDirectories\.(?:includes|filter)/)
  expect(build).toContain('features?.resolved')
  expect(build.match(/moduleDashboardDirectories/g)).toHaveLength(2)
  expect(build).toContain('...moduleDashboardDirectories.map(id => resolve(sourceDirectory')
})
