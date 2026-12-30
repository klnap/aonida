import { evidence, spawnCheck } from './fast-evidence.mjs'
import { guidanceInput } from './instructions.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve, sep } from 'node:path'
import { directImporters } from './fast-types.mjs'

const architectureRoots = [
  'packages/aonida/src',
  'packages/modules',
  'packages/cli/src',
  'packages/mcp/src',
  'packages/sdk/src',
  'packages/providers/email/smtp/src',
  'packages/providers/jobs/bullmq/src',
  'packages/providers/storage/local/src',
  'packages/providers/storage/sanity/src',
  'packages/providers/storage/s3/src',
  'packages/providers/translation/deepl/src',
  'packages/providers/upload/cloudflare/src',
  'apps/playground',
  'apps/web/src',
  'apps/playground/modules',
  'scripts',
  'tests',
]

const rootPath = resolve(import.meta.dirname, '../..')
const toolingFiles = new Set(
  JSON.parse(readFileSync(resolve(rootPath, 'package.json'), 'utf8'))
    .scripts['check:tooling'].split(' ').slice(2),
)
const testPath = (path) => /(?:^|\/)[^/]+\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/.test(path)
const sourcePath = (path) => /\.(?:[cm]?[jt]sx?)$/.test(path) && !testPath(path)
const quote = (arg) => JSON.stringify(arg)
const display = (args) => args.map(quote).join(' ')

function git(args) {
  return execFileSync('git', args, { cwd: rootPath, encoding: 'utf8' })
}

function pathsFrom(output) {
  return output.split('\0').filter(Boolean)
}

function validatePaths(paths) {
  for (const path of paths) {
    if (!path || isAbsolute(path) || path.startsWith('-') || path.startsWith('!'))
      throw new Error(`expected a repository-relative path: ${path}`)
    const absolute = resolve(rootPath, path)
    if (absolute !== rootPath && !absolute.startsWith(rootPath + sep))
      throw new Error(`path is outside the repository: ${path}`)
  }
  return [...new Set(paths)].sort((left, right) => left.localeCompare(right))
}

export function collectChangedPaths({ base, committed, tracked, untracked }) {
  if (!base) throw new Error('origin/main is unavailable; fetch it before running check:fast')
  return validatePaths([...pathsFrom(committed), ...pathsFrom(tracked), ...pathsFrom(untracked)])
}

