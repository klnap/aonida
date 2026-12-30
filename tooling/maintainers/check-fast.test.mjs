import { checkpointName, compareCheckpoint, evidence, spawnCheck } from './fast-evidence.mjs'
import { expect, test } from 'vite-plus/test'
import { directImporters } from './fast-types.mjs'
import { checksForPaths, collectChangedPaths, planChecks } from './check-fast.mjs'

const commands = (paths, options) => planChecks(paths, options).map(({ args }) => args.join(' '))

test('only focused service tests select a profile, covering all selected backends', () => {
  const migration = 'tests/migrations/migration.test.ts'
  const runtime = 'tests/integration/application-paths.integration.test.ts'
  const cache = 'packages/aonida/postgres-test/framework-cache.test.ts'
  const profiles = (...paths) =>
    checksForPaths(paths)
      .filter((check) => check.serviceProfile)
      .map(({ args, serviceProfile }) => [args[1], serviceProfile])
  expect(profiles('tooling/maintainers/check-fast.test.mjs')).toEqual([])
  expect(profiles(migration)).toEqual([['test', 'postgres']])
  expect(profiles(migration, runtime)).toEqual([['test', 'redis']])
  expect(profiles(migration, runtime, cache)).toEqual([['test', 'cache']])
})

test('ordinary and JSON execution pass the profile and block on unavailable Docker', () => {
  const paths = ['tests/migrations/migration.test.ts']
  const focused = checksForPaths(paths).find(({ args }) => args[1] === 'test')
  const probe = 'if (process.env.AONIDA_TEST_SERVICES !== "postgres") process.exit(2)'
  const check = { ...focused, args: [process.execPath, '-e', probe] }
  expect(spawnCheck(check).status).toBe(0)
  check.args[2] += '; console.error("Service tests require local Docker"); process.exit(1)'
  const report = evidence({ paths, base: '', explicit: true, checks: [check] })
  expect(report.checks[0]).toMatchObject({
    requires: ['workspace', 'docker'],
    serviceProfile: 'postgres',
    status: 'unavailable',
    failure: 'missing-docker',
  })
  expect(report.verification.result).toBe('blocked')
})

test('only existing tooling entrypoints receive a read-only format check', () => {
  const paths = ['vite.config.ts', 'packages/sdk/vite.config.ts', 'packages/sdk/src/index.ts']
  const checks = commands(paths, { existingFiles: new Set(paths.slice(1)) })
  expect(checks.filter((command) => command.includes('vp fmt'))).toEqual([
    'node_modules/.bin/vp fmt --check packages/sdk/vite.config.ts',
  ])
})

test('focused style checks leave generated files, build output and vendored sources alone', () => {
  const checks = commands([
    'apps/web/src/cms/schema.generated.ts',
    'apps/web/.next/types/routes.ts',
    '.aonida/client.js',
    'apps/medusa-reference/src/index.ts',
    'packages/sdk/dist/index.js',
    'vendor/example.ts',
    'packages/sdk/src/index.ts',
  ])
  expect(checks.filter((command) => command.includes('vp lint'))).toEqual([
    'node_modules/.bin/vp lint packages/sdk/src/index.ts',
  ])
  expect(checks.some((command) => command.includes('vp fmt'))).toBe(false)
})

test('changed paths combine committed, tracked, staged and untracked inputs and require a base', () => {
  expect(
    collectChangedPaths({
      base: 'origin/main',
      committed: 'packages/a.ts\0packages/b.ts\0',
      tracked: 'packages/b.ts\0packages/c.ts\0',
      untracked: 'packages/new.ts\0',
    }),
  ).toEqual(['packages/a.ts', 'packages/b.ts', 'packages/c.ts', 'packages/new.ts'])
  expect(() =>
    collectChangedPaths({ base: '', committed: '', tracked: '', untracked: '' }),
  ).toThrow('origin/main')
  expect(() =>
    collectChangedPaths({
      base: 'origin/main',
      committed: '../outside.ts\0',
      tracked: '',
      untracked: '',
    }),
  ).toThrow('outside the repository')
})

