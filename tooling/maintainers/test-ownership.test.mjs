import { expect, test } from 'vite-plus/test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { generateDeclaration } from '../../packages/aonida/src/application/declaration-generator.ts'
import workspace from '../../package.json' with { type: 'json' }
import framework from '../../packages/aonida/package.json' with { type: 'json' }
import { compareCases, ownership, reviewChange } from './test-ownership.mjs'
import { planChecks } from './check-fast.mjs'

test('planned and written tests share ownership and preserve service boundaries', () => {
  const paths = [
    'packages/modules/media/framing.test.ts',
    'packages/providers/jobs/bullmq/test/jobs-postgres.integration.test.ts',
    'packages/aonida/postgres-test/nested/ownership.test.ts',
    'tests/integration/request-host.integration.test.ts',
  ]
  for (const path of paths) {
    expect(reviewChange(path, 'test("works", () => {})')).toEqual(ownership(path))
    expect(ownership(path).reasons).toEqual([])
  }
  expect(ownership('tooling/testing/postgres/support.ts').owner).toBe('tooling/testing')
  const checks = planChecks(paths).filter(({ args }) => args[1] === 'test')
  expect(checks).toHaveLength(1)
  expect(checks[0].serviceProfile).toBe('cache')
  expect(checks[0].args.slice(2)).toEqual([
    '--maxWorkers=1', '--testTimeout=30000', '--config', 'coverage.config.ts', ...paths.toSorted((a, b) => a.localeCompare(b)),
  ])
  expect(planChecks([paths[1]]).find(check => check.serviceProfile)?.serviceProfile).toBe('redis')
  expect(ownership('packages/providers/jobs/bullmq/test/provider.test.ts').services).toBeUndefined()
  expect(ownership('tests/migrations/migration.test.ts').services).toBe('postgres')
  expect(ownership('packages/modules/media/testing/data.ts').category).toBe('local helper')
  expect(ownership('packages/aonida/src/index.ts').category).toBe('public contract')
  expect(ownership('packages/modules/media/framing.ts').category).toBe('private implementation')
  const snapshot = 'packages/modules/media/__snapshots__/framing.test.ts.snap'
  expect(planChecks([snapshot]).find(check => check.args[1] === 'test').args).toContain(paths[0])
  const worker = 'packages/providers/upload/cloudflare/test/worker.test.ts'
  expect(planChecks([worker]).map(({ args }) => args)).toContainEqual([
    'bun', 'run', '--filter', '@aonida/cloudflare-upload', 'test',
  ])
})

test('focused selection rejects undiscoverable tests even alongside a runnable file', () => {
  const valid = 'packages/modules/media/framing.test.ts'
  for (const invalid of ['packages/modules/media/lost.test.mts', 'packages/modules/dist/lost.spec.ts']) {
    expect(() => planChecks([valid, invalid])).toThrow(invalid)
  }
})

test('Cloudflare setup alone selects the worker runner exactly once', () => {
  const setup = 'packages/providers/upload/cloudflare/test/setup.ts'
  for (const paths of [[setup], [setup, setup.replace('setup.ts', 'worker.test.ts')]]) {
    const checks = planChecks(paths)
    expect(checks.filter(({ args }) => args.includes('@aonida/cloudflare-upload'))).toHaveLength(1)
    expect(checks.some(({ args }) => args[1] === 'test')).toBe(false)
  }
})