export function planChecks(
  paths,
  {
    dependencyChange = false,
    existingFiles,
    importers = [],
    architectureInputs = architectureRoots,
  } = {},
) {
  paths = validatePaths(paths)
  if (!paths.length) return []
  const checks = []
  const add = (args, reason) => checks.push({ args, reason })
  const changedPaths = new Set(paths)
  const isCurrent = (path) =>
    changedPaths.has(path)
      ? !existingFiles || existingFiles.has(path)
      : existsSync(resolve(rootPath, path))
  const currentPaths = paths.filter(isCurrent)
  const formatFiles = currentPaths.filter((path) => toolingFiles.has(path))
  if (formatFiles.length)
    add(['node_modules/.bin/vp', 'fmt', '--check', ...formatFiles], 'changed tooling formatting')
  const sources = currentPaths.filter(sourcePath)
  const importPaths = validatePaths(importers).filter(isCurrent)
  const affected = [...new Set([...currentPaths, ...importPaths])]
  const lintFiles = currentPaths.filter((path) =>
    /\.[cm]?[jt]sx?$/.test(path) &&
    !path.startsWith('apps/medusa-reference/') &&
    !/(?:^|\/)(?:dist|node_modules|vendor|vendored|\.generated|\.next|\.aonida)\//.test(path) &&
    !/\.generated\.[cm]?[jt]sx?$/.test(path),
  )
  if (lintFiles.length)
    add(['node_modules/.bin/vp', 'lint', ...lintFiles], 'changed source and test lint')

  const tests = new Set(currentPaths.filter(testPath))
  if (changedPaths.has('package.json') || changedPaths.has('apps/playground/package.json'))
    tests.add('tooling/maintainers/verification.test.mjs')
  if (changedPaths.has('package.json') || changedPaths.has('.github/workflows/quality.yml'))
    tests.add('tooling/maintainers/quality-workflow.test.mjs')
  if (changedPaths.has('package.json')) tests.add('tooling/maintainers/email-preview-selection.test.mjs')
  for (const path of sources) {
    for (const kind of ['test', 'spec']) {
      const sibling = ['.ts', '.tsx', '.mjs', '.mts', '.cts', '.js', '.jsx']
        .map((extension) => path.replace(/\.[^.]+$/, `.${kind}${extension}`))
        .find((candidate) => existsSync(resolve(rootPath, candidate)))
      if (sibling) tests.add(sibling)
    }
  }
  for (const path of importPaths.filter(testPath)) tests.add(path)

  const openApiChanged = paths.some(
    (path) =>
      path === 'docs/management-openapi.json' ||
      /management-(?:openapi|contracts|operations)/.test(path) ||
      path.includes('/contracts/management/'),
  )
  if (openApiChanged) {
    const snapshotTest = 'packages/aonida/src/api/management-openapi.test.mjs'
    if (!isCurrent(snapshotTest)) throw Error('Missing Management OpenAPI snapshot test')
    tests.add(snapshotTest)
  }
  const checkGuidance = paths.some(guidanceInput)
  if (checkGuidance) tests.delete('tooling/maintainers/instructions.test.mjs')
  const testFiles = [...tests].sort((left, right) => left.localeCompare(right))
  if (testFiles.length) {
    const sourceTests = testFiles.some(
      (path) => path.startsWith('packages/aonida/src/') || path.startsWith('packages/modules/'),
    )
    add(
      [
        'node_modules/.bin/vp',
        'test',
        '--maxWorkers=2',
        ...(sourceTests ? ['--config', 'coverage.config.ts'] : []),
        ...testFiles,
      ],
      openApiChanged
        ? 'Management OpenAPI snapshot and affected tests'
        : 'changed and affected tests',
    )
  }

  const typeFiles = affected.filter((path) => /\.(?:[cm]?ts|tsx)$/.test(path))
  if (typeFiles.length)
    add(
      ['node', 'tooling/maintainers/fast-types.mjs', ...typeFiles],
      'changed TypeScript and direct source importers',
    )
  if (
    paths.some(
      (path) =>
        path.startsWith('apps/playground/modules/') ||
        /^packages\/modules\/media\/.*\.tsx$/.test(path) ||
        /(?:^|\/)i18n\.ts$/.test(path) ||
        /(?:^|\/)dashboard\/.*\.[cm]?[jt]sx?$/.test(path) ||
        ['i18next.config.ts', 'scripts/check-dashboard-i18n.ts'].includes(path),
    )
  )
    add(['bun', 'run', 'i18n:check'], 'Dashboard localization contract')
  if (checkGuidance)
    add(['bun', 'run', 'check:agents'], 'maintainer instruction chain')

  const architectureConfigChanged = paths.some((path) =>
    [
      'tsconfig.architecture.json',
      '.dependency-cruiser.cjs',
      '.dependency-cruiser-runtime.cjs',
    ].includes(path),
  )
  const architecturePaths =
    architectureConfigChanged || dependencyChange
      ? architectureInputs
      : affected.filter((path) => /\.[cm]?[jt]sx?$/.test(path))
  if (architecturePaths.length)
    add(
      ['node', 'tooling/maintainers/fast-architecture.mjs', ...architecturePaths],
      'changed source, tests and direct importers architecture',
    )

  return checks
}

