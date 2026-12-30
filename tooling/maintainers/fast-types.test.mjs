import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vite-plus/test'
import { checkFiles, directImporters } from './fast-types.mjs'
import starter from '../../packages/create-aonida/starter/package.json' with { type: 'json' }
import loans from './fixtures/loans/package.json' with { type: 'json' }
import catalog from '../testing/installed-upgrade/catalog/package.json' with { type: 'json' }

const temporary = []
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true })
})

test('typechecks only supplied roots', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aonida-fast-types-'))
  temporary.push(directory)
  const valid = join(directory, 'valid.ts')
  const invalid = join(directory, 'invalid.ts')
  writeFileSync(valid, "export const value: string = 'ok'\n")
  writeFileSync(invalid, 'export const value: string = 42\n')

  const diagnostics = checkFiles([valid, invalid])
  expect(diagnostics.map(({ code, file }) => [code, file?.fileName])).toEqual([[2322, invalid]])
})

test('registered application types do not change the unregistered consumer', () => {
  const diagnostics = checkFiles([
    'packages/aonida/consumer-test/registered.type-test.ts',
    'packages/aonida/consumer-test/facades.type-test.ts',
  ])
  expect(diagnostics.map(({ code }) => code)).toEqual([])
}, 60000)

test('resolves direct source importers', () => {
  const importers = directImporters([
    'packages/aonida/src/contracts/management/management-contracts.ts',
  ])
  expect(importers).toContain('packages/aonida/src/contracts/management/management-operations.ts')
})

test('standalone consumers resolve their declared validation dependencies', () => {
  // Workspace resolution alone cannot prove these packages declare their own dependencies.
  expect(starter.dependencies).toMatchObject({ zod: expect.any(String), '@t3-oss/env-core': expect.any(String) })
  for (const fixture of [loans, catalog]) expect(fixture.peerDependencies.zod).toEqual(expect.any(String))
  const diagnostics = checkFiles([
    'packages/create-aonida/starter/src/env.server.ts',
    'packages/create-aonida/starter/src/models/article.many.ts',
    'tooling/maintainers/fixtures/loans/index.ts',
  ])
  expect(diagnostics.map(({ code }) => code)).toEqual([])
}, 60000)
