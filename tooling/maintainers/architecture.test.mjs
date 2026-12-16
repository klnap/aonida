import { test, expect } from 'vite-plus/test'
import config from '../../.dependency-cruiser.cjs'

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