test('source and test changes select lint, sibling and importing tests, targeted types and architecture', () => {
  const paths = ['packages/aonida/src/contracts/management/index.ts']
  const importers = ['packages/aonida/src/api/management-openapi.test.mjs']
  const checks = commands(paths, {
    importers,
    existingFiles: new Set([...paths, ...importers]),
  })
  expect(checks).toContain(
    'node_modules/.bin/vp lint packages/aonida/src/contracts/management/index.ts',
  )
  expect(checks).toContain(
    'node_modules/.bin/vp test --maxWorkers=2 --config coverage.config.ts packages/aonida/src/api/management-openapi.test.mjs',
  )
  expect(checks).toContain(
    'node tooling/maintainers/fast-types.mjs packages/aonida/src/contracts/management/index.ts',
  )
  expect(
    checks.filter((command) =>
      command.startsWith('node tooling/maintainers/fast-architecture.mjs'),
    ),
  ).toHaveLength(1)
  expect(checks.some((command) => command === 'bun run check:ci')).toBe(false)
})

test('spec files are included in focused lint, test, type and architecture checks', () => {
  const spec = 'packages/sdk/test/client.spec.ts'
  const checks = commands([spec])
  expect(checks).toContain(`node_modules/.bin/vp lint ${spec}`)
  expect(checks).toContain(`node_modules/.bin/vp test --maxWorkers=2 ${spec}`)
  expect(checks).toContain(`node tooling/maintainers/fast-types.mjs ${spec}`)
  expect(
    checks.filter((command) =>
      command.startsWith('node tooling/maintainers/fast-architecture.mjs'),
    ),
  ).toHaveLength(1)
})

test('direct importer discovery finds source consumers without a distribution build', () => {
  const importers = directImporters(['packages/aonida/src/contracts/management/index.ts'])
  expect(importers).toContain('packages/aonida/src/api/management-openapi.ts')
  const checks = commands(['packages/aonida/src/contracts/management/index.ts'], {
    importers,
    existingFiles: new Set(['packages/aonida/src/contracts/management/index.ts', ...importers]),
  })
  expect(
    checks.some(
      (command) => command.includes('fast-types.mjs') && command.includes('management-openapi.ts'),
    ),
  ).toBe(true)
  expect(
    checks.some(
      (command) =>
        command.includes('fast-architecture.mjs') && command.includes('management-openapi.ts'),
    ),
  ).toBe(true)
})

test('Management OpenAPI contract changes select their snapshot once with source coverage', () => {
  const snapshot = 'packages/aonida/src/api/management-openapi.test.mjs'
  const checks = commands(
    ['docs/management-openapi.json', 'packages/aonida/src/api/management-contracts.ts'],
    {
      existingFiles: new Set([
        'docs/management-openapi.json',
        'packages/aonida/src/api/management-contracts.ts',
      ]),
    },
  )
  expect(checks.filter((command) => command.includes(snapshot))).toHaveLength(1)
  expect(checks).toContain(
    `node_modules/.bin/vp test --maxWorkers=2 --config coverage.config.ts ${snapshot}`,
  )
})

test('Dashboard and maintainer instruction edits select their focused checks', () => {
  expect(commands(['packages/modules/content/dashboard/feature.tsx'])).toContain(
    'bun run i18n:check',
  )
  expect(commands(['packages/modules/content/dashboard/feature.ts'])).toContain(
    'bun run i18n:check',
  )
  expect(commands(['i18next.config.ts'])).toContain('bun run i18n:check')
  expect(commands(['scripts/check-dashboard-i18n.ts'])).toContain('bun run i18n:check')
  expect(commands(['.agents/skills/aonida-verify/SKILL.md'])).toContain('bun run check:agents')
  expect(commands(['AGENTS.md'])).toContain('bun run check:agents')
})