test('review reports new private and fixture edges without repeating historical findings', () => {
  const file = 'packages/modules/comments/main.ts'
  const source = `import '../media/framing'; import './testing/data'`
  expect(reviewChange(file, source).reasons).toEqual([
    expect.stringContaining('@aonida/modules/media'),
    expect.stringContaining('production-not-test-support'),
  ])
  expect(reviewChange(file, source, source).reasons).toEqual([])
  expect(reviewChange('tooling/maintainers/test-ownership.mjs', `import modules from '../../packages/modules/package.json'`).reasons).toEqual([])
  expect(reviewChange(file, `import './internal'; import '@aonida/modules/media'`).reasons).toEqual([])
  expect(reviewChange(file, `import '@aonida/modules/media/private'`).reasons[0]).toContain('Private package')
  expect(reviewChange('packages/aonida/src/dashboard/item.ts', `import 'node:fs'`).reasons[0]).toContain('dashboard-no-server-packages')
  expect(reviewChange('tooling/maintainers/native-imports.json', '{}').reasons[0]).toContain('exception')
  expect(reviewChange('tests/everything.test.ts', '').reasons).toHaveLength(1)
  expect(reviewChange('.dependency-cruiser-runtime.cjs', '').reasons[0]).toContain('exception')
  expect(reviewChange('schema.generated.ts', source)).toBeUndefined()
  expect(ownership(file, [], 101, 650).reasons[0]).toContain('101 lines')
})

test('review reports new Dashboard runtime edges against the runtime import policy', () => {
  const file = 'packages/modules/media/dashboard/media/media-inspector.tsx'
  const blocked = `import { assess } from '../../persistence.js'`
  const policyFinding = 'native-imports-modules-media-dashboard-media-media-inspector-tsx'
  expect(reviewChange(file, blocked).reasons).toContainEqual(expect.stringContaining(policyFinding))
  expect(reviewChange(file, `import '../../ui/index.js'`).reasons).toEqual([])
  expect(reviewChange(file, `import type { MediaAPI } from '../../api.js'`).reasons).toEqual([])
  expect(reviewChange(file, `import { type MediaAPI } from '../../api.js'`).reasons).toEqual([])
  expect(reviewChange(file, `export type { MediaAPI } from '../../api.js'`).reasons).toEqual([])
  expect(reviewChange(file, `export { localValue }`).reasons).toEqual([])
  expect(reviewChange(file, `import { type MediaAPI, inspect } from '../../api.js'`).reasons)
    .toContainEqual(expect.stringContaining(policyFinding))
  expect(reviewChange(file, `import('../../persistence.js')`).reasons)
    .toContainEqual(expect.stringContaining(policyFinding))
  expect(reviewChange(file, `import type { Persistence } from '../../persistence.js'; import('../../persistence.js')`).reasons)
    .toContainEqual(expect.stringContaining(policyFinding))
  expect(reviewChange(file, `require('../../persistence.js')`).reasons)
    .toContainEqual(expect.stringContaining(policyFinding))
  expect(reviewChange(file, blocked, `import type { Assessment } from '../../persistence.js'`).reasons)
    .toContainEqual(expect.stringContaining(policyFinding))
  expect(reviewChange('packages/modules/media/api.ts', `import './retirement-impact.js'`).reasons).toEqual([])
})

