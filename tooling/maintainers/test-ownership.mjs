import { dirname, join } from 'node:path/posix'
import { readFileSync, statSync } from 'node:fs'
import ts from 'typescript'
import modules from '../../packages/modules/package.json' with { type: 'json' }
import workspace from '../../package.json' with { type: 'json' }
import framework from '../../packages/aonida/package.json' with { type: 'json' }
import { declarationPlacement } from '../../packages/aonida/src/application/declaration-placement.ts'
import rules from '../../.dependency-cruiser.cjs'
import runtimeRules from '../../.dependency-cruiser-runtime.cjs'
import inventory from './native-imports.json' with { type: 'json' }

export const testPath = (path) => /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)
const defaultFilters = workspace.scripts.test.split(' ').filter((arg) => /^[a-z]/.test(arg) && arg.includes('/'))

export function services(path) {
  if (path.startsWith('packages/aonida/postgres-test/')) return 'cache'
  if (path.startsWith('tests/integration/') || (path.startsWith('packages/providers/jobs/bullmq/') && path.includes('.integration.'))) return 'redis'
  if (path.startsWith('tests/migrations/') || path.includes('.integration.')) return 'postgres'
}

export function discoverable(path) {
  return testPath(path) && /\.(ts|tsx|js|mjs|cjs)$/.test(path) && !/(^|\/)(node_modules|dist|\.aonida)\//.test(path)
}

export function suite(path) {
  if (!discoverable(path)) return
  if (path.startsWith('packages/providers/upload/cloudflare/test/') && path.endsWith('.test.ts')) return '@aonida/cloudflare-upload test'
  if (path.startsWith('packages/providers/jobs/bullmq/test/')) return '@aonida/jobs-bullmq test'
  if (path.startsWith('packages/aonida/postgres-test/')) return 'aonida test:postgres'
  if (path.startsWith('tests/integration/')) return 'test:runtime'
  if (path.startsWith('tests/migrations/')) return 'test:migrations'
  if (path.startsWith('packages/modules/') && path.includes('.integration.')) return '@aonida/modules test:integration'
  if (defaultFilters.some((filter) => path === filter || path.startsWith(filter.replace(/\/$/, '') + '/')) &&
      !/\.integration\.(test|spec)\.|\/postgres-test\//.test(path)) return 'test'
}

const publicModules = new Map(
  Object.entries(modules.exports).map(([key, value]) => [
    value.import.replace('./dist/', '').replace(/\.js$/, ''),
    modules.name + key.slice(1),
  ]),
)
const browser = rules.forbidden.find(({ name }) => name === 'dashboard-no-server-packages')
const dashboardRuntimeRules = runtimeRules.forbidden.filter(({ name }) => name.startsWith('native-imports-modules-'))
const publicSources = new Set(Object.values(framework.exports).flatMap(entry =>
  typeof entry.import === 'string' ? [entry.import.replace('./dist/', '').replace(/\.js$/, '')] : []))

function category(path) {
  if (path.startsWith('tooling/testing/')) return 'shared infrastructure'
  if (path.startsWith('tests/')) return 'cross-system'
  if (path.includes('/testing/')) return 'local helper'
  if (path.startsWith('packages/aonida/postgres-test/')) return 'PostgreSQL suite'
  if (testPath(path)) return path.startsWith('packages/providers/') ? 'provider test' : 'local test'
  if (path.startsWith('apps/')) return 'application'
  const stem = path.replace(/\.[cm]?[jt]sx?$/, '')
  return publicSources.has(stem) || publicModules.has(stem) ? 'public contract' : 'private implementation'
}

function runtimeImports(source) {
  const file = ts.createSourceFile('change.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const runtime = new Set()
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause
      const bindings = clause?.namedBindings
      const onlyTypes = clause?.isTypeOnly || Boolean(bindings && ts.isNamedImports(bindings) && !clause.name &&
        bindings.elements.length > 0 && bindings.elements.every(({ isTypeOnly }) => isTypeOnly))
      if (!onlyTypes) runtime.add(statement.moduleSpecifier.text)
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
      const exports = statement.exportClause
      const onlyTypes = statement.isTypeOnly || Boolean(exports && ts.isNamedExports(exports) &&
        exports.elements.length > 0 && exports.elements.every(({ isTypeOnly }) => isTypeOnly))
      if (!onlyTypes) runtime.add(statement.moduleSpecifier.text)
    } else if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference) &&
      statement.moduleReference.expression && ts.isStringLiteral(statement.moduleReference.expression)) {
      if (!statement.isTypeOnly) runtime.add(statement.moduleReference.expression.text)
    }
  }
  function collectRuntimeCalls(node) {
    if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      runtime.add(node.arguments[0].text)
    ts.forEachChild(node, collectRuntimeCalls)
  }
  collectRuntimeCalls(file)
  return [...runtime]
}