function dependencyManifestChanged(path) {
  if (path === 'bun.lock') return true
  if (!(path === 'package.json' || path.endsWith('/package.json'))) return false
  try {
    const base = JSON.parse(git(['show', `origin/main:${path}`]))
    const current = JSON.parse(readFileSync(resolve(rootPath, path), 'utf8'))
    const fields = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
      'overrides',
      'workspaces',
    ]
    return fields.some(
      (field) => JSON.stringify(base[field] ?? null) !== JSON.stringify(current[field] ?? null),
    )
  } catch {
    // A new or unreadable manifest can alter workspace resolution, so treat it as impact.
    return true
  }
}

export function checksForPaths(paths, dependencyChange = paths.some(dependencyManifestChanged)) {
  const existingFiles = new Set(paths.filter((path) => existsSync(resolve(rootPath, path))))
  const sourcePaths = paths.filter((path) => sourcePath(path) && existingFiles.has(path))
  const importers = sourcePaths.length ? directImporters(sourcePaths) : []
  const checks = planChecks(paths, {
    dependencyChange,
    existingFiles,
    importers,
  })
  // Focused tests run outside the package scripts that set the profile.
  const focused = checks.find(({ args }) => args[1] === 'test')
  if (!focused) return checks
  const files = focused.args
  if (files.some((path) => path.startsWith('packages/aonida/postgres-test/')))
    focused.serviceProfile = 'cache'
  else if (
    files.some(
      (path) =>
        path.startsWith('tests/integration/') ||
        (path.startsWith('packages/providers/jobs/bullmq/') && path.includes('.integration.')),
    )
  )
    focused.serviceProfile = 'redis'
  else if (
    files.some((path) => path.startsWith('tests/migrations/') || path.includes('.integration.'))
  )
    focused.serviceProfile = 'postgres'
  return checks
}

function run(check) {
  const { args, reason } = check
  const result = spawnCheck(check)
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(`${reason} failed (${result.status ?? result.signal}): ${display(args)}`)
}

export function main(argv = process.argv.slice(2)) {
  const planOnly = argv.includes('--plan')
  const json = argv.includes('--json')
  const compare = argv.includes('--compare-checkpoint')
  if (compare && !json) throw Error('--compare-checkpoint requires --json')
  const explicitPaths = argv.filter((arg) => !['--plan', '--json', '--compare-checkpoint'].includes(arg))
  const base = (() => {
    try {
      return git(['rev-parse', '--verify', 'origin/main'])
    } catch {
      return ''
    }
  })()
  const paths = explicitPaths.length
    ? validatePaths(explicitPaths)
    : collectChangedPaths({
        base,
        committed: base ? git(['diff', '--name-only', '--no-renames', '-z', 'origin/main...HEAD']) : '',
        tracked: base ? git(['diff', '--name-only', '--no-renames', '-z', 'HEAD']) : '',
        untracked: git(['ls-files', '--others', '--exclude-standard', '-z']),
      })
  if (!paths.length && !json) {
    console.log('check:fast: no changed paths against origin/main')
    return
  }
  const checks = checksForPaths(paths)
  if (json) {
    const previous = compare ? JSON.parse(readFileSync(0, 'utf8')) : undefined
    const report = evidence({ paths, base, explicit: explicitPaths.length > 0, planOnly, checks, previous })
    console.log(JSON.stringify(report))
    if (!['passed', 'selected', 'no-changes'].includes(report.status)) process.exitCode = 1
    return
  }
  console.log(
    `check:fast: ${paths.length} changed path(s)${explicitPaths.length ? ' (explicit)' : ' against origin/main'}`,
  )
  if (!checks.length)
    console.log('No automatic checks selected. Review the affected contracts manually.')
  for (const check of checks) {
    console.log(`→ ${check.reason}: ${display(check.args)}`)
    if (!planOnly) run(check)
  }
}

if (import.meta.main) {
  try {
    main()
  } catch (error) {
    if (process.argv.includes('--json')) console.log(JSON.stringify({ version: 1, status: 'incomplete', failure: 'planning-or-execution-error' }))
    else console.error(`check:fast: ${error.message}`)
    process.exitCode = 1
  }
}