test('a declaration preview and the same manual application change share placement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'placement-'))
  try {
    writeFileSync(join(root, 'app.config.ts'), "import { Config } from 'aonida'\nexport default Config({ modules: [], models: [] })")
    for (const kind of ['model', 'module']) {
      const preview = await generateDeclaration(root, kind, 'article')
      expect(preview.status).toBe('new')
      expect(reviewChange(preview.file, preview.content).placement).toEqual(preview.placement)
      expect(preview.placement.test).toBe(kind === 'module' ? 'modules/article/index.test.ts' : 'models/article.test.ts')
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('real runner discovery detects a lost PostgreSQL case and executes the restored fixture', () => {
  const root = mkdtempSync(join(tmpdir(), 'ownership-'))
  const from = 'packages/aonida/postgres-test/owner.test.ts'
  const to = 'packages/aonida/postgres-test/local/owner.test.ts'
  const runner = resolve('node_modules/.bin/vp')
  const source = `import { test, expect } from 'vite-plus/test'
    test('preserved', () => expect(1).toBe(1))
    test('case identity', () => expect('fixture').toBe('intentional failure'))`
  // Only the disposable assertion runs. Service provisioning belongs to the real database suite.
  const run = (args, services = '') => spawnSync(runner, ['test', '--root', root, ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, AONIDA_TEST_SERVICES: services, NO_COLOR: '1' },
  })
  const inventory = (args) => {
    const result = run(['list', '--json', '--passWithNoTests', ...args])
    expect(result.status, result.stderr).toBe(0)
    const suite = args === dedicated ? 'aonida test:postgres' : args === full ? 'test:coverage:source' : 'focused'
    return { suite, services: 'none', cases: JSON.parse(result.stdout || '[]') }
  }
  const filters = script => script.split('vp test ')[1].split(' ')
    .filter(arg => !arg.startsWith('--coverage')).map(arg => arg.replaceAll('"', ''))
  const dedicated = filters(framework.scripts['test:postgres'])
  const full = filters(workspace.scripts['test:coverage:source'])
  const focused = path => planChecks([path]).find(check => check.args[1] === 'test').args.slice(2)
  try {
    writeFileSync(join(root, 'package.json'), '{"name":"ownership-fixture","type":"module"}')
    symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir')
    symlinkSync(resolve('coverage.config.ts'), join(root, 'coverage.config.ts'))
    mkdirSync(dirname(join(root, to)), { recursive: true })
    writeFileSync(join(root, from), source)
    const lanes = [dedicated, full, focused(from)]
    const before = lanes.map(inventory)
    renameSync(join(root, from), join(root, 'outside.test.ts'))
    expect(compareCases(before[0], inventory(dedicated), from, 'outside.test.ts').removed).toHaveLength(2)
    renameSync(join(root, 'outside.test.ts'), join(root, to))
    writeFileSync(join(root, to), source.replace('case identity', 'replacement'))
    expect(compareCases(before[0], inventory(dedicated), from, to).removed).toEqual(['case identity'])
    writeFileSync(join(root, to), source)
    for (const [i, args] of [dedicated, full, focused(to)].entries())
      expect(compareCases(before[i], inventory(args), from, to)).toMatchObject({ removed: [], added: [], reassigned: false })
    const failure = run(focused(to), process.env.AONIDA_TEST_SERVICES === 'cache' ? 'cache' : '')
    expect(failure.status).toBe(1)
    expect(failure.stdout + failure.stderr).toContain('intentional failure')
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 60000)

test('the same file and titles can change runner or service profile across checkouts', () => {
  const path = 'packages/modules/media/framing.test.ts'
  const before = { suite: 'test', services: 'none', cases: [{ file: path, name: 'same' }] }
  for (const change of [{ suite: 'test:runtime' }, { services: 'postgres' }]) {
    expect(compareCases(before, { ...before, ...change }, path, path)).toMatchObject({
      removed: [], added: [], reassigned: true,
    })
  }
  expect(() => compareCases(before.cases, before.cases, path, path)).toThrow('runner metadata')
})

test('runner inventories distinguish dropped, replaced, duplicated and reassigned cases', () => {
  const from = 'packages/aonida/postgres-test/example.test.ts'
  const to = 'packages/aonida/postgres-test/sub/example.test.ts'
  const cases = (path, ...names) => ({ suite: 'aonida test:postgres', services: 'cache',
    cases: names.map((name) => ({ file: `/checkout/${path}`, name })) })
  const before = cases(from, 'one', 'one')
  expect(compareCases(before, cases(to, 'one', 'two'), from, to)).toMatchObject({
    removed: ['one'], added: ['two'], reassigned: false,
  })
  expect(compareCases(before, before, from, to).removed).toEqual(['one', 'one'])
  expect(compareCases(before, cases(to, 'one', 'one'), from, to).removed).toEqual([])
  expect(compareCases(before, { suite: 'test', services: 'none', cases: [] }, from, 'packages/aonida/src/example.test.ts').reassigned).toBe(true)
  expect(() => compareCases(cases(from), cases(to), from, to)).toThrow('Missing discovery baseline')
})