test('dependency changes preserve focused source checks and root scripts-only edits stay focused', () => {
  const checks = commands(['bun.lock', 'packages/sdk/src/client.ts'], {
    dependencyChange: true,
    architectureInputs: ['packages/aonida/src', 'packages/modules'],
  })
  expect(checks).toContain('node tooling/maintainers/fast-types.mjs packages/sdk/src/client.ts')
  expect(
    checks.filter((command) =>
      command.startsWith('node tooling/maintainers/fast-architecture.mjs'),
    ),
  ).toHaveLength(1)
  const scriptsOnly = commands(['package.json'])
  expect(scriptsOnly).toEqual([
    'node_modules/.bin/vp test --maxWorkers=2 tooling/maintainers/email-preview-selection.test.mjs tooling/maintainers/quality-workflow.test.mjs tooling/maintainers/verification.test.mjs',
    'bun run check:agents',
  ])
  expect(scriptsOnly.some((command) => command.includes('fast-types.mjs'))).toBe(false)
  expect(scriptsOnly.some((command) => command.includes('install'))).toBe(false)
})

test('architecture alias changes expand to the full architecture source directories', () => {
  const architectureInputs = ['packages/aonida/src', 'packages/modules', 'apps/web/src']
  const checks = commands(['tsconfig.architecture.json'], { architectureInputs })
  expect(checks).toEqual([
    `node tooling/maintainers/fast-architecture.mjs ${architectureInputs.join(' ')}`,
  ])
})

test('deleted paths are never passed to tools as inputs', () => {
  expect(
    planChecks(
      ['packages/modules/content/deleted.ts', 'packages/modules/content/deleted.test.ts'],
      {
        existingFiles: new Set(),
      },
    ),
  ).toEqual([])
})

test('each guidance input selects the validator once, including deletions and moves', () => {
  const paths = [
    'CLAUDE.md', 'skills/aonida/SKILL.md', 'docs/aonida/skills/aonida-development/SKILL.md',
    'docs/aonida/agent-experience.md', 'nested/AGENTS.override.md', 'SECURITY.md',
    'tooling/maintainers/instructions.mjs', 'docs/maintainer-framework.md',
  ]
  for (const path of paths) {
    expect(commands([path])).toContain('bun run check:agents')
    expect(commands([path, 'moved.txt'], { existingFiles: new Set(['moved.txt']) })).toEqual(['bun run check:agents'])
  }
  const combined = commands([...paths, 'tooling/maintainers/instructions.test.mjs'])
  expect(combined.filter(command => command === 'bun run check:agents')).toHaveLength(1)
  expect(combined.some(command => command.includes('vp test') && command.includes('instructions.test.mjs'))).toBe(false)
})

test('structured focus reports distinguish a plan and unclassified changes without exposing paths', async () => {
  const { spawnSync } = await import('node:child_process')
  const inspect = (...args) => {
    const result = spawnSync(process.execPath, ['tooling/maintainers/check-fast.mjs', '--json', ...args], { encoding: 'utf8' })
    expect(result.stdout).not.toContain(process.cwd())
    return JSON.parse(result.stdout)
  }
  const plan = inspect('--plan', 'CLAUDE.md')
  expect(plan).toMatchObject({ version: 1, mode: 'plan', status: 'selected', checks: [{ id: 'check:agents', status: 'selected' }] })
  if (plan.base !== null) expect(plan.base).toMatch(/^[a-f0-9]{40}$/)
  const unknown = inspect('--plan', 'secret-value.unknown')
  expect(unknown.status).toBe('unclassified')
  expect(JSON.stringify(unknown)).not.toContain('secret-value')
  expect(inspect('--plan', '/private/secret-value')).toMatchObject({ status: 'incomplete' })
})

