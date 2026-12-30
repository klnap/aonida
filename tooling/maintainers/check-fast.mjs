import { evidence, spawnCheck } from './fast-evidence.mjs'
import { guidanceInput } from './instructions.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, resolve, sep } from 'node:path'
import { directImporters } from './fast-types.mjs'
import { discoverable, reviewChange, services, suite, testPath } from './test-ownership.mjs'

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
    if (!path || /[\r\n]/.test(path) || isAbsolute(path) || path.startsWith('-') || path.startsWith('!'))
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
    local = false,
    dependencyChange = false,
    existingFiles,
    importers = [],
    architectureInputs = architectureRoots,
  } = {},
) {
  paths = validatePaths(paths)
  if (!paths.length) return []
  const checks = []
  const deferred = new Set()
  const add = (args, reason, serviceProfile) => checks.push(serviceProfile ? { args, reason, serviceProfile } : { args, reason })
  const changedPaths = new Set(paths)
  const isCurrent = (path) =>
    changedPaths.has(path)
      ? !existingFiles || existingFiles.has(path)
      : existsSync(resolve(rootPath, path))
  const currentPaths = paths.filter(isCurrent)
  const formatFiles = currentPaths.filter((path) => toolingFiles.has(path))
  if (formatFiles.length)
    add(['node_modules/.bin/vp', 'fmt', '--check', ...formatFiles], 'changed tooling formatting')
  if (local) {
    for (const path of currentPaths.filter(path => path.endsWith('.sh')))
      add(['bash', '-n', '--', path], 'shell syntax')
  }
  const sources = currentPaths.filter(sourcePath)
  const importPaths = validatePaths(importers).filter(isCurrent)
  const affected = [...new Set([...currentPaths, ...importPaths])]
  const lintFiles = currentPaths.filter((path) =>
    /\.[cm]?[jt]sx?$/.test(path) &&
    !path.startsWith('apps/medusa-reference/') &&
    !/(?:^|\/)(?:dist|node_modules|vendor|vendored|\.generated|\.next|\.aonida)\//.test(path) &&
    !/\.generated\.[cm]?[jt]sx?$/.test(path),
  )
  // Only the SDK has an isolated, cacheable lint target. Never follow build edges.
  if (local && lintFiles.some(path => path.startsWith('packages/sdk/'))) {
    add(['node_modules/.bin/nx', 'run', '@aonida/sdk:lint', '--excludeTaskDependencies'], 'cached SDK lint')
  }
  if (local && paths.some(path => /(^|\/)(project|package|nx)\.json$|^bun\.lock$/.test(path))) {
    // Ask Nx to validate the affected graph, without scheduling any targets.
    add(['node_modules/.bin/nx', 'show', 'projects', '--affected', '--stdin', '--json'], 'affected workspace projects')
    checks.at(-1).input = paths.join('\n') + '\n'
  }
  const directLint = local ? lintFiles.filter(path => !path.startsWith('packages/sdk/')) : lintFiles
  if (directLint.length)
    add(['node_modules/.bin/vp', 'lint', ...directLint], 'changed source and test lint')

  const tests = new Set(currentPaths.filter(testPath))
  for (const path of paths) {
    const snapshot = path.match(/^(.*\/)__snapshots__\/([^/]+)\.snap$/)
    if (snapshot) {
      const owner = snapshot[1] + snapshot[2]
      if (testPath(owner) && isCurrent(owner)) tests.add(owner)
    }
  }
  if (changedPaths.has('package.json') || changedPaths.has('apps/playground/package.json'))
    tests.add('tooling/maintainers/verification.test.mjs')
  if (changedPaths.has('package.json') || changedPaths.has('.github/workflows/quality.yml'))
    tests.add('tooling/maintainers/quality-workflow.test.mjs')
  if (changedPaths.has('package.json')) tests.add('tooling/maintainers/email-preview-selection.test.mjs')
  for (const path of sources) {
    for (const kind of ['test', 'spec']) {
      const siblings = ['.ts', '.tsx', '.mjs', '.cjs', '.js']
        .map((extension) => path.replace(/\.[^.]+$/, `.${kind}${extension}`))
        .filter(isCurrent)
      for (const sibling of siblings) tests.add(sibling)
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
  if (local) {
    for (const file of tests) {
      if (!discoverable(file)) throw Error(`Outside vite.config.ts test discovery: ${file}`)
      const owner = suite(file)
      if (services(file) || owner !== 'test' || /(?:^|\/)(?:cli|astro-consumer|verification|test-ownership)\.test\./.test(file) ||
          file.startsWith('tooling/testing/installed-upgrade/')) {
        tests.delete(file)
        deferred.add(owner === 'test' ? 'test:coverage' : owner ?? 'review test discovery')
      }
    }
  }
  const cloudflare = [...tests].filter((path) => suite(path) === '@aonida/cloudflare-upload test')
  if (!local && (cloudflare.length || changedPaths.has('packages/providers/upload/cloudflare/test/setup.ts'))) {
    add(['bun', 'run', '--filter', '@aonida/cloudflare-upload', 'test'], 'Cloudflare worker tests')
    for (const path of cloudflare) tests.delete(path)
  }
  const testFiles = [...tests].sort((left, right) => left.localeCompare(right))
  for (const path of testFiles) {
    if (!discoverable(path)) throw Error(`Outside vite.config.ts test discovery: ${path}`)
  }
  if (testFiles.length) {
    const profiles = new Set(testFiles.map(services))
    const profile = ['cache', 'redis', 'postgres'].find((name) => profiles.has(name))
    const sourceTests = local || profile === 'cache' || testFiles.some(
      (path) => path.startsWith('packages/aonida/src/') || path.startsWith('packages/modules/'),
    )
    add(
      [
        'node_modules/.bin/vp',
        'test',
        profile ? '--maxWorkers=1' : '--maxWorkers=2',
        ...(profile === 'cache' ? ['--testTimeout=30000'] : []),
        ...(sourceTests ? ['--config', 'coverage.config.ts'] : []),
        ...testFiles,
      ],
      profile ? `affected tests requiring ${profile}` : openApiChanged
        ? 'Management OpenAPI snapshot and affected tests'
        : 'changed and affected tests',
      profile,
    )
  }

  const typeFiles = affected.filter((path) => {
    if (!/\.(?:[cm]?ts|tsx)$/.test(path)) return false
    // These consumers require built declarations or generated Playground contracts.
    if (local && /^(?:packages\/aonida\/(?:consumer-test|postgres-test\/workflows)\/|apps\/playground\/(?:\.generated\/|examples\/hierarchy\.mts$|table-sdk-contract\.ts$))/.test(path)) {
      deferred.add('typecheck:built')
      return false
    }
    return true
  })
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
      'tooling/maintainers/native-imports.json',
    ].includes(path),
  )
  const architecturePaths =
    architectureConfigChanged || dependencyChange
      ? architectureInputs
      : affected.filter((path) => /\.[cm]?[jt]sx?$/.test(path))
  if (!local && architecturePaths.length)
    add(
      ['node', 'tooling/maintainers/fast-architecture.mjs', ...architecturePaths],
      'changed source, tests and direct importers architecture',
    )

  if (local) {
    if (architecturePaths.length) deferred.add('check:architecture')
    Object.defineProperty(checks, 'deferred', { value: [...deferred].sort((a, b) => a.localeCompare(b)) })
  }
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

export function checksForPaths(paths, dependencyChange = paths.some(dependencyManifestChanged), local = false) {
  const existingFiles = new Set(paths.filter((path) => existsSync(resolve(rootPath, path))))
  const sourcePaths = paths.filter((path) => sourcePath(path) && existingFiles.has(path))
  const importers = sourcePaths.length ? directImporters(sourcePaths) : []
  return planChecks(paths, {
    local,
    dependencyChange,
    existingFiles,
    importers,
  })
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
  const checks = checksForPaths(paths, false, true)
  if (base && !explicitPaths.length && paths.length) {
    const ancestor = git(['merge-base', base.trim(), 'HEAD']).trim()
    checks.unshift({ args: ['git', 'diff', '--check', ancestor, '--'], reason: 'changed-line whitespace' })
  }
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
  if (base) {
    const ancestor = git(['merge-base', base.trim(), 'HEAD']).trim()
    const tracked = new Set(pathsFrom(git(['ls-tree', '-r', '--name-only', '-z', ancestor])))
    for (const path of paths) {
      if (!sourcePath(path) && !testPath(path) && path !== 'tooling/maintainers/native-imports.json') continue
      if (!existsSync(resolve(rootPath, path))) {
        if (testPath(path)) console.warn(`${path}: review removed or moved cases with test-ownership.mjs`)
        continue
      }
      const file = resolve(rootPath, path)
      if (!lstatSync(file).isFile() || realpathSync(file) !== file) continue
      const previous = tracked.has(path) ? git(['show', `${ancestor}:${path}`]) : ''
      const review = reviewChange(path, readFileSync(resolve(rootPath, path), 'utf8'), previous)
      if (!review) continue
      if (testPath(path)) console.log(`${path} (${review.owner}, ${review.category}): ${review.suite ?? 'review runner selection'}; requires: ${review.requires.join(', ')}; services: ${review.services ?? 'none'}`)
      for (const reason of review.reasons) console.warn(`${path} (${review.owner}): ${reason}`)
    }
  }
  if (checks.deferred?.length) console.log('Deferred to CI: ' + checks.deferred.join(', '))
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