function resolveRelativeSource(path, specifier) {
  const target = join(dirname(path), specifier)
  const extension = target.match(/\.[cm]?[jt]sx?$/)?.[0]
  const base = extension ? target.slice(0, -extension.length) : target
  const suffixes = extension
    ? [extension, ...(extension === '.js' ? ['.ts', '.tsx'] : extension === '.jsx' ? ['.tsx', '.ts'] :
      extension === '.mjs' ? ['.mts', '.js', '.ts'] : extension === '.cjs' ? ['.cts', '.js', '.ts'] : [])]
    : ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js']
  return suffixes.map(suffix => base + suffix).find(candidate => {
    try { return statSync(candidate).isFile() } catch { return false }
  })
}

function matchesEndpoint(endpoint, path) {
  return (!endpoint.path || new RegExp(endpoint.path).test(path)) &&
    (!endpoint.pathNot || !new RegExp(endpoint.pathNot).test(path))
}

export function ownership(path, imports = [], growth = 0, lines = 0, newPath = true, runtimeSpecifiers = []) {
  if (/(^|\/)(dist|\.generated|\.aonida)\/|\.generated\.|\.d\.[cm]?ts$/.test(path)) return
  const placement = declarationPlacement(path.replace(/^apps\/[^/]+\//, ''))
  const owner = placement?.owner ?? path.match(/^(packages\/modules\/[^/]+|packages\/providers\/[^/]+\/[^/]+|apps\/[^/]+|packages\/aonida\/postgres-test|tooling\/testing|tests)(?=\/)/)?.[0] ?? dirname(path)
  const reasons = []
  if (['.dependency-cruiser.cjs', '.dependency-cruiser-runtime.cjs', 'tooling/maintainers/native-imports.json'].includes(path))
    reasons.push('Review boundary changes and any new exception against the approved import inventory.')
  if (newPath && testPath(path) && (!suite(path) || /^(packages|apps|packages\/aonida\/src|packages\/modules)\/[^/]+$/.test(path)))
    reasons.push('Keep local tests beside their implementation; see packages/modules/media/framing.test.ts. Reserve tests/integration for cross-system behavior.')
  if (newPath && testPath(path) && /^packages\/aonida\/postgres-test\/[^/]+$/.test(path))
    reasons.push('Keep the PostgreSQL runner. Consider an owner subdirectory for a single-domain case; see packages/aonida/postgres-test/workflows/.')
  if (testPath(path) && !discoverable(path))
    reasons.push('Outside vite.config.ts discovery; check the directory and test extension.')
  if (growth >= 100 && lines - growth >= 500)
    reasons.push(`Review the responsibility added by ${growth} lines; consider a sibling module if it has a separate owner.` +
      (path.endsWith('/models/components/model-form.tsx') ? ' Check field-editing.ts and draft-recovery.ts for matching responsibilities.' : ''))
  const runtime = (placement || /^(packages|apps)\//.test(path)) && !testPath(path) && !/\/(tests?|testing|postgres-test)\//.test(path)
  for (const specifier of imports) {
    if (runtime && new RegExp(browser.from.path).test(path) && new RegExp(browser.to.path).test(specifier))
      reasons.push(`${browser.name}: ${specifier} is a server dependency. ${browser.comment}`)
    if (runtime && /^(?:vite-plus\/test|vitest|bun:test|node:test|aonida\/testing)$/.test(specifier))
      reasons.push(`production-not-test-support: remove runtime dependency on ${specifier}.`)
    for (const pkg of [modules, framework]) {
      if (!specifier.startsWith(pkg.name + '/')) continue
      const key = '.' + specifier.slice(pkg.name.length)
      if (!Object.keys(pkg.exports).some(pattern => pattern === key || (pattern.includes('*') &&
        key.startsWith(pattern.split('*')[0]) && key.endsWith(pattern.split('*')[1]))))
        reasons.push(`Private package dependency ${specifier}; use a declared ${pkg.name} export.`)
    }
    if (!specifier.startsWith('.')) continue
    const target = join(dirname(path), specifier).replace(/\.[cm]?[jt]sx?$/, '')
    if (runtime && /(?:^|\/)(testing|fixtures?|tests?|postgres-test)\/|\.(test|spec)$/.test(target))
      reasons.push(`production-not-test-support: remove runtime dependency on ${target}.`)
    if (target === 'packages/modules/package.json' && path.startsWith('tooling/maintainers/')) continue
    const module = target.match(/^packages\/modules\/([^/]+)/)?.[1]
    if (module && !path.startsWith(`packages/modules/${module}/`)) {
      const approved = inventory[path.replace(/^packages\//, '')] ?? []
      if (approved.some(file => 'packages/modules/' + file.replace(/\.tsx?$/, '') === target)) continue
      const entry = publicModules.get(target) ?? publicModules.get(`${target}/index`) ?? publicModules.get(`packages/modules/${module}/index`)
      reasons.push(`Private module dependency ${target}; review ${entry ?? 'packages/modules/package.json exports'}.`)
    }
  }
  if (path.startsWith('packages/modules/') && path.includes('/dashboard/')) {
    for (const specifier of runtimeSpecifiers) {
      if (!specifier.startsWith('.')) continue
      const target = resolveRelativeSource(path, specifier)
      if (!target) continue
      const violation = dashboardRuntimeRules.find(rule => matchesEndpoint(rule.from, path) &&
        matchesEndpoint(rule.to, target))
      if (violation)
        reasons.push(`${violation.name}: ${specifier} is outside the approved Dashboard runtime imports in native-imports.json.`)
    }
  }
  const serviceProfile = services(path)
  return { path, owner, category: placement ? 'application' : category(path), placement, suite: suite(path),
    services: serviceProfile, requires: serviceProfile ? ['workspace', 'docker'] : ['workspace'], reasons }
}

export function reviewChange(path, source, previous = '') {
  const imports = (text) => ts.preProcessFile(text, true, true).importedFiles.map(({ fileName }) => fileName)
  const existing = new Set(imports(previous))
  const lines = source.split('\n').length
  let runtimeAdded = []
  if (path.startsWith('packages/modules/') && path.includes('/dashboard/')) {
    const existingRuntime = new Set(runtimeImports(previous))
    runtimeAdded = runtimeImports(source).filter(name => !existingRuntime.has(name))
  }
  return ownership(path, imports(source).filter((name) => !existing.has(name)), lines - previous.split('\n').length,
    lines, !previous, runtimeAdded)
}

// Runner locations change during moves. Keep multiplicity for parameterized cases with identical titles.
export function compareCases(before, after, from, to) {
  function titles(inventory, path) {
    if (typeof inventory?.suite !== 'string' || !inventory.suite.trim() ||
        !['none', 'postgres', 'redis', 'cache'].includes(inventory.services) || !Array.isArray(inventory.cases))
      throw Error(`Missing or invalid runner metadata for ${path}: expected { suite, services, cases }`)
    return inventory.cases.filter(({ file }) => file === path || file.endsWith(`/${path}`)).map(({ name }) => {
      if (typeof name !== 'string') throw Error('Expected vp test list --json case names')
      return name
    })
  }
  const original = titles(before, from)
  if (!original.length) throw Error(`Missing discovery baseline for ${from}`)
  const added = titles(after, to)
  const removed = original.filter((name) => {
    const index = added.indexOf(name)
    if (index < 0) return true
    added.splice(index, 1)
    return false
  })
  return { from, to, removed, added, beforeSuite: before.suite, afterSuite: after.suite,
    beforeServices: before.services, afterServices: after.services,
    reassigned: before.suite !== after.suite || before.services !== after.services }
}

if (import.meta.main && process.argv[2] === '--guide') {
  console.log(JSON.stringify(process.argv.slice(3).map(path => ownership(path))))
} else if (import.meta.main) {
  const [before, after, from, to] = process.argv.slice(2)
  const load = (file) => JSON.parse(readFileSync(file, 'utf8'))
  const result = compareCases(load(before), load(after), from, to)
  console.log(JSON.stringify(result))
  if (result.removed.length || result.reassigned) process.exitCode = 1
}