test('checkpoint comparison binds the exact selection without replaying command text', () => {
  const report = {
    version: 1,
    source: 'git',
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    checkout: 'checkout',
    fingerprint: 'inputs',
  }
  const checks = [{ args: ['test', 'private-path'] }]
  const name = checkpointName(report, checks)
  expect(name).toMatch(/^check:fast\/[a-f0-9]{64}$/)
  const previous = { name, head: report.head, result: 'passed', at: 1 }
  expect(compareCheckpoint(name, report.head, { verification: previous })).toBe('passed')
  expect(() => compareCheckpoint(name, report.head, { verification: [previous] })).toThrow()
  for (const result of ['passed', 'failed', 'blocked'])
    expect(compareCheckpoint(name, report.head, { ...previous, result })).toBe(result)
  for (const key of Object.keys(report)) {
    const changed = checkpointName({ ...report, [key]: 'other' }, checks)
    expect(compareCheckpoint(changed, report.head, previous)).toBe('stale')
  }
  expect(compareCheckpoint(checkpointName(report, []), report.head, previous)).toBe('stale')
  expect(compareCheckpoint(name, report.base, previous)).toBe('stale')
  expect(() => compareCheckpoint(name, report.head, { ...previous, result: 'unknown' })).toThrow()
})

test('local checks separate offline cases from every hosted service lane', () => {
  const unit = 'packages/modules/media/framing.test.ts'
  const heavy = [
    'packages/aonida/postgres-test/tag-picker.test.mjs',
    'tests/integration/transfer-http.integration.test.ts',
    'tests/migrations/migration.test.ts',
    'packages/providers/jobs/bullmq/test/jobs.integration.test.ts',
    'packages/providers/upload/cloudflare/test/worker.test.ts',
    'tooling/maintainers/astro-consumer.test.mjs',
    'packages/aonida/src/cli.test.ts',
  ]
  const checks = planChecks([unit, ...heavy], { local: true })
  expect(checks.filter(check => check.serviceProfile)).toEqual([])
  expect(checks.filter(({ args }) => args[1] === 'test').map(({ args }) => args.slice(-1))).toEqual([[unit]])
  expect(checks.some(({ args }) => args.some(arg => arg.includes('architecture')))).toBe(false)
  expect(checks.deferred).toEqual(expect.arrayContaining(['test:migrations', 'test:runtime', 'aonida test:postgres']))
  expect(planChecks(heavy, { local: true }).some(({ args }) => args[1] === 'test')).toBe(false)
})

test('offline execution clears inherited Testcontainers setup for ordinary and JSON checks', () => {
  const previous = process.env.AONIDA_TEST_SERVICES
  try {
    process.env.AONIDA_TEST_SERVICES = 'cache'
    const probe = { args: [process.execPath, '-e', 'if (process.env.AONIDA_TEST_SERVICES) process.exit(1)'] }
    expect(spawnCheck(probe).status).toBe(0)
    expect(evidence({ paths: ['nx.json'], base: '', explicit: true, checks: [probe] }).status).toBe('passed')
  } finally {
    if (previous === undefined) delete process.env.AONIDA_TEST_SERVICES
    else process.env.AONIDA_TEST_SERVICES = previous
  }
})

test('local Nx selection never schedules the build graph or unrelated package tasks', () => {
  const sdk = commands(['packages/sdk/src/index.ts'], { local: true })
  expect(sdk).toContain('node_modules/.bin/nx run @aonida/sdk:lint --excludeTaskDependencies')
  expect(sdk.filter(line => line.includes('vp lint'))).toEqual([])
  const config = commands(['nx.json'], { local: true })
  expect(config).toEqual(['node_modules/.bin/nx show projects --affected --stdin --json'])
  expect(commands(['docs/notes.md'], { local: true })).toEqual([])
})

test('fresh SDK check leaves generated Playground consumers to hosted typechecking', () => {
  const checks = planChecks(['packages/sdk/src/index.ts'], {
    local: true,
    importers: ['apps/playground/table-sdk-contract.ts', 'apps/playground/examples/hierarchy.mts'],
  })
  expect(checks.find(({ args }) => args.includes('tooling/maintainers/fast-types.mjs')).args.slice(2))
    .toEqual(['packages/sdk/src/index.ts'])
  expect(checks.deferred).toContain('typecheck:built')
  expect(() => planChecks(['package.json', 'one\ntwo'], { local: true })).toThrow(/repository-relative/)
})

test('offline shell validation checks each changed script without executing it', () => {
  expect(commands(['tooling/a.sh', 'tooling/b.sh'], { local: true })).toEqual([
    'bash -n -- tooling/a.sh',
    'bash -n -- tooling/b.sh',
  ])
})
